/**
 * Few-shot / eval separation. The director's prompt teaches by example ("user: make it feel more premium" →
 * design_slide). An eval message that repeats or closely paraphrases one of those examples measures nothing — the
 * answer is in the prompt — and inflates the routing score. This finds such pairs so the test suite can fail on them.
 *
 * Two messages overlap when, after normalising (lower case, punctuation and filler words removed, simple plurals
 * folded), they are equal, one contains the other, or their content words are ≥ 60% the same (Jaccard).
 */

const FILLER = new Set(
  "a an the it its this that to of on for in at and or with my me i you your please can could would will just now also be is are some".split(" "),
);

const contentWords = (t: string) =>
  (t.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !FILLER.has(w)).map((w) => (w.length > 3 ? w.replace(/(?:es|s)$/, "") : w));

export interface Overlap {
  evalMessage: string;
  example: string;
  similarity: number;
  reason: "same" | "contains" | "similar";
}

export const JACCARD_LIMIT = 0.6;

export function overlap(a: string, b: string): Omit<Overlap, "evalMessage" | "example"> | null {
  const wa = contentWords(a);
  const wb = contentWords(b);
  if (!wa.length || !wb.length) return null;
  const ja = wa.join(" ");
  const jb = wb.join(" ");
  if (ja === jb) return { similarity: 1, reason: "same" };
  // containment only counts for real phrases (3+ content words), so "slide" alone never matches
  if ((wb.length >= 3 && ` ${ja} `.includes(` ${jb} `)) || (wa.length >= 3 && ` ${jb} `.includes(` ${ja} `))) return { similarity: 1, reason: "contains" };
  const A = new Set(wa);
  const B = new Set(wb);
  const inter = [...A].filter((w) => B.has(w)).length;
  const jaccard = inter / (A.size + B.size - inter);
  return jaccard >= JACCARD_LIMIT ? { similarity: Math.round(jaccard * 100) / 100, reason: "similar" } : null;
}

/** Every eval message that repeats or paraphrases a few-shot example. */
export function findOverlaps(evalMessages: string[], examples: string[]): Overlap[] {
  const out: Overlap[] = [];
  for (const m of evalMessages)
    for (const ex of examples) {
      const o = overlap(m, ex);
      if (o) out.push({ evalMessage: m, example: ex, ...o });
    }
  return out;
}
