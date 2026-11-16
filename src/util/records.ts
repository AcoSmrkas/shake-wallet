import {UpdateRecordType} from "@src/contentscripts/shake";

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
        r.txt.forEach(txt => {
          binds.push(`${r.type}  ${txt}`);
        });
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

const RECORD_CLASSES: {[type: number]: any} = {
  [hsTypes.DS]: DS,
  [hsTypes.NS]: NS,
  [hsTypes.GLUE4]: GLUE4,
  [hsTypes.GLUE6]: GLUE6,
  [hsTypes.SYNTH4]: SYNTH4,
  [hsTypes.SYNTH6]: SYNTH6,
  [hsTypes.TXT]: TXT,
};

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

export const MAX_RESOURCE_SIZE: number = rules.MAX_RESOURCE_SIZE;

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
  // An untouched row is saved exactly as it was rather than rebuilt from its
  // fields, so loading and saving can't change a record nobody edited.
  original?: UpdateRecordType;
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

export const recordToDraft = (record: any): RecordDraft => {
  const draft = emptyDraft(record.type);
  draft.original = record;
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

type DraftResult = {record: UpdateRecordType} | {error: string};

export const draftToRecord = (draft: RecordDraft): DraftResult => {
  if (draft.original) {
    // hsd's JSON form limits each escaped TXT string to 255 characters, so a
    // valid on-chain string full of escaped bytes can't be sent back as is.
    const result = validateRecord(draft.original);
    return "error" in result
      ? {error: `${result.error} This record can't be saved back unchanged. Remove it to save the others.`}
      : result;
  }

  let record: UpdateRecordType;
  const rawNs = draft.ns.trim();
  const ns = toFQDN(rawNs);
  const address = draft.address.trim();
  const checkIP = (v6: boolean) =>
    !address ? "Enter an IP address." : v6 ? checkIPv6(address) : checkIPv4(address);
  let error: string | null;

  switch (draft.type) {
    case "NS":
      if ((error = checkNameserver(rawNs))) return {error};
      record = {type: "NS", ns};
      break;
    case "GLUE4":
    case "GLUE6":
      if ((error = checkNameserver(rawNs))) return {error};
      if ((error = checkIP(draft.type === "GLUE6"))) return {error};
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
      record = {type: "DS", keyTag, algorithm, digestType, digest};
      break;
    }
    case "TXT": {
      const txt = draft.txt.filter((s) => s.length > 0);
      if (!txt.length) return {error: "Enter some text."};
      if (txt.some((s) => s.length > 255))
        return {error: "Each line can be at most 255 characters."};
      // hsd writes one byte per character, so anything outside printable
      // ASCII is stored mangled (é comes back as \233).
      if (txt.some((s) => /[^\x20-\x7e]/.test(s)))
        return {error: "Text can only use plain ASCII characters."};
      if (!txt.every(checkTXTEscapes))
        return {error: "A backslash starts an escape. Type \\\\ for a backslash."};
      record = {type: "TXT", txt};
      break;
    }
    default:
      return {error: `Unknown record type ${(draft as any).type}.`};
  }

  return validateRecord(record);
};

const validateRecord = (record: UpdateRecordType): DraftResult => {
  // Run the record through the same parser createUpdate uses, and size it
  // (which walks the same string and name writers as encode), so anything hsd
  // would reject is caught here instead of at signing time. encode() itself is
  // avoided because it throws on anything past 512 bytes, and the size limit
  // applies to the whole set, which encodedSize reports.
  try {
    Resource.fromJSON({records: [record]}).getSize(new Map());
  } catch (e: any) {
    return {error: e.message || "Invalid record."};
  }

  return {record};
};

// Encoded size of a full record set, or null if hsd can't parse it. Uses
// getSize with a compression map, which matches encode() byte for byte; encode
// itself can't be used here because it throws past 512 bytes instead of
// reporting how far over the set is.
export const encodedSize = (records: UpdateRecordType[]): number | null => {
  try {
    return Resource.fromJSON({records}).getSize(new Map());
  } catch (e) {
    return null;
  }
};

// Hex of the encoded record set, used to tell whether an edit changed
// anything once hsd has normalized it (IP formats, trailing dots, hex case).
export const encodedHex = (records: UpdateRecordType[]): string | null => {
  try {
    return Resource.fromJSON({records}).encode().toString("hex");
  } catch (e) {
    return null;
  }
};
