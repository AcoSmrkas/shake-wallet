import {UpdateRecordType} from "@src/contentscripts/shake";

// One line per record, BIND style. TXT strings come quoted, so a record
// holding two strings reads differently from two records of one string each.
// Strings decoded from the chain are already escaped (\" and \DDD).
export const toBIND = (records: UpdateRecordType[]): string[] => {
  const binds = [];

  for (let r of records) {
    switch (r.type) {
      case "DS":
        binds.push(`${r.type}  ${r.keyTag}  ${r.algorithm}  ${r.digestType}  ${r.digest}`);
        break;
      case "GLUE4":
      case "GLUE6":
        binds.push(`${r.type}  ${r.ns}  ${r.address}`);
        break;
      case "NS":
        binds.push(`${r.type}  ${r.ns}`);
        break;
      case "SYNTH4":
      case "SYNTH6":
        binds.push(`${r.type}  ${r.address}`);
        break;
      case "TXT":
        binds.push(`${r.type}  ${r.txt.map((txt) => `"${txt}"`).join(" ")}`);
        break;
      default:
        break;
    }
  }

  return binds;
};

const {
  Resource,
  types: hsTypes,
  DS,
  NS,
  GLUE4,
  GLUE6,
  SYNTH4,
  SYNTH6,
  TXT,
} = require("hsd/lib/dns/resource");
const rules = require("hsd/lib/covenants/rules");
const bio = require("bufio");
const {encoding: bnsEncoding} = require("bns");

const RECORD_CLASSES: {[type: number]: any} = {
  [hsTypes.DS]: DS,
  [hsTypes.NS]: NS,
  [hsTypes.GLUE4]: GLUE4,
  [hsTypes.GLUE6]: GLUE6,
  [hsTypes.SYNTH4]: SYNTH4,
  [hsTypes.SYNTH6]: SYNTH6,
  [hsTypes.TXT]: TXT,
};

export const MAX_RESOURCE_SIZE: number = rules.MAX_RESOURCE_SIZE;

// Decodes a name's raw on-chain resource. Throws if the data is malformed or
// holds a record type this wallet doesn't know. hsd's own decoder silently
// stops at the first unknown type, and its getnameresource RPC returns {} for
// data it can't decode; either way, an editor built on that result would save
// a set that drops whatever it couldn't read.
export const decodeRecords = (hex: string): UpdateRecordType[] => {
  if (!hex) return [];

  const br = bio.read(Buffer.from(hex, "hex"));
  const version = br.readU8();
  if (version !== 0) throw new Error(`Unknown resource version ${version}.`);

  const records: UpdateRecordType[] = [];
  while (br.left()) {
    const type = br.readU8();
    const RD = RECORD_CLASSES[type];
    if (!RD) throw new Error(`Unknown record type ${type}.`);
    records.push(RD.read(br).getJSON());
  }
  return records;
};

// A record as bytes: the type, the name's labels for the types that have one
// (NS, GLUE4, GLUE6), and the rest of the record exactly as stored.
//
// Saving works on these rather than on hsd's JSON. The JSON form can't express
// everything the chain can hold (a TXT string with many escaped bytes is over
// its 255 character limit, an IPv4-mapped GLUE6 address fails its IPv6 check),
// and hsd's encoder compresses names by their unescaped text, so two different
// names can be taken for the same one and the second stored as the first.
// Names here are compared by their bytes.
export type WireRecord = {
  type: number;
  name: Buffer[] | null;
  data: Buffer;
};

const MAX_NAME_SIZE = 255;
const MAX_POINTERS = 10;
const MAX_POINTER_OFFSET = 0x4000;

// Reads a name the way bns does (same limits, same pointer rules), keeping
// the labels as bytes. Returns the labels and the offset after the name.
const readWireName = (buf: Buffer, start: number): [Buffer[], number] => {
  const labels: Buffer[] = [];
  let off = start;
  let next = -1;
  let pointers = 0;
  let size = 0;

  for (;;) {
    if (off >= buf.length) throw new Error("A name runs past the end of the data.");
    const c = buf[off++];
    if (c === 0) break;

    switch (c & 0xc0) {
      case 0x00:
        if (off + c > buf.length)
          throw new Error("A name runs past the end of the data.");
        size += c + 1;
        if (size > MAX_NAME_SIZE) throw new Error("A name is too long.");
        labels.push(Buffer.from(buf.subarray(off, off + c)));
        off += c;
        break;
      case 0xc0: {
        if (off >= buf.length)
          throw new Error("A name runs past the end of the data.");
        const target = ((c & 0x3f) << 8) | buf[off++];
        if (next === -1) next = off;
        if (++pointers > MAX_POINTERS) throw new Error("A name has too many pointers.");
        off = target;
        break;
      }
      default:
        throw new Error("A name has an invalid label.");
    }
  }

  return [labels, next === -1 ? off : next];
};

