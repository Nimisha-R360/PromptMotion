import { VISUAL_KINDS, type Visual, type VisualKind, type VisualPart } from "@backend/runtime/types";
import { findElement, findMolecule } from "@backend/runtime/visuals";

/**
 * The slide designer's "visual" layout helpers: spotting a lesson, guessing what a slide should draw from its words,
 * and cleaning the model's `visual` field before it is saved.
 *
 * The facts in the drawing (protons, neutrons, shells, bonds) come from the runtime's tables (backend/runtime/
 * visuals.ts), so here only the kind and the subject are chosen.
 */

/** a request to teach something (a lesson, a class, a science topic): middle slides show their subject as a visual */
export const TEACHING_RE =
  /\b(lesson|lessons|teach|teaching|class\s*\d{1,2}|grade\s*\d{1,2}|std\.?\s*\d{1,2}|students?|pupils?|school|classroom|syllabus|chapter|explain(?:er)?|learn(?:ing)?|science|chemistry|physics|biology|geography|astronomy|kids?|children)\b/i;

export interface VisualHint {
  kind: VisualKind;
  subject?: string;
}

// what each kind of drawing is for, by the words that name it (checked in this order: the most specific first)
const MOLECULE_WORDS: [RegExp, string][] = [
  [/\bwater\b|\bh2o\b/i, "H2O"],
  [/\bcarbon dioxide\b|\bco2\b/i, "CO2"],
  [/\bcarbon monoxide\b/i, "CO"],
  [/\bmethane\b|\bch4\b/i, "CH4"],
  [/\bammonia\b|\bnh3\b/i, "NH3"],
  [/\b(table |common )?salt\b|\bsodium chloride\b|\bnacl\b/i, "NaCl"],
  [/\bozone\b|\bo3\b/i, "O3"],
  [/\bhydrogen chloride\b|\bhcl\b/i, "HCl"],
];
const CYCLE_RE = /\b(water|carbon|nitrogen|rock|life|oxygen|menstrual|cell|krebs)\s+cycle\b|\bcycle\b|\blife ?cycle\b/i;
const ORBIT_RE = /\b(solar system|planets?|orbits?|orbiting|revolv\w*|moon(s)? (of|around)|earth and (the )?moon)\b/i;
const LAYER_RE = /\b(layers?|interior of the earth|earth'?s (interior|structure)|crust|mantle|atmosphere|strata|epidermis)\b/i;
const FLOW_RE = /\b(process|steps?|stages? of|how .{2,40} works?|digestion|photosynthesis|respiration|manufactur\w*|pipeline|journey|becomes? (a )?law|from .{2,30} to )\b/i;
const PARTS_RE = /\b(parts? of|structure of|anatomy|diagram of|components? of|organs? of|parts|cell|plant|flower|eye|heart|ear|brain|computer|leaf)\b/i;
const ATOM_RE = /\b(atoms?|atomic|bohr|electrons?|protons?|neutrons?|nucleus|shells?|element)\b/i;
const MOLECULE_RE = /\b(molecules?|compound|bond(s|ing)?|formula)\b/i;
const FORMULA_RE = /\b(h2o|co2|ch4|nh3|nacl|o3|hcl)\b/i;
/** the element name as a whole word of the text (lower case), or "" */
const findWord = (text: string, name: string) => (new RegExp(`\\b${name}\\b`, "i").test(text) ? name.toLowerCase() : "");

/** the centre of an orbit drawing, from the words */
function orbitCentre(text: string): string {
  if (/\bmoon\b/i.test(text) && !/\bsolar system|planets\b/i.test(text)) return "Earth";
  return "Sun";
}

/** a few words after "parts of" / "structure of" …: what the whole thing is */
function partsSubject(text: string): string | undefined {
  const m = /\b(?:parts? of|structure of|anatomy of|diagram of|components? of|organs? of)\s+(?:an?\s+|the\s+)?([a-z][a-z' -]{1,30}?)(?=[.,;:!?]|\s+(?:and|with|for|in|to)\b|$)/i.exec(text);
  if (m) return title(m[1].trim());
  const named = /\b(cell|plant|flower|eye|heart|ear|brain|computer|leaf)\b/i.exec(text);
  return named ? title(named[1]) : undefined;
}

const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * What a slide about `text` (its title and goal, and any feedback) should draw, or null when its words name nothing
 * drawable. `index` is the slide's position (kept for callers; the guess depends on the words only).
 */
export function inferVisual(text: string, index: number): VisualHint | null {
  void index;
  const t = text.trim();
  if (!t) return null;

  // a named element ("the carbon atom", "Sodium atom") → its atom; names only (symbols like "He" or "S" are ordinary words too)
  if (ATOM_RE.test(t) && !MOLECULE_RE.test(t)) {
    const el = t.split(/[^A-Za-z]+/).filter((w) => w.length > 2).map((w) => findElement(w)).find((e) => e && e[1].toLowerCase() === findWord(t, e[1]));
    if (el) return { kind: "atom", subject: el[1] };
  }
  // a named molecule ("water molecule", "CO2"), not "the water cycle" or "save water"
  if (!CYCLE_RE.test(t) && (MOLECULE_RE.test(t) || FORMULA_RE.test(t))) {
    const named = MOLECULE_WORDS.find(([re]) => re.test(t));
    if (named) return { kind: "molecule", subject: named[1] };
  }
  const formula = /\b(?:[A-Z][a-z]?\d?){2,4}\b/.exec(t)?.[0];
  if (formula && /\d/.test(formula) && findMolecule(formula)) return { kind: "molecule", subject: formula };

  if (CYCLE_RE.test(t)) return { kind: "cycle" };
  if (ORBIT_RE.test(t)) return { kind: "orbits", subject: orbitCentre(t) };
  if (LAYER_RE.test(t)) return { kind: "layers" };
  if (ATOM_RE.test(t)) return { kind: "atom", subject: "Carbon" };
  if (MOLECULE_RE.test(t)) return { kind: "molecule", subject: "H2O" };
  if (FLOW_RE.test(t)) return { kind: "flow" };
  if (PARTS_RE.test(t)) return { kind: "parts", subject: partsSubject(t) };
  return null;
}

const oneLine = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * The model's `visual` field made safe to draw: a known kind, a short subject, 2-6 parts each with a name and one
 * sentence. Undefined when nothing usable is left (the slide then gets a text layout instead).
 */
export function cleanVisual(raw: unknown): Visual | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as { kind?: unknown; subject?: unknown; parts?: unknown };
  const kind = (VISUAL_KINDS as readonly string[]).includes(r.kind as string) ? (r.kind as VisualKind) : undefined;
  if (!kind) return undefined;
  const parts: VisualPart[] = (Array.isArray(r.parts) ? r.parts : [])
    .map((p) => ({ label: oneLine((p as VisualPart | null)?.label, 40), text: oneLine((p as VisualPart | null)?.text, 200) }))
    .filter((p) => p.label)
    .slice(0, 6);
  if (parts.length < 2) return undefined;
  const subject = oneLine(r.subject, 40) || undefined;
  return { kind, ...(subject ? { subject } : {}), parts };
}
