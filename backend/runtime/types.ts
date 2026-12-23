// Shared types between the Next.js server (LLM, composer) and the in-page player runtime.

export type Framework = "remotion" | "anime" | "motion" | "gsap" | "remocn" | "onda" | "magicui" | "lottie";

export type Category =
  | "text" // headline / title effects (split chars/words)
  | "entrance" // block entrance (paragraph, image, quote)
  | "list" // staggered collections (bullets, cards, steps)
  | "number" // animated counters for stats
  | "chart" // data bars
  | "background" // full-bleed animated backdrop
  | "decor" // SVG shapes / ornaments
  | "transition" // scene-to-scene transition
  | "scene" // full-frame remocn scene (product UI, mockup, chart, template…) on a "showcase" slide
  | "card"; // Onda card components (whole content blocks, not an animation slot)

/** Animation slots on a slide; each maps to one registry category. */
export type Slot = "title" | "body" | "items" | "number" | "chart" | "background" | "decor" | "transition" | "scene";

export const SLOT_CATEGORY: Record<Slot, Category> = {
  title: "text",
  body: "entrance",
  items: "list",
  number: "number",
  chart: "chart",
  background: "background",
  decor: "decor",
  transition: "transition",
  scene: "scene",
};

export const LAYOUTS = [
  "hero",
  "title-bullets",
  "split-image",
  "stats",
  "big-number",
  "chart",
  "cards",
  "timeline",
  "quote",
  "closing",
  "showcase",
  "visual",
] as const;
export type Layout = (typeof LAYOUTS)[number];

export const LAYOUT_INFO: Record<Layout, string> = {
  hero: "Opening title slide: big title + subtitle",
  "title-bullets": "Title with 3-5 bullet points",
  "split-image": "Title + bullets on one side, image on the other",
  stats: "Title + 2-4 key statistics (value + label)",
  "big-number": "One huge headline number with a label and short body",
  chart: "Title + bar chart from 3-6 numeric data points",
  cards: "Title + 3-4 feature cards (heading + text)",
  timeline: "Title + 3-5 sequential steps (heading + text)",
  quote: "Large quotation (body) with author (subtitle)",
  closing: "Final call-to-action / thank-you slide",
  showcase: "Full-frame animated remocn scene (app UI, device mockup, terminal, chat, chart, logo or product reveal) with a short title",
  visual:
    "Drawn, animated, interactive model of the SUBJECT itself (an atom, a molecule, a solar system, a cycle, layers, labelled parts, a process) with each part explained in turn — for teaching / science / concept slides",
};

/**
 * What a "visual" slide draws (runtime/visuals.ts): the subject itself, animated, with every part explained in turn
 * (and on hover / click). The facts that must be right come from built-in tables (elements, molecules), so the
 * model only names the subject.
 */
export const VISUAL_KINDS = ["atom", "molecule", "orbits", "cycle", "layers", "parts", "flow"] as const;
export type VisualKind = (typeof VISUAL_KINDS)[number];
export const VISUAL_INFO: Record<VisualKind, string> = {
  atom: 'Bohr model of an atom: nucleus (protons + neutrons) and electrons orbiting in shells. "subject" = the element (e.g. "Carbon", "Na")',
  molecule: 'atoms joined by bonds. "subject" = the formula (e.g. "H2O", "CO2", "CH4", "NaCl")',
  orbits: 'bodies orbiting a centre (solar system, moon and earth). "subject" = the centre (e.g. "Sun"); parts = the orbiting bodies, inner to outer',
  cycle: "stages in a loop with arrows (water cycle, life cycle, rock cycle, carbon cycle). parts = the stages in order",
  layers: "nested layers from the inside out (layers of the earth, atmosphere, skin, cell wall). parts = the layers, innermost first",
  parts: 'a centre with its labelled parts around it (parts of a cell, a plant, the eye, a computer). "subject" = the whole thing',
  flow: "steps of a process from left to right with arrows (digestion, photosynthesis steps, how a bill becomes law). parts = the steps in order",
};

/** One explained part of a visual: shown on the drawing and explained in the side panel. */
export interface VisualPart {
  label: string;
  text: string;
}

export interface Visual {
  kind: VisualKind;
  /** atom: element name / symbol · molecule: formula · orbits / parts: the centre · others: optional heading */
  subject?: string;
  /** the parts explained in turn (and on hover / click) */
  parts: VisualPart[];
}

/** Per-slide visual treatment (cards, background tint, typography) — varies the look between slides. */
export const STYLES = ["glass", "solid", "outline", "gradient", "editorial", "split"] as const;
export type SlideStyle = (typeof STYLES)[number];
export const STYLE_INFO: Record<SlideStyle, string> = {
  glass: "frosted translucent cards on a dark backdrop (subtle, modern)",
  solid: "accent-tinted background with solid cards and accent edges (bold, confident)",
  outline: "transparent cards with thick accent outlines, uppercase title (techy, crisp)",
  gradient: "gradient title text and gradient-filled cards (vibrant, playful)",
  editorial: "left-aligned magazine look, thin rules, oversized numbers (elegant, calm)",
  split: "half-frame color block behind the content (dramatic, energetic)",
};