// Splits a resource into records, following the same layout hsd reads.
// Throws on anything hsd would stop at or fail on, including unknown types.
export const decodeWire = (buf: Buffer): WireRecord[] => {
  if (!buf.length) return [];
  if (buf[0] !== 0) throw new Error(`Unknown resource version ${buf[0]}.`);

  const records: WireRecord[] = [];
  let off = 1;

  const skip = (n: number) => {
    if (off + n > buf.length) throw new Error("A record runs past the end of the data.");
    off += n;
  };
  const byteAt = (at: number) => {
    if (at >= buf.length) throw new Error("A record runs past the end of the data.");
    return buf[at];
  };

  while (off < buf.length) {
    const type = buf[off++];
    let name: Buffer[] | null = null;

    switch (type) {
      case hsTypes.NS:
      case hsTypes.GLUE4:
      case hsTypes.GLUE6:
        [name, off] = readWireName(buf, off);
        break;
    }

    const start = off;
    switch (type) {
      case hsTypes.DS:
        skip(4);
        skip(1 + byteAt(off));
        break;
      case hsTypes.NS:
        break;
      case hsTypes.GLUE4:
      case hsTypes.SYNTH4:
        skip(4);
        break;
      case hsTypes.GLUE6:
      case hsTypes.SYNTH6:
        skip(16);
        break;
      case hsTypes.TXT: {
        const count = byteAt(off);
        skip(1);
        for (let i = 0; i < count; i++) skip(1 + byteAt(off));
        break;
      }
      default:
        throw new Error(`Unknown record type ${type}.`);
    }

    records.push({type, name, data: Buffer.from(buf.subarray(start, off))});
  }

  return records;
};

const nameKey = (labels: Buffer[]): string =>
  labels.map((l) => l.toString("hex")).join(".");

// Encodes a record set. Names are compressed the way bns does it (each suffix
// points back to its first occurrence), but suffixes are matched on their
// bytes, so only identical names share a pointer.
//
// Pointers chain (a name can point at one that itself ends in a pointer), and
// readers give up after 10. Each stored suffix keeps the number of pointers a
// reader follows from it, and a suffix already at the limit isn't pointed to.
export const encodeWire = (records: WireRecord[]): Buffer => {
  const chunks: Buffer[] = [Buffer.from([0])];
  let off = 1;
  const map = new Map<string, {off: number; depth: number}>();
  const push = (b: Buffer) => {
    chunks.push(b);
    off += b.length;
  };

  for (const rr of records) {
    push(Buffer.from([rr.type]));
    if (rr.name) {
      const keys = rr.name.map((_, i) => nameKey(rr.name!.slice(i)));
      let at = rr.name.length;
      let target: {off: number; depth: number} | undefined;
      for (let i = 0; i < keys.length; i++) {
        const entry = map.get(keys[i]);
        if (entry && entry.depth < MAX_POINTERS) {
          at = i;
          target = entry;
          break;
        }
      }
      // Pointers a reader follows from any label written below.
      const depth = target ? target.depth + 1 : 0;
      for (let i = 0; i < at; i++) {
        const entry = map.get(keys[i]);
        if (off < MAX_POINTER_OFFSET && (!entry || entry.depth > depth))
          map.set(keys[i], {off, depth});
        push(Buffer.from([rr.name[i].length]));
        push(rr.name[i]);
      }
      if (target) {
        push(Buffer.from([0xc0 | (target.off >> 8), target.off & 0xff]));
      } else {
        push(Buffer.from([0]));
      }
    }
    push(rr.data);
  }

  return Buffer.concat(chunks);
};

// One record on its own, names uncompressed.
const encodeSingle = (rr: WireRecord): Buffer => {
  const parts = [Buffer.from([0, rr.type])];
  if (rr.name) {
    for (const l of rr.name) parts.push(Buffer.from([l.length]), l);
    parts.push(Buffer.from([0]));
  }
  parts.push(rr.data);
  return Buffer.concat(parts);
};

const sameWire = (a: WireRecord, b: WireRecord): boolean =>
  a.type === b.type &&
  !!a.name === !!b.name &&
  (!a.name ||
    (a.name.length === b.name!.length &&
      a.name.every((l, i) => l.equals(b.name![i])))) &&
  a.data.equals(b.data);

