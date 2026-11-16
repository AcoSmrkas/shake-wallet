import punycode from "punycode";

export const toUnicode = (name: string): string => {
  try {
    return punycode.toUnicode(name);
  } catch(e) {}

  return name;
};

export const toASCII = (name: string): string => {
  try {
    return punycode.toASCII(name);
  } catch(e) {}

  return name;
};

export const formatName = (name: string) => {
  if (!name)
    return name;

  try {
    const unicode = punycode.toUnicode(name);
    if (unicode !== name) {
      return `${name}/ (${unicode})`;
    }
  } catch(e) {}

  return `${name}/`;
};

// Whether a name from getnameinfo can no longer be updated. hsd's `expired`
// field is not usable for this: it means the name has expired at some point,
// and stays set after the name is auctioned and registered again. The stats
// count down to the end of the renewal window instead. createUpdate checks
// expiry at the next block's height, so one block left is already too late.
export const isNameExpired = (info: any): boolean =>
  !!info &&
  (info.revoked > 0 ||
    (typeof info.stats?.blocksUntilExpire === "number" &&
      info.stats.blocksUntilExpire <= 1));
