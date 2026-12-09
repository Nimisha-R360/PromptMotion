import type { Theme } from "./themes";
import type { Seek } from "./dom";
import { h } from "./dom";
import { VISUAL_KINDS, type Visual, type VisualKind, type VisualPart } from "./types";

/**
 * The "visual" layout's drawing: the slide's subject itself (an atom, a molecule, orbits, a cycle, layers, labelled
 * parts or a process), drawn as SVG and animated on the scene clock, with a panel that explains each part in turn.
 *
 *  - The drawing is a pure function of time (`seek(t)`), so the MP4 recorder gets the same picture on every frame.
 *  - The tour: the drawing builds in, then each part is highlighted and explained for an equal share of the slide.
 *  - In the live player a part can also be hovered or tapped (it stays pinned until tapped again); not when recording.
 *  - Facts that must be right (protons, neutrons, shells, bonds) come from the tables below: the model only names the
 *    element or the formula. An unknown subject falls back to the "parts" drawing.
 *  - All text goes in with textContent: nothing the model wrote is parsed as markup.
 */

export interface BuiltVisual {
  /** the drawing (right half of the slide) */
  figure: HTMLElement;
  /** the explanation panel (under the title) */
  panel: HTMLElement;
  seek: Seek;
}

const NS = "http://www.w3.org/2000/svg";
const C = 500; // centre of the 1000 × 1000 viewBox
type Attrs = Record<string, string | number>;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}, parent?: Element, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text != null) el.textContent = text;
  parent?.appendChild(el);
  return el;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const polar = (r: number, a: number): [number, number] => [C + r * Math.cos(a), C + r * Math.sin(a)];

// ───────────── facts ─────────────

/** [symbol, name, protons, neutrons (most common isotope), electrons per shell] */
const ELEMENTS: [string, string, number, number, number[]][] = [
  ["H", "Hydrogen", 1, 0, [1]],
  ["He", "Helium", 2, 2, [2]],
  ["Li", "Lithium", 3, 4, [2, 1]],
  ["Be", "Beryllium", 4, 5, [2, 2]],
  ["B", "Boron", 5, 6, [2, 3]],
  ["C", "Carbon", 6, 6, [2, 4]],
  ["N", "Nitrogen", 7, 7, [2, 5]],
  ["O", "Oxygen", 8, 8, [2, 6]],
  ["F", "Fluorine", 9, 10, [2, 7]],
  ["Ne", "Neon", 10, 10, [2, 8]],
  ["Na", "Sodium", 11, 12, [2, 8, 1]],
  ["Mg", "Magnesium", 12, 12, [2, 8, 2]],
  ["Al", "Aluminium", 13, 14, [2, 8, 3]],
  ["Si", "Silicon", 14, 14, [2, 8, 4]],
  ["P", "Phosphorus", 15, 16, [2, 8, 5]],
  ["S", "Sulfur", 16, 16, [2, 8, 6]],
  ["Cl", "Chlorine", 17, 18, [2, 8, 7]],
  ["Ar", "Argon", 18, 22, [2, 8, 8]],
  ["K", "Potassium", 19, 20, [2, 8, 8, 1]],
  ["Ca", "Calcium", 20, 20, [2, 8, 8, 2]],
  ["Fe", "Iron", 26, 30, [2, 8, 14, 2]],
  ["Cu", "Copper", 29, 35, [2, 8, 18, 1]],
  ["Zn", "Zinc", 30, 35, [2, 8, 18, 2]],
];
const ALIASES: Record<string, string> = { aluminum: "Al", sulphur: "S" };

export function findElement(subject: string | undefined) {
  const s = (subject ?? "").trim();
  if (!s) return undefined;
  const word = s.toLowerCase().replace(/\b(atom|element|an?|the|of)\b/g, " ").trim();
  const sym = ALIASES[word] ?? s;
  return ELEMENTS.find(([symbol, name]) => symbol === sym || symbol.toLowerCase() === word || name.toLowerCase() === word || word.split(/\s+/).includes(name.toLowerCase()));
}

interface MolAtom {
  el: string;
  x: number;
  y: number;
}
interface MolBond {
  a: number;
  b: number;
  /** 1 single · 2 double · 3 triple · 0 ionic */
  order: 0 | 1 | 2 | 3;
}
interface Molecule {
  name: string;
  atoms: MolAtom[];
  bonds: MolBond[];
}