// What hsd reads a single record as, in its JSON form.
const hsdJSON = (rr: WireRecord): string => {
  const res = Resource.decode(encodeSingle(rr));
  if (res.records.length !== 1) throw new Error("hsd can't read a record.");
  return JSON.stringify(res.records[0].getJSON());
};

export type LoadedRecord = {record: UpdateRecordType; wire: WireRecord};

// Decodes a name's resource into records for display (hsd's JSON) paired with
// their bytes. Both readers must agree on every record, or this throws.
export const decodeResource = (hex: string): LoadedRecord[] => {
  const records = decodeRecords(hex);
  const wires = decodeWire(Buffer.from(hex, "hex"));
  if (records.length !== wires.length)
    throw new Error("The record data reads differently in hsd.");
  return records.map((record, i) => {
    if (JSON.stringify(record) !== hsdJSON(wires[i]))
      throw new Error("The record data reads differently in hsd.");
    return {record, wire: wires[i]};
  });
};

// Encodes a full record set for sending, then reads the result back with both
// this file's reader and hsd's and refuses it unless every record comes back
// exactly as intended.
export const encodeRecordSet = (records: WireRecord[]): Buffer => {
  const fail = (): never => {
    throw new Error("The records didn't encode correctly, so nothing was sent.");
  };

  const raw = encodeWire(records);
  let back: WireRecord[] = [];
  let res: any;
  try {
    back = decodeWire(raw);
    res = Resource.decode(raw);
  } catch (e) {
    fail();
  }
  if (back.length !== records.length || res.records.length !== records.length)
    fail();
  records.forEach((rr, i) => {
    if (!sameWire(rr, back[i])) fail();
    if (JSON.stringify(res.records[i].getJSON()) !== hsdJSON(rr)) fail();
  });

  return raw;
};

// Checks resource bytes handed to createUpdate as hex: well formed, within
// the size limit, and readable in full by both readers.
export const resourceFromHex = (hex: unknown): Buffer => {
  if (typeof hex !== "string" || !/^(?:[0-9a-fA-F]{2})*$/.test(hex))
    throw new Error("Invalid resource data.");
  const raw = Buffer.from(hex, "hex");
  if (raw.length > MAX_RESOURCE_SIZE)
    throw new Error("Resource exceeds maximum size.");
  decodeResource(hex);
  return raw;
};

// The bytes hsd's writer produces for one parsed record, uncompressed.
const structToWire = (rr: any): WireRecord => {
  const res = new Resource();
  res.records = [rr];
  const bw = bio.write(res.getSize(null));
  res.write(bw, null);
  const wires = decodeWire(Buffer.from(bw.render()));
  if (wires.length !== 1) throw new Error("Invalid record.");
  return wires[0];
};

// Builds the bytes of one typed record with hsd's own writer, uncompressed.
// TXT is built from the strings directly: hsd's JSON check counts escaped
// characters, while the real limit is 255 bytes per string, which the writer
// enforces.
const buildWire = (record: UpdateRecordType): WireRecord => {
  if (record.type === "TXT") {
    const rr = new TXT();
    rr.txt = [...record.txt];
    return structToWire(rr);
  }
  return structToWire(Resource.fromJSON({records: [record]}).records[0]);
};

// Encodes records sent as hsd JSON (by dApps). hsd parses and checks them as
// before, but the set is encoded here: hsd's own encoder can merge distinct
// names and can write bytes it then can't read back (NS ".\256." encodes to
// data that fails to decode).
export const encodeRecordsJSON = (json: unknown): Buffer => {
  const res = Resource.fromJSON(json);
  let wires: WireRecord[];
  try {
    wires = res.records.map(structToWire);
  } catch (e) {
    throw new Error("A record can't be encoded so that it reads back.");
  }
  return encodeRecordSet(wires);
};

// A typed record as bytes, refused unless hsd reads those bytes back as a
// record that rebuilds to the same bytes. Without this, a record could pass
// here, be stored, and then fail to load or resend (a 255 character TXT
// string with a bare " reads back as 256 characters, with the quote escaped).
const toWire = (record: UpdateRecordType): WireRecord => {
  const wire = buildWire(record);
  let again: WireRecord;
  try {
    again = buildWire(JSON.parse(hsdJSON(wire)));
  } catch (e) {
    throw new Error("This record wouldn't read back the same way once saved.");
  }
  if (!sameWire(wire, again))
    throw new Error("This record wouldn't read back the same way once saved.");
  return wire;
};

export const RECORD_TYPES = [
  "NS",
  "GLUE4",
  "GLUE6",
  "DS",
  "TXT",
  "SYNTH4",
  "SYNTH6",
] as const;