export interface Stat {
  value: string;
  label: string;
}
export interface Item {
  heading: string;
  text: string;
}

export interface SlideAnimations {
  title: string;
  body: string;
  items: string;
  number: string;
  chart: string;
  background: string;
  decor: string;
  transition: string;
  /** remocn scene component (showcase layout only) */
  scene?: string;
}

export interface SlideSpec {
  layout: Layout;
  title: string;
  subtitle?: string;
  body?: string;
  bullets?: string[];
  items?: Item[];
  stats?: Stat[];
  /** image src: data URI / URL, or `asset:<id>` resolved server-side before render (may also be a video clip) */
  image?: string;
  imageAlt?: string;
  /** every uploaded picture placed on this slide (`image` is the first); fills remocn scenes that show several */
  images?: string[];
  animations: SlideAnimations;
  /** Flow-style shot (Video output): the generated clip fills the whole frame and the words become a short caption over it */
  fullFrame?: boolean;
  /** visual treatment; when omitted the player rotates styles by slide index */
  style?: SlideStyle;
  /** "visual" layout: the subject drawn and animated, with its parts explained (runtime/visuals.ts) */
  visual?: Visual;
  /** an Onda card drawn on this slide (runtime/cards.ts), filled with the slide's words */
  card?: string;
  /** what the voiceover says over this slide (written by the AI, editable) */
  narration?: string;
  /** the user typed the narration: a redesign keeps it */
  narrationEdited?: boolean;
  /** the spoken narration (made by the local voice model from `narration`) */
  voice?: SlideVoice;
  /** a video (stock, the user's own or generated) or a generated picture, full-screen behind the slide's text */
  backdrop?: Backdrop;
  /** what library components put on this slide replaced (Remove brings it back): the effect, and the slide's layout */
  replaced?: Partial<Record<Slot, { id?: string; layout: Layout }>>;
  /** seconds */
  duration: number;
  note?: string;
}

/** A video behind a slide's text: a free stock clip (Pixabay or Pexels), or one the user uploaded. */
export interface Backdrop {
  /** the clip: `asset:<id>` in the project; a URL in the studio preview, a data URI in exported pages */
  src: string;
  /** generated: made for this slide by the image / video agent (Image / Video output) */
  source: "pixabay" | "pexels" | "upload" | "generated";
  /** a picture or a video clip (missing: a video) */
  kind?: "image" | "video";
  /** stock: the clip's id in its library (a clip isn't used twice in a video; Shuffle moves on from it). 0 for an upload */
  id: number;
  /** stock: the words it was found with · upload: the file's name · generated: what it shows (the slide's title) */
  query: string;
  /** stock: who filmed it, and the clip's page (credit) */
  by?: string;
  byUrl?: string;
  url?: string;
  /** seconds (0 when unknown) */
  duration: number;
}

/** A slide's recorded voiceover. */
export interface SlideVoice {
  /** MP3: `asset:<id>` in the project, a data URI in pages */
  src: string;
  /** seconds */
  duration: number;
  /** the narration it was made from (the slide's `narration` differs when the audio is out of date) */
  text: string;
  /** the voice that read it: an ElevenLabs voice name or a free voice id (lib/voice/voices.ts) */
  voice: string;
  speed: number;
  /** one caption per sentence, in seconds from the start of the audio */
  captions: { text: string; start: number; end: number }[];
  /** the free voice read it because ElevenLabs couldn't: the ElevenLabs voice it stands in for, and why */
  fallback?: { for: string; reason: string };
}

export interface VideoSpec {
  title: string;
  theme: string;
  slides: SlideSpec[];
  /** player options */
  autoplay?: boolean;
  loop?: boolean;
  /** "video" (default): timed player with transitions · "web": scrolling animated web page, one section per slide */
  format?: "video" | "web";
  /** show a single slide looping (review mode) */
  focus?: number;
  /** show voiceover captions (when slides have a voiceover) */
  captions?: boolean;
  /** demo mode label shown in corner (library previews) */
  badge?: string;
  /** thumbnail preview (the Videos panel): no control bar, play button or sound prompt — the parent window plays and
   * pauses it (never set in exports) */
  bare?: boolean;
  /** false: no control bar or big play button — the studio's timeline plays and pauses it (never set in exports) */
  controls?: boolean;
  /** studio preview only: clicking a text tells the parent window which text to edit (never set in exports) */
  editable?: boolean;
  /** studio preview only: project slide index of each entry in `slides` */
  refs?: number[];
  /**
   * MP4 export only: recording mode. No controls, a fixed 1920×1080 stage, nothing plays by itself, and time moves
   * only when the recorder asks for the next picture (`window.PromptMotion.record`, see runtime/record.ts).
   */
  record?: boolean;
}