/** hand-placed common molecules (x / y in bond lengths around the centre) */
const MOLECULES: Record<string, Molecule> = {
  H2O: { name: "Water", atoms: [{ el: "O", x: 0, y: -0.25 }, { el: "H", x: -0.8, y: 0.45 }, { el: "H", x: 0.8, y: 0.45 }], bonds: [{ a: 0, b: 1, order: 1 }, { a: 0, b: 2, order: 1 }] },
  CO2: { name: "Carbon dioxide", atoms: [{ el: "O", x: -1.1, y: 0 }, { el: "C", x: 0, y: 0 }, { el: "O", x: 1.1, y: 0 }], bonds: [{ a: 0, b: 1, order: 2 }, { a: 1, b: 2, order: 2 }] },
  CH4: {
    name: "Methane",
    atoms: [{ el: "C", x: 0, y: 0 }, { el: "H", x: 0, y: -1 }, { el: "H", x: 1, y: 0 }, { el: "H", x: 0, y: 1 }, { el: "H", x: -1, y: 0 }],
    bonds: [1, 2, 3, 4].map((b) => ({ a: 0, b, order: 1 as const })),
  },
  NH3: {
    name: "Ammonia",
    atoms: [{ el: "N", x: 0, y: -0.2 }, { el: "H", x: -0.9, y: 0.4 }, { el: "H", x: 0.9, y: 0.4 }, { el: "H", x: 0, y: 0.85 }],
    bonds: [1, 2, 3].map((b) => ({ a: 0, b, order: 1 as const })),
  },
  NaCl: { name: "Sodium chloride (salt)", atoms: [{ el: "Na", x: -0.65, y: 0 }, { el: "Cl", x: 0.65, y: 0 }], bonds: [{ a: 0, b: 1, order: 0 }] },
  O2: { name: "Oxygen", atoms: [{ el: "O", x: -0.6, y: 0 }, { el: "O", x: 0.6, y: 0 }], bonds: [{ a: 0, b: 1, order: 2 }] },
  N2: { name: "Nitrogen", atoms: [{ el: "N", x: -0.6, y: 0 }, { el: "N", x: 0.6, y: 0 }], bonds: [{ a: 0, b: 1, order: 3 }] },
  H2: { name: "Hydrogen", atoms: [{ el: "H", x: -0.5, y: 0 }, { el: "H", x: 0.5, y: 0 }], bonds: [{ a: 0, b: 1, order: 1 }] },
  Cl2: { name: "Chlorine", atoms: [{ el: "Cl", x: -0.6, y: 0 }, { el: "Cl", x: 0.6, y: 0 }], bonds: [{ a: 0, b: 1, order: 1 }] },
  HCl: { name: "Hydrogen chloride", atoms: [{ el: "H", x: -0.6, y: 0 }, { el: "Cl", x: 0.6, y: 0 }], bonds: [{ a: 0, b: 1, order: 1 }] },
  CO: { name: "Carbon monoxide", atoms: [{ el: "C", x: -0.6, y: 0 }, { el: "O", x: 0.6, y: 0 }], bonds: [{ a: 0, b: 1, order: 3 }] },
  O3: { name: "Ozone", atoms: [{ el: "O", x: -0.9, y: 0.35 }, { el: "O", x: 0, y: -0.25 }, { el: "O", x: 0.9, y: 0.35 }], bonds: [{ a: 0, b: 1, order: 2 }, { a: 1, b: 2, order: 1 }] },
};
const MOLECULE_NAMES: Record<string, string> = {
  water: "H2O",
  "carbon dioxide": "CO2",
  methane: "CH4",
  ammonia: "NH3",
  salt: "NaCl",
  "common salt": "NaCl",
  "table salt": "NaCl",
  "sodium chloride": "NaCl",
  oxygen: "O2",
  nitrogen: "N2",
  hydrogen: "H2",
  chlorine: "Cl2",
  "hydrogen chloride": "HCl",
  "carbon monoxide": "CO",
  ozone: "O3",
};