export type RecordTypeName = typeof RECORD_TYPES[number];

// One editable row on the Edit Records page. Every field is kept as the raw
// text the user typed, whatever the type, so switching or re-validating a row
// never loses input. Only the fields the type uses are read.
export type RecordDraft = {
  id: number;
  type: RecordTypeName;
  ns: string;
  address: string;
  keyTag: string;
  algorithm: string;
  digestType: string;
  digest: string;
  txt: string[];
  // The on-chain record this row was loaded from, cleared on the first edit.
  // An untouched row is saved as these exact bytes rather than rebuilt from
  // its fields, so loading and saving can't change a record nobody edited.
  original?: LoadedRecord;
};

let nextDraftId = 1;

export const emptyDraft = (type: RecordTypeName): RecordDraft => ({
  id: nextDraftId++,
  type,
  ns: "",
  address: "",
  keyTag: "",
  algorithm: "",
  digestType: "",
  digest: "",
  txt: [""],
});

export const recordToDraft = (loaded: LoadedRecord): RecordDraft => {
  const record: any = loaded.record;
  const draft = emptyDraft(record.type);
  draft.original = loaded;
  switch (record.type) {
    case "NS":
      draft.ns = record.ns;
      break;
    case "GLUE4":
    case "GLUE6":
      draft.ns = record.ns;
      draft.address = record.address;
      break;
    case "SYNTH4":
    case "SYNTH6":
      draft.address = record.address;
      break;
    case "DS":
      draft.keyTag = String(record.keyTag);
      draft.algorithm = String(record.algorithm);
      draft.digestType = String(record.digestType);
      draft.digest = record.digest;
      break;
    case "TXT":
      draft.txt = record.txt.length ? [...record.txt] : [""];
      break;
  }
  return draft;
};

const parseUint = (value: string, max: number): number | null => {
  const s = value.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n <= max ? n : null;
};

// hsd only accepts fully qualified nameserver names ("ns1.example.com.").
// People rarely type the trailing dot, so add it rather than reject the name.
const toFQDN = (name: string): string =>
  name.endsWith(".") ? name : `${name}.`;

// hsd's name check is loose (it allows "https://x", and backslash escapes
// such as "a\." that store the root name), so typed names are held to
// ordinary hostname characters first.
const checkNameserver = (ns: string): string | null => {
  if (!ns) return "Enter a nameserver.";
  if (/\s/.test(ns)) return "Nameserver can't contain spaces.";
  if (/^\d+(\.\d+){3}\.?$/.test(ns))
    return "That's an IP address. Use a GLUE4 or SYNTH4 record for it.";
  if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.?$/.test(ns))
    return "Nameserver must be a hostname, like ns1.example.com.";
  return null;
};

// A name typed with no dot in it is a top-level name: "ns1" is stored as
// "ns1.", not as "ns1.<this name>.".
const singleLabelWarning = (ns: string): string | null => {
  const label = ns.replace(/\.$/, "");
  return label.includes(".")
    ? null
    : `This is the top-level name ${label}. For a host under your name, type it in full, like ${label}.yourname.`;
};

// hsd and binet accept shorthand and prefixes ("1.2.3", "1.2.3.4/24",
// "2001:db8::1/64") and store a different address than the one typed.
const checkIPv4 = (address: string): string | null => {
  const parts = address.split(".");
  const ok =
    parts.length === 4 &&
    parts.every((p) => /^\d{1,3}$/.test(p) && String(Number(p)) === p && Number(p) <= 255);
  return ok ? null : "Enter an IPv4 address, like 192.0.2.1.";
};

// Hex groups, optionally ending in an embedded dotted quad (64:ff9b::192.0.2.1).
// A single trailing colon is a typo binet would quietly drop. hsd itself
// rejects IPv4-mapped addresses (::ffff:...).
const checkIPv6 = (address: string): string | null =>
  /^[0-9A-Fa-f:]*:[0-9A-Fa-f]*(:\d{1,3}(\.\d{1,3}){3})?$/.test(address) &&
  !/[^:]:$/.test(address)
    ? null
    : "Enter an IPv6 address, like 2001:db8::1.";

// Digest sizes in bytes for the DS digest types in use.
const DS_DIGEST_SIZES: {[digestType: number]: [string, number]} = {
  1: ["SHA-1", 20],
  2: ["SHA-256", 32],
  4: ["SHA-384", 48],
};

