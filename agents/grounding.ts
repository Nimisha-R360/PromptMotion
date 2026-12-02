/**
 * Factual grounding of generated slide content (readiness report 2.9). Pure functions, unit-tested in
 * agents/tests/grounding.test.ts.
 *
 *  - Number check: a statistic on a slide (a stat value, a percentage, an amount of money, a figure with k/M/B, a
 *    decimal) must come from what the user gave us — the prompt, their chat messages and feedback, or the text of an
 *    uploaded deck. Any other figure was made up by the model: it is marked "(example)" rather than shown as fact.
 *  - Coverage check: every figure and named thing in the request appears somewhere in the outline; missing ones are
 *    added to the goal of the slide they fit best, so the designer puts them on a slide.
 *  - Style feedback stays out of the copy: when the feedback is about the look ("calmer, more elegant") the slide
 *    keeps its previous words — the designer used to leak feedback into the text ("a calm, elegant journey").
 */
import type { Project, SlideBrief } from "@backend/lib/types";
import type { SlideSpec } from "@backend/runtime/types";

// ───────────────────────── numbers ─────────────────────────

export interface Figure {
  raw: string;
  value: number;
  /** a statistic (%, money, k/M/B, decimal, thousands separator) rather than a plain count or year */
  statistic: boolean;
}

const NUMBER = /(?<![\w.])([$€£₹¥]\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s?(%|percent\b|k\b|m\b|bn\b|b\b|million\b|billion\b|thousand\b|crore\b|lakh\b|x\b)?(?![\w])/gi;
const MULT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, lakh: 1e5, crore: 1e7 };

export function figuresIn(text: string | undefined | null): Figure[] {
  if (!text) return [];
  const out: Figure[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const [raw, currency, int, dec, unitRaw] = m;
    const unit = unitRaw?.toLowerCase();
    const base = Number(`${int.replace(/,/g, "")}${dec ?? ""}`);
    if (!Number.isFinite(base)) continue;
    const value = unit && MULT[unit] ? base * MULT[unit] : base;
    out.push({ raw: raw.trim(), value, statistic: !!currency || !!dec || int.includes(",") || (!!unit && unit !== "x") || unit === "x" });
  }
  return out;
}

const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9);

/** Everything the user supplied: the request, their chat messages and feedback, uploaded deck text. */
export function userText(project: Pick<Project, "prompt" | "messages" | "slides" | "options">, feedback?: string): string {
  const parts = [project.prompt, feedback];
  for (const m of project.messages ?? []) if (m.role === "user" && typeof m.content === "string") parts.push(m.content);
  for (const s of project.slides ?? []) if (s.brief?.locked) parts.push(briefText(s.brief));
  if (project.options?.slides) parts.push(String(project.options.slides));
  return parts.filter(Boolean).join("\n");
}

const briefText = (b: Partial<SlideBrief>) =>
  [b.title, b.goal, b.subtitle, b.body, ...(b.bullets ?? []), ...(b.items ?? []).flatMap((i) => [i.heading, i.text]), ...(b.stats ?? []).flatMap((s) => [s.value, s.label])]
    .filter(Boolean)
    .join("\n");

export const EXAMPLE_MARK = "(example)";

/** Mark each made-up statistic in a line: "Boosts battery life by 40%" → "Boosts battery life by 40% (example)". */
function markLine(line: string | undefined, allowed: number[], everyNumber = false): { text: string | undefined; marked: string[] } {
  if (!line) return { text: line, marked: [] };
  const marked: string[] = [];
  const text = line.replace(NUMBER, (raw, ...rest) => {
    const offset = rest[rest.length - 2] as number;
    if (line.slice(offset + raw.length).trimStart().startsWith(EXAMPLE_MARK)) return raw; // already marked
    const f = figuresIn(raw)[0];
    if (!f || (!f.statistic && !everyNumber) || allowed.some((a) => same(a, f.value))) return raw;
    marked.push(f.raw);
    return `${raw.trimEnd()} ${EXAMPLE_MARK}${raw.endsWith(" ") ? " " : ""}`;
  });
  return { text, marked };
}

/**
 * Mark the figures in a slide that no user text supports. Stat values are checked whatever they look like (a stat
 * is a claim); in other text, only statistics are (plain counts and years are left alone).
 */
export function markUngrounded<T extends Partial<SlideSpec> & Partial<SlideBrief>>(slide: T, sources: string): { slide: T; marked: string[] } {
  const allowed = figuresIn(sources).map((f) => f.value);
  const marked: string[] = [];
  const line = (t: string | undefined, every = false) => {
    const r = markLine(t, allowed, every);
    marked.push(...r.marked);
    return r.text;
  };
  const out = { ...slide };
  if (out.title !== undefined) out.title = line(out.title)!;
  if (out.subtitle) out.subtitle = line(out.subtitle);
  if (out.body) out.body = line(out.body);
  if (out.goal) out.goal = line(out.goal);
  if (out.bullets) out.bullets = out.bullets.map((b) => line(b)!);
  if (out.items) out.items = out.items.map((i) => ({ ...i, heading: line(i.heading)!, text: line(i.text)! }));
  if (out.stats)
    out.stats = out.stats.map((s) => {
      // the value shows big on the slide: the mark goes on its label
      const v = markLine(s.value, allowed, true);
      if (!v.marked.length) return s;
      marked.push(...v.marked);
      return { ...s, label: s.label?.includes(EXAMPLE_MARK) ? s.label : `${s.label ?? ""} ${EXAMPLE_MARK}`.trim() };
    });
  return { slide: out, marked };
}