/** "H2O" → [["H", 2], ["O", 1]] (null when it isn't a simple formula of known elements) */
function parseFormula(f: string): [string, number][] | null {
  const parts = [...f.matchAll(/([A-Z][a-z]?)(\d*)/g)];
  if (!parts.length || parts.map((m) => m[0]).join("") !== f) return null;
  const out: [string, number][] = parts.map((m) => [m[1], m[2] ? Number(m[2]) : 1]);
  return out.every(([el, n]) => findElement(el) && n > 0 && n <= 8) && out.reduce((s, [, n]) => s + n, 0) <= 9 ? out : null;
}

export function findMolecule(subject: string | undefined): Molecule | undefined {
  const s = (subject ?? "").trim().replace(/[₀-₉]/g, (d) => String(d.charCodeAt(0) - 0x2080));
  if (!s) return undefined;
  const key = MOLECULES[s] ? s : MOLECULE_NAMES[s.toLowerCase().replace(/\b(molecule|of|an?|the)\b/g, " ").replace(/\s+/g, " ").trim()];
  if (key && MOLECULES[key]) return MOLECULES[key];
  // any other small formula: the first non-hydrogen atom in the middle, the rest around it, single bonds
  const counts = parseFormula(s);
  if (!counts) return undefined;
  const flat = counts.flatMap(([el, n]) => Array<string>(n).fill(el));
  if (flat.length < 2) return undefined;
  const centre = flat.findIndex((el) => el !== "H");
  const mid = centre < 0 ? 0 : centre;
  const rest = flat.filter((_, i) => i !== mid);
  const atoms: MolAtom[] = [{ el: flat[mid], x: 0, y: 0 }, ...rest.map((el, i) => ({ el, x: Math.cos(-Math.PI / 2 + (i * 2 * Math.PI) / rest.length), y: Math.sin(-Math.PI / 2 + (i * 2 * Math.PI) / rest.length) }))];
  return { name: s, atoms, bonds: rest.map((_, i) => ({ a: 0, b: i + 1, order: 1 as const })) };
}

// ───────────── drawing ─────────────

interface Drawn {
  /** one group per explained part (highlighted in turn) */
  groups: SVGGElement[];
  /** motion that runs all the time (orbits turning, arrows flowing) */
  tick?: (t: number) => void;
}

/** the label words of a part, for matching it to something drawn */
const words = (p: VisualPart) => `${p.label} ${p.text}`.toLowerCase();

/** colours from the theme: alternating accents at a few strengths */
function palette(theme: Theme, i: number, alpha = 1): string {
  const base = i % 2 ? theme.accent2 : theme.accent;
  return alpha >= 1 ? base : `color-mix(in srgb, ${base} ${Math.round(alpha * 100)}%, transparent)`;
}

function label(parent: Element, x: number, y: number, text: string, size: number, theme: Theme, opts: { weight?: number; fill?: string; anchor?: string } = {}) {
  return svg("text", { x, y, "font-size": size, "font-weight": opts.weight ?? 600, "text-anchor": opts.anchor ?? "middle", "dominant-baseline": "middle", fill: opts.fill ?? theme.text }, parent, text);
}

/** a label in a rounded box (cycle stages, flow steps, named parts); wraps to two lines */
function box(parent: Element, cx: number, cy: number, w: number, hgt: number, text: string, theme: Theme, i: number) {
  svg("rect", { x: cx - w / 2, y: cy - hgt / 2, width: w, height: hgt, rx: 22, fill: theme.bg2, stroke: palette(theme, i), "stroke-width": 3 }, parent);
  const lines = wrap(text, Math.max(8, Math.floor(w / 17)));
  const size = lines.length > 1 ? 28 : 32;
  lines.forEach((ln, k) => label(parent, cx, cy + (k - (lines.length - 1) / 2) * (size + 4), ln, size, theme));
}