// TXT strings use DNS presentation escapes: \\ for a backslash, \" for a
// quote and \DDD for a byte. Records read back from the chain use exactly
// these, so they round-trip. Any other backslash would be silently dropped by
// the encoder, so it is rejected instead.
const checkTXTEscapes = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "\\") continue;
    const next = s[i + 1];
    if (next === "\\" || next === '"') {
      i += 1;
      continue;
    }
    const ddd = s.slice(i + 1, i + 4);
    if (/^\d{3}$/.test(ddd) && Number(ddd) <= 255) {
      i += 3;
      continue;
    }
    return false;
  }
  return true;
};

// Stored size of a TXT string, each escape counted as the one byte it stands
// for.
const txtByteLength = (s: string): number => {
  try {
    return bnsEncoding.sizeRawString(s);
  } catch (e) {
    // bns throws instead of returning a size past 255 bytes.
    return Infinity;
  }
};

export type DraftResult =
  | {record: UpdateRecordType; wire: WireRecord; warning?: string}
  | {error: string};

// Runs during render, so it reports problems as {error} and never throws.
export const draftToRecord = (draft: RecordDraft): DraftResult => {
  if (draft.original) return draft.original;
  try {
    return typedToRecord(draft);
  } catch (e: any) {
    return {error: e.message || "Invalid record."};
  }
};

const typedToRecord = (draft: RecordDraft): DraftResult => {

  let record: UpdateRecordType;
  let warning: string | null = null;
  const rawNs = draft.ns.trim();
  const ns = toFQDN(rawNs);
  const address = draft.address.trim();
  const checkIP = (v6: boolean) =>
    !address ? "Enter an IP address." : v6 ? checkIPv6(address) : checkIPv4(address);
  let error: string | null;

  switch (draft.type) {
    case "NS":
      if ((error = checkNameserver(rawNs))) return {error};
      warning = singleLabelWarning(rawNs);
      record = {type: "NS", ns};
      break;
    case "GLUE4":
    case "GLUE6":
      if ((error = checkNameserver(rawNs))) return {error};
      if ((error = checkIP(draft.type === "GLUE6"))) return {error};
      warning = singleLabelWarning(rawNs);
      record = {type: draft.type, ns, address};
      break;
    case "SYNTH4":
    case "SYNTH6":
      if ((error = checkIP(draft.type === "SYNTH6"))) return {error};
      record = {type: draft.type, address};
      break;
    case "DS": {
      const keyTag = parseUint(draft.keyTag, 0xffff);
      const algorithm = parseUint(draft.algorithm, 0xff);
      const digestType = parseUint(draft.digestType, 0xff);
      const digest = draft.digest.trim().toLowerCase();
      if (keyTag === null) return {error: "Key tag must be 0 to 65535."};
      if (algorithm === null) return {error: "Algorithm must be 0 to 255."};
      if (digestType === null)
        return {error: "Digest type must be 0 to 255."};
      if (!digest) return {error: "Enter a digest."};
      if (!/^[0-9a-f]+$/.test(digest) || digest.length % 2)
        return {error: "Digest must be hex."};
      const known = DS_DIGEST_SIZES[digestType];
      if (known && digest.length !== known[1] * 2)
        return {
          error: `A ${known[0]} digest (type ${digestType}) is ${known[1] * 2} hex characters. This one is ${digest.length}.`,
        };
      if (!known)
        warning = `Digest type ${digestType} isn't SHA-1 (1), SHA-256 (2) or SHA-384 (4), so its length wasn't checked.`;
      record = {type: "DS", keyTag, algorithm, digestType, digest};
      break;
    }
    case "TXT": {
      const txt = draft.txt.filter((s) => s.length > 0);
      if (!txt.length) return {error: "Enter some text."};
      if (txt.length > 255)
        return {error: "A TXT record can hold at most 255 lines."};
      // hsd writes one byte per character, so anything outside printable
      // ASCII is stored mangled (é comes back as \233).
      if (txt.some((s) => /[^\x20-\x7e]/.test(s)))
        return {error: "Text can only use plain ASCII characters."};
      if (!txt.every(checkTXTEscapes))
        return {error: "A backslash starts an escape. Type \\\\ for a backslash."};
      if (txt.some((s) => txtByteLength(s) > 255))
        return {error: "Each line can be at most 255 bytes. An escape like \\233 counts as one."};
      record = {type: "TXT", txt};
      break;
    }
    default:
      return {error: `Unknown record type ${(draft as any).type}.`};
  }

  // Build the bytes with hsd's own parser and writer, so anything hsd would
  // reject is caught here instead of at signing time.
  let wire: WireRecord;
  try {
    wire = toWire(record);
  } catch (e: any) {
    return {error: e.message || "Invalid record."};
  }

  return warning ? {record, wire, warning} : {record, wire};
};