// ───────────────────────── coverage ─────────────────────────

const COMMON = new Set(
  "A An The I We You It This That These Those My Our Your Explain Make Create Show Teach Launch Video Slide Slides Presentation Deck Use Add With For From About How What Why When Where Who And Or But In On At To Of Q1 Q2 Q3 Q4 Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December".split(
    " ",
  ),
);

/** Names in the request (capitalised words not starting a sentence, e.g. "Nimbus", "Marie Curie"). */
export function namesIn(text: string): string[] {
  const out = new Set<string>();
  for (const sentence of text.split(/(?<=[.!?:\n])\s+/)) {
    const words = sentence.match(/[A-Za-z][\w'-]*/g) ?? [];
    for (let i = 1; i < words.length; i++) {
      const w = words[i];
      if (/^[A-Z][a-z]/.test(w) && w.length >= 3 && !COMMON.has(w)) out.add(w);
    }
  }
  return [...out];
}

/** Figures and names from the request that the outline doesn't mention anywhere. */
export function missingFromOutline(request: string, briefs: Partial<SlideBrief>[]): { figures: string[]; names: string[] } {
  const outline = briefs.map(briefText).join("\n");
  const have = figuresIn(outline).map((f) => f.value);
  const figures = figuresIn(request)
    .filter((f) => f.statistic && !have.some((h) => same(h, f.value)))
    .map((f) => f.raw);
  const lower = outline.toLowerCase();
  const names = namesIn(request).filter((n) => !lower.includes(n.toLowerCase()));
  return { figures: [...new Set(figures)], names };
}

const words = (t: string) => new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !["slide", "with", "that", "this", "from", "your"].includes(w)));

/**
 * Put every missing figure (with the words around it in the request) and name into the goal of the slide it fits
 * best — by shared words, preferring content slides over the opening and closing ones.
 */
export function ensureCoverage<T extends Partial<SlideBrief>>(briefs: T[], request: string): { briefs: T[]; added: string[] } {
  const { figures, names } = missingFromOutline(request, briefs);
  if (!briefs.length || (!figures.length && !names.length)) return { briefs, added: [] };
  const out = briefs.map((b) => ({ ...b }));
  const sentences = request.split(/(?<=[.!?\n])\s+|;\s+/);
  const added: string[] = [];
  const contentIdx = out.length > 2 ? out.map((_, i) => i).slice(1, -1) : out.map((_, i) => i);
  const bestFor = (snippet: string) => {
    const w = words(snippet);
    let best = contentIdx[0];
    let score = -1;
    for (const i of contentIdx) {
      const bw = words(briefText(out[i]));
      const s = [...w].filter((x) => bw.has(x)).length;
      if (s > score) [best, score] = [i, s];
    }
    return best;
  };
  for (const f of figures) {
    const snippet = (sentences.find((s) => s.includes(f)) ?? f).trim().slice(0, 160);
    const i = bestFor(snippet);
    out[i].goal = `${out[i].goal ? `${out[i].goal} ` : ""}Include this fact from the request: ${snippet}`;
    added.push(f);
  }
  if (names.length) {
    out[0].goal = `${out[0].goal ? `${out[0].goal} ` : ""}Mention: ${names.join(", ")}.`;
    added.push(...names);
  }
  return { briefs: out, added };
}

// ───────────────────────── style feedback vs copy ─────────────────────────

/** feedback that asks for different words (then the designer may rewrite the copy) */
const ASKS_FOR_WORDS =
  /\b(text|copy|words?|wording|title|headline|heading|subtitle|bullets?|points?|sentences?|rewrite|rephrase|reword|say|says|mention|typo|spelling|translate|language|tone of voice|numbers?|stats?|figures?|facts?|add|remove|replace|change the)\b/i;

export const isStyleOnly = (feedback: string | undefined) => !!feedback?.trim() && !ASKS_FOR_WORDS.test(feedback);

const TEXT_FIELDS = ["title", "subtitle", "body", "bullets", "items", "stats"] as const;

/**
 * A redesign for look-only feedback keeps the slide's words: the previous design's text fields are carried over (a
 * field the new layout needs and the old design didn't have stays as designed).
 */
export function keepCopyForStyleFeedback(prev: SlideSpec | null | undefined, next: SlideSpec, feedback: string | undefined): SlideSpec {
  if (!prev || !isStyleOnly(feedback)) return next;
  const out = { ...next } as Record<string, unknown>;
  for (const k of TEXT_FIELDS) {
    const v = (prev as unknown as Record<string, unknown>)[k];
    if (v !== undefined && v !== null && !(Array.isArray(v) && !v.length)) out[k] = v;
  }
  return out as unknown as SlideSpec;
}
