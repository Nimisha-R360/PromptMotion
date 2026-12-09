/**
 * `@Character` mentions in the user's words: "@Maya walks into the café", "@Captain Rex v2 waves". Matched against the
 * names of the user's own characters (names may contain spaces), longest names first so "@Max" never steals
 * "@Maxine". `vN` right after a name asks for that version explicitly. Pure (unit-tested).
 */

export interface Mention {
  /** the character's name as stored */
  name: string;
  /** an explicit version ("@Maya v2"), else undefined: the pinned / latest one */
  version?: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function findMentions(texts: (string | undefined | null)[], names: string[]): Mention[] {
  const text = texts.filter(Boolean).join("\n");
  if (!text.includes("@")) return [];
  const found = new Map<string, Mention>();
  let rest = text;
  for (const name of [...new Set(names)].filter((n) => n.trim()).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`@${escapeRe(name.trim()).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}_])(?:\\s+v(\\d{1,4})\\b)?`, "giu");
    let m: RegExpExecArray | null;
    while ((m = re.exec(rest))) {
      const key = name.toLowerCase();
      const version = m[1] ? Number(m[1]) : undefined;
      const prev = found.get(key);
      // an explicit version wins over a bare mention of the same character
      if (!prev || (version && !prev.version)) found.set(key, { name, ...(version ? { version } : {}) });
    }
    // a longer name already matched can't be matched again as a shorter one
    rest = rest.replace(re, " ");
  }
  return [...found.values()];
}