function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of text.split(/\s+/)) {
    if (line && (line + " " + w).length > max) {
      out.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  if (out.length <= 2) return out;
  return [out[0], `${out.slice(1).join(" ").slice(0, max - 1)}…`];
}

function arrowHead(defs: SVGDefsElement, id: string, color: string) {
  const m = svg("marker", { id, viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, defs);
  svg("path", { d: "M0,0 L10,5 L0,10 z", fill: color }, m);
}

let uid = 0;

function drawAtom(root: SVGGElement, parts: VisualPart[], theme: Theme, subject: string | undefined): Drawn | null {
  const el = findElement(subject);
  if (!el) return null;
  const [symbol, name, p, n, shells] = el;
  const nucleus = svg("g", {}, root);
  svg("circle", { cx: C, cy: C, r: 78, fill: palette(theme, 0, 0.28), stroke: theme.accent, "stroke-width": 3 }, nucleus);
  // the nucleons, packed in a small spiral (at most 40 drawn; the caption gives the real numbers)
  const shown = Math.min(40, p + n);
  for (let k = 0; k < shown; k++) {
    const r = 9 * Math.sqrt(k) * (shown > 20 ? 0.95 : 1.25);
    const a = k * 2.4;
    svg("circle", { cx: C + r * Math.cos(a), cy: C + r * Math.sin(a), r: 11, fill: k % 2 === 0 && k / 2 < p ? theme.accent : theme.muted }, nucleus);
  }
  label(nucleus, C, C + 112, `${p} p⁺ · ${n} n`, 28, theme, { fill: theme.muted });
  const shellGroups: SVGGElement[] = [];
  const spinners: { g: SVGGElement; speed: number }[] = [];
  const electrons: SVGGElement = svg("g", {});
  shells.forEach((count, s) => {
    const r = 175 + s * (shells.length > 3 ? 82 : 100);
    const g = svg("g", {}, root);
    svg("circle", { cx: C, cy: C, r, fill: "none", stroke: theme.muted, "stroke-opacity": 0.5, "stroke-width": 2.5 }, g);
    label(g, C + r + 4, C - 18, String(count), 24, theme, { fill: theme.muted, anchor: "start" });
    shellGroups.push(g);
    const spin = svg("g", {}, electrons);
    for (let e = 0; e < count; e++) {
      const [x, y] = polar(r, (e * 2 * Math.PI) / count);
      svg("circle", { cx: x, cy: y, r: 13, fill: theme.accent2 }, spin);
    }
    spinners.push({ g: spin, speed: 26 / (s + 1) });
  });
  root.appendChild(electrons);
  label(root, C, C + 470, `${name} (${symbol})`, 34, theme, { weight: 700 });
  const groups = parts.map((part) => {
    const w = words(part);
    const shell = /\b(shell|orbit|energy level|level)\s*(\d)/.exec(w) ?? /\b(first|second|third|fourth|outer(most)?|inner(most)?)\s+(shell|orbit|level)/.exec(w);
    if (shell) {
      const ord: Record<string, number> = { first: 0, inner: 0, innermost: 0, second: 1, third: 2, fourth: 3, outer: shells.length - 1, outermost: shells.length - 1 };
      const idx = /\d/.test(shell[2] ?? "") ? Number(shell[2]) - 1 : (ord[shell[1]] ?? 0);
      return shellGroups[Math.max(0, Math.min(shellGroups.length - 1, idx))];
    }
    if (/\b(nucleus|proton|neutron|nucleons?)\b/.test(w)) return nucleus;
    if (/\belectrons?\b/.test(w)) return electrons;
    return root;
  });
  return { groups, tick: (t) => spinners.forEach(({ g, speed }) => g.setAttribute("transform", `rotate(${(t * speed) % 360} ${C} ${C})`)) };
}

function drawMolecule(root: SVGGElement, parts: VisualPart[], theme: Theme, subject: string | undefined): Drawn | null {
  const mol = findMolecule(subject);
  if (!mol) return null;
  const unit = mol.atoms.length > 3 ? 250 : 300;
  const pos = mol.atoms.map((a) => [C + a.x * unit, C + a.y * unit] as const);
  const radius = (el: string) => (el === "H" ? 62 : 92);
  // the atoms and bonds rock gently; the name below stays level
  const rock = svg("g", {}, root);
  const bondGroup = svg("g", {}, rock);
  for (const b of mol.bonds) {
    const [x1, y1] = pos[b.a];
    const [x2, y2] = pos[b.b];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = -(y2 - y1) / len;
    const ny = (x2 - x1) / len;
    const lines = b.order === 0 ? [0] : b.order === 1 ? [0] : b.order === 2 ? [-11, 11] : [-18, 0, 18];
    for (const off of lines)
      svg("line", { x1: x1 + nx * off, y1: y1 + ny * off, x2: x2 + nx * off, y2: y2 + ny * off, stroke: theme.muted, "stroke-width": 8, "stroke-linecap": "round", ...(b.order === 0 ? { "stroke-dasharray": "4 18" } : {}) }, bondGroup);
  }
  const symbols = [...new Set(mol.atoms.map((a) => a.el))];
  const atomGroups = new Map<string, SVGGElement>(symbols.map((s) => [s, svg("g", {}, rock)]));
  mol.atoms.forEach((a, i) => {
    const g = atomGroups.get(a.el)!;
    const [x, y] = pos[i];
    const c = symbols.indexOf(a.el);
    svg("circle", { cx: x, cy: y, r: radius(a.el), fill: palette(theme, c, a.el === "H" ? 0.45 : 0.75), stroke: palette(theme, c), "stroke-width": 3 }, g);
    label(g, x, y, a.el, a.el === "H" ? 40 : 52, theme, { weight: 700 });
  });
  label(root, C, C + 440, mol.name, 34, theme, { weight: 700 });
  const groups = parts.map((part) => {
    const w = words(part);
    if (/\b(bond|bonds|bonding|shared|sharing|ionic|covalent)\b/.test(w)) return bondGroup;
    const hit = symbols.find((s) => {
      const name = findElement(s)?.[1].toLowerCase() ?? "";
      return new RegExp(`\\b(${s.toLowerCase()}|${name})\\b`).test(w);
    });
    return hit ? atomGroups.get(hit)! : root;
  });
  return { groups, tick: (t) => rock.setAttribute("transform", `rotate(${(Math.sin(t * 0.6) * 5).toFixed(2)} ${C} ${C})`) };
}

function drawOrbits(root: SVGGElement, parts: VisualPart[], theme: Theme, subject: string | undefined): Drawn {
  svg("circle", { cx: C, cy: C, r: 92, fill: theme.accent2, opacity: 0.9 }, root);
  label(root, C, C, subject?.trim() || "Centre", 30, theme, { weight: 700, fill: theme.bg });
  const n = Math.max(1, parts.length);
  const bodies: { g: SVGGElement; r: number; speed: number; start: number }[] = [];
  const groups = parts.map((part, i) => {
    const g = svg("g", {}, root);
    const r = 160 + ((470 - 160) * (i + 0.5)) / n;
    svg("circle", { cx: C, cy: C, r, fill: "none", stroke: theme.muted, "stroke-opacity": 0.45, "stroke-width": 2.5 }, g);
    const body = svg("g", {}, g);
    svg("circle", { cx: 0, cy: 0, r: 20 + (i % 3) * 5, fill: palette(theme, i), stroke: theme.bg, "stroke-width": 3 }, body);
    label(body, 0, -46, part.label, 26, theme);
    bodies.push({ g: body, r, speed: 0.55 / Math.sqrt(i + 1), start: i * 2.1 });
    return g;
  });
  return {
    groups,
    tick: (t) =>
      bodies.forEach(({ g, r, speed, start }) => {
        const [x, y] = polar(r, start + t * speed);
        g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      }),
  };
}

function drawCycle(root: SVGGElement, parts: VisualPart[], theme: Theme, defs: SVGDefsElement): Drawn {
  const n = Math.max(2, parts.length);
  const R = 330;
  const id = `pm-vis-arrow-${++uid}`;
  arrowHead(defs, id, theme.muted);
  const arrows: SVGPathElement[] = [];
  const ang = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  for (let i = 0; i < parts.length; i++) {
    // an arc from this stage to the next, leaving room for the boxes
    const gap = Math.min(0.42, Math.PI / n - 0.1);
    const [x1, y1] = polar(R, ang(i) + gap);
    const [x2, y2] = polar(R, ang(i + 1) - gap);
    arrows.push(svg("path", { d: `M${x1},${y1} A${R},${R} 0 0 1 ${x2},${y2}`, fill: "none", stroke: theme.muted, "stroke-width": 5, "stroke-dasharray": "14 12", "marker-end": `url(#${id})` }, root));
  }
  const w = n > 4 ? 250 : 290;
  const groups = parts.map((part, i) => {
    const g = svg("g", {}, root);
    const [x, y] = polar(R, ang(i));
    box(g, x, y, w, 112, part.label, theme, i);
    svg("circle", { cx: x - w / 2 + 6, cy: y - 56 + 6, r: 22, fill: palette(theme, i) }, g);
    label(g, x - w / 2 + 6, y - 50, String(i + 1), 24, theme, { weight: 700, fill: theme.bg });
    return g;
  });
  return { groups, tick: (t) => arrows.forEach((a) => a.setAttribute("stroke-dashoffset", String((-t * 40) % 26))) };
}

function drawLayers(root: SVGGElement, parts: VisualPart[], theme: Theme): Drawn {
  const n = Math.max(1, parts.length);
  const inner = 90;
  const step = (470 - inner) / n;
  // outermost layer first, so each inner one sits on top of the layer around it; part i = layer i, innermost first
  const groups: SVGGElement[] = parts.map(() => svg("g", {}));
  for (let i = parts.length - 1; i >= 0; i--) {
    svg("circle", { cx: C, cy: C, r: inner + step * (i + 1), fill: palette(theme, i, 0.25 + 0.5 * (1 - i / n)), stroke: theme.bg, "stroke-width": 4 }, groups[i]);
    root.appendChild(groups[i]);
  }
  // the names over everything, each in the middle of its band (the core's in the centre)
  const names = svg("g", {}, root);
  parts.forEach((part, i) => label(names, C, i === 0 ? C : C - (inner + step * (i + 0.5)), part.label, i === 0 ? 30 : 26, theme, { weight: 700 }));
  return { groups };
}

function drawParts(root: SVGGElement, parts: VisualPart[], theme: Theme, subject: string | undefined): Drawn {
  const n = Math.max(1, parts.length);
  const R = 345;
  const ang = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const lines = svg("g", {}, root);
  svg("circle", { cx: C, cy: C, r: 150, fill: palette(theme, 0, 0.3), stroke: theme.accent, "stroke-width": 4 }, root);
  wrap(subject?.trim() || "", 12).forEach((ln, k, all) => label(root, C, C + (k - (all.length - 1) / 2) * 40, ln, 36, theme, { weight: 700 }));
  const groups = parts.map((part, i) => {
    const g = svg("g", {}, root);
    const [x, y] = polar(R, ang(i));
    const [lx, ly] = polar(155, ang(i));
    const ln = svg("line", { x1: lx, y1: ly, x2: x, y2: y, stroke: theme.muted, "stroke-width": 3 }, lines);
    g.appendChild(ln);
    svg("circle", { cx: lx, cy: ly, r: 9, fill: palette(theme, i) }, g);
    box(g, x, y, 250, 96, part.label, theme, i);
    return g;
  });
  return { groups };
}

function drawFlow(root: SVGGElement, parts: VisualPart[], theme: Theme, defs: SVGDefsElement): Drawn {
  const n = Math.max(1, parts.length);
  const id = `pm-vis-arrow-${++uid}`;
  arrowHead(defs, id, theme.muted);
  const top = 70;
  const slot = 860 / n;
  const hgt = Math.min(120, slot - 46);
  const arrows: SVGLineElement[] = [];
  const groups = parts.map((part, i) => {
    const g = svg("g", {}, root);
    const cy = top + slot * (i + 0.5);
    box(g, C, cy, 640, hgt, part.label, theme, i);
    svg("circle", { cx: C - 320, cy, r: 26, fill: palette(theme, i) }, g);
    label(g, C - 320, cy + 2, String(i + 1), 26, theme, { weight: 700, fill: theme.bg });
    if (i < parts.length - 1) arrows.push(svg("line", { x1: C, y1: cy + hgt / 2 + 6, x2: C, y2: cy + slot - hgt / 2 - 8, stroke: theme.muted, "stroke-width": 5, "stroke-dasharray": "10 8", "marker-end": `url(#${id})` }, root));
    return g;
  });
  return { groups, tick: (t) => arrows.forEach((a) => a.setAttribute("stroke-dashoffset", String((-t * 30) % 18))) };
}

function draw(kind: VisualKind, root: SVGGElement, defs: SVGDefsElement, parts: VisualPart[], theme: Theme, subject: string | undefined): Drawn {
  switch (kind) {
    case "atom":
      return drawAtom(root, parts, theme, subject) ?? drawParts(root, parts, theme, subject);
    case "molecule":
      return drawMolecule(root, parts, theme, subject) ?? drawParts(root, parts, theme, subject);
    case "orbits":
      return drawOrbits(root, parts, theme, subject);
    case "cycle":
      return drawCycle(root, parts, theme, defs);
    case "layers":
      return drawLayers(root, parts, theme);
    case "flow":
      return drawFlow(root, parts, theme, defs);
    case "parts":
    default:
      return drawParts(root, parts, theme, subject);
  }
}

// ───────────── the slide's drawing + explanation panel ─────────────

export function buildVisual(visual: Visual, theme: Theme, duration: number, recording: boolean): BuiltVisual {
  const kind: VisualKind = (VISUAL_KINDS as readonly string[]).includes(visual.kind) ? visual.kind : "parts";
  const parts = (visual.parts ?? []).filter((p) => p && p.label).slice(0, 6);

  const figure = h("figure", "pm-visual");
  figure.setAttribute("role", "img");
  figure.setAttribute("aria-label", [visual.subject, ...parts.map((p) => p.label)].filter(Boolean).join(", "));
  const root = svg("svg", { viewBox: "-20 -20 1040 1040", "aria-hidden": "true" });
  const defs = svg("defs", {}, root);
  // stage: the build-in zoom · body: the drawing (which may move on its own, e.g. a molecule rocking)
  const stage = svg("g", {}, root);
  const body = svg("g", {}, stage);
  const drawn = draw(kind, body, defs, parts, theme, visual.subject);
  figure.appendChild(root);

  // the panel: which part, its name, its explanation, and every part as a chip
  const panel = h("div", "pm-vis-panel");
  const step = h("div", "pm-vis-step");
  const name = h("p", "pm-vis-label");
  const text = h("p", "pm-vis-text");
  const chips = h("ul", "pm-vis-chips");
  const chipEls = parts.map((p) => {
    const li = h("li", recording ? undefined : "pm-vis-hot", p.label);
    chips.appendChild(li);
    return li;
  });
  panel.append(step, name, text, chips);
  if (!recording && parts.length) panel.appendChild(h("div", "pm-vis-hint", "Hover or tap a part to explain it"));

  /** a part chosen by the viewer stays until tapped again (live player only) */
  let pinned: number | null = null;
  let hovered: number | null = null;
  let shown = -2;
  const show = (i: number) => {
    if (i === shown) return;
    shown = i;
    const unique = new Set(drawn.groups);
    drawn.groups.forEach((g, k) => (k === i ? g.setAttribute("data-on", "") : g.removeAttribute("data-on")));
    // the active part stands out; the rest steps back (a part drawn as the whole picture dims nothing)
    const active = i >= 0 ? drawn.groups[i] : null;
    unique.forEach((g) => (g.style.opacity = !active || active === body || g === active ? "1" : "0.38"));
    chipEls.forEach((c, k) => c.classList.toggle("on", k === i));
    if (i < 0 || !parts[i]) {
      step.textContent = parts.length ? `${parts.length} parts` : "";
      name.textContent = visual.subject ?? "";
      text.textContent = "";
      return;
    }
    step.textContent = `Part ${i + 1} of ${parts.length}`;
    name.textContent = parts[i].label;
    text.textContent = parts[i].text;
  };

  if (!recording) {
    const bind = (el: Element, i: number) => {
      el.classList.add("pm-vis-hot");
      el.addEventListener("pointerenter", () => {
        hovered = i;
        show(i);
      });
      el.addEventListener("pointerleave", () => {
        if (hovered === i) hovered = null;
      });
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        pinned = pinned === i ? null : i;
        show(i);
      });
    };
    // only parts that have their own drawing are hot on the figure; every chip is
    drawn.groups.forEach((g, i) => g !== body && drawn.groups.indexOf(g) === i && bind(g, i));
    chipEls.forEach((c, i) => bind(c, i));
  }

  // the clock: build in, then each part in turn for an equal share of the slide
  const intro = 1.1;
  const span = Math.max(1.6, (Math.max(4, duration) - intro - 0.6) / Math.max(1, parts.length));
  const seek: Seek = (t) => {
    const k = ease(t / intro);
    stage.setAttribute("transform", `translate(${C} ${C}) scale(${(0.86 + 0.14 * k).toFixed(4)}) translate(${-C} ${-C})`);
    stage.style.opacity = k.toFixed(3);
    drawn.tick?.(Math.max(0, t));
    const tour = t < intro || !parts.length ? -1 : Math.min(parts.length - 1, Math.floor((t - intro) / span));
    show(pinned ?? hovered ?? tour);
  };
  seek(0);
  return { figure, panel, seek };
}
