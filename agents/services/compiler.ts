import type { MediaKind } from "@agents/generators/common";

/**
 * Prompt compiler (plan → compile): turns the structured specs the LLM wrote into the final prompt for ONE specific
 * image / video model. Deterministic and pure (no model, no I/O), so it is unit-tested directly.
 *
 *  - The style bible and every cast member's identity block are inserted VERBATIM: the LLM never rewrites them, so a
 *    character looks the same in every shot and the video keeps one look.
 *  - Model quirks live in the per-family templates, not in the prompts: switching models changes a template.
 *  - Every prompt rules out text (the models garble it). None of the current Kie.ai routes take a negative prompt, so
 *    the avoid list is written into the prompt; `negativePrompt` is returned for routes that will take one.
 */

export interface StyleBible {
  look: string;
  palette: string[];
  lighting: string;
  lens: string;
  grade: string;
  era: string;
  avoid: string[];
  /** the story world: the one place and recurring elements every scene shares (the shot writer uses it; "" = none) */
  world?: string;
}

/** Compiler version: stored on every take, bumped when a template changes. */
export const COMPILER_VERSION = "compiler@2";

/** A structured camera (ShotSpec v2, AgentDesign/04): worded per model family by the compiler. */
export interface Camera {
  move: "static" | "dolly-in" | "dolly-out" | "pan-left" | "pan-right" | "tilt-up" | "tilt-down" | "orbit" | "crane-up" | "crane-down" | "zoom-in" | "zoom-out" | "handheld" | "tracking";
  framing?: "extreme-wide" | "wide" | "medium" | "close-up" | "extreme-close-up" | "over-shoulder" | "pov";
  angle?: "eye-level" | "low" | "high" | "top-down" | "dutch";
  speed?: "slow" | "normal" | "fast";
}
export const CAMERA_MOVES = ["static", "dolly-in", "dolly-out", "pan-left", "pan-right", "tilt-up", "tilt-down", "orbit", "crane-up", "crane-down", "zoom-in", "zoom-out", "handheld", "tracking"] as const;
export const CAMERA_FRAMINGS = ["extreme-wide", "wide", "medium", "close-up", "extreme-close-up", "over-shoulder", "pov"] as const;
export const CAMERA_ANGLES = ["eye-level", "low", "high", "top-down", "dutch"] as const;

export interface ShotSpec {
  subject: string;
  action: string;
  setting: string;
  composition: string;
  /** the camera in words (v1); v2 specs also carry `cameraSpec`, which wins */
  camera: string;
  cameraSpec?: Camera;
  lighting: string;
  mood: string;
  /** handles of the cast members in the shot ("@Maya") */
  cast: string[];
  avoid: string[];
}

export interface CastMember {
  /** "@Maya" */
  handle: string;
  name: string;
  characterId: string;
  version: number;
  /** the frozen look, inserted verbatim */
  identity: string;
}

export interface CharacterSpec {
  name: string;
  identity: string;
  pose: string;
  background: string;
  style: string;
}

export type ModelFamily = "gemini-image" | "kling" | "veo" | "generic";

/** Which template a model id uses (app ids from backend/lib/media-models.ts; admin-added ids fall back to generic). */
export function modelFamily(model: string): ModelFamily {
  const m = model.toLowerCase();
  if (m.startsWith("nano-banana")) return "gemini-image";
  if (m.startsWith("kling")) return "kling";
  if (m.startsWith("veo") || m.startsWith("gemini-omni")) return "veo";
  return "generic";
}

/** Prompt length each family handles well (characters). */
const MAX_CHARS: Record<ModelFamily, number> = { "gemini-image": 1800, kling: 2000, veo: 1800, generic: 900 };
const ALWAYS_AVOID = ["text", "letters", "captions", "logos", "watermarks"];
const MAX_IDENTITY = 600;
const MAX_CAST_IN_SHOT = 3;

const clean = (s: string | undefined | null) => (s ?? "").replace(/\s+/g, " ").trim();
const sentence = (s: string) => {
  const t = clean(s).replace(/[.;,\s]+$/, "");
  return t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}.` : "";
};
const words = (s: string, n: number) => {
  const w = clean(s).split(" ");
  return w.length <= n ? clean(s) : w.slice(0, n).join(" ");
};
const uniq = (list: string[]) => {
  const seen = new Set<string>();
  return list.map(clean).filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
};

const handleKey = (h: string) => clean(h).replace(/^@/, "").toLowerCase();

/** The cast members a shot names (by handle or plain name), in the shot's order, at most 3. */
export function castInShot(spec: Pick<ShotSpec, "cast" | "subject" | "action"> & Partial<Pick<ShotSpec, "setting" | "camera">>, cast: CastMember[]): CastMember[] {
  const byKey = new Map(cast.map((c) => [handleKey(c.handle), c]));
  const named = spec.cast.map((h) => byKey.get(handleKey(h))).filter((c): c is CastMember => !!c);
  // a handle used in the text but missing from `cast`
  for (const c of cast) if (!named.includes(c) && new RegExp(`@${escapeRe(c.name)}(?![\\p{L}\\p{N}_])`, "iu").test(`${spec.subject} ${spec.action} ${spec.setting ?? ""} ${spec.camera ?? ""}`)) named.push(c);
  return named.slice(0, MAX_CAST_IN_SHOT);
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "@Maya walks in" → "Maya walks in" (models don't know handles). */
const unhandle = (text: string, cast: CastMember[]) =>
  cast.reduce((t, c) => t.replace(new RegExp(`@${escapeRe(c.name)}(?![\\p{L}\\p{N}_])`, "giu"), c.name), text).replace(/@(?=[\p{L}])/gu, "");

export interface CompiledPrompt {
  prompt: string;
  negativePrompt: string;
  family: ModelFamily;
}

function styleLine(b: StyleBible, lightingOverride?: string) {
  const parts = uniq([b.look, b.palette.length ? `palette of ${b.palette.slice(0, 5).join(", ")}` : "", clean(lightingOverride) || b.lighting, b.lens, b.grade, b.era]);
  return parts.length ? `Style: ${parts.join("; ")}.` : "";
}

/** Fit the sections into the family's limit: the detail sections shrink first; identity and style are kept whole. */
function fit(sections: { text: string; shrink?: (n: number) => string }[], max: number, suffix: string): string {
  const join = (xs: string[]) => [...xs, suffix].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  let texts = sections.map((s) => s.text);
  for (const n of [30, 18, 10, 6]) {
    if (join(texts).length <= max) break;
    texts = sections.map((s, i) => (s.shrink ? s.shrink(n) : texts[i]));
  }
  const out = join(texts);
  if (out.length <= max) return out;
  // still too long (very long identities): cut the body at a word boundary, never the suffix
  const body = texts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  const cut = body.slice(0, Math.max(0, max - suffix.length - 2)).replace(/\s+\S*$/, "").replace(/[.,;:\s]+$/, "");
  return `${cut}. ${suffix}`;
}

// camera vocabulary per family: Veo follows film language ("dolly in"), Kling reads plain motion words best
const MOVE_WORDS: Record<Camera["move"], { veo: string; kling: string }> = {
  static: { veo: "locked-off static camera", kling: "camera stays still" },
  "dolly-in": { veo: "dolly in", kling: "camera moves forward toward the subject" },
  "dolly-out": { veo: "dolly out", kling: "camera moves backward away from the subject" },
  "pan-left": { veo: "pan left", kling: "camera turns to the left" },
  "pan-right": { veo: "pan right", kling: "camera turns to the right" },
  "tilt-up": { veo: "tilt up", kling: "camera tilts upward" },
  "tilt-down": { veo: "tilt down", kling: "camera tilts downward" },
  orbit: { veo: "orbiting arc shot around the subject", kling: "camera circles around the subject" },
  "crane-up": { veo: "crane up", kling: "camera rises upward" },
  "crane-down": { veo: "crane down", kling: "camera lowers downward" },
  "zoom-in": { veo: "slow zoom in", kling: "camera zooms in" },
  "zoom-out": { veo: "slow zoom out", kling: "camera zooms out" },
  handheld: { veo: "handheld camera with subtle natural shake", kling: "handheld camera, slight shake" },
  tracking: { veo: "tracking shot following the subject", kling: "camera follows the subject" },
};

/** A structured camera in the family's preferred words ("Slow dolly in, close-up, low angle"). */
export function cameraWords(cam: Camera, family: ModelFamily, kind: MediaKind): string {
  const move = kind === "image" ? "" : MOVE_WORDS[cam.move]?.[family === "kling" ? "kling" : "veo"] ?? "";
  const speed = kind === "video" && cam.speed && cam.speed !== "normal" && cam.move !== "static" ? `${cam.speed} ` : "";
  const framing = cam.framing ? `${cam.framing.replace(/-/g, " ")} shot` : "";
  const angle = cam.angle && cam.angle !== "eye-level" ? `${cam.angle.replace(/-/g, " ")} angle` : "";
  return [move ? `${speed}${move}` : "", framing, angle].filter(Boolean).join(", ");
}

export type CompileMode = "text" | "frames" | "edit";

/**
 * Where a slide's words sit over its generated background (from the slide's layout and style, see runtime/styles.ts),
 * as an instruction for the image / video model: that part of the frame stays calm, so the text stays readable and
 * the picture's subject isn't hidden behind the headline. "" when the slide isn't known.
 */
export function textSpaceFor(layout: string | undefined, style?: string): string {
  if (!layout) return "";
  // the editorial style left-aligns every layout except split-image; the split style tints the left 44% of the frame
  if (style === "split" || (style === "editorial" && layout !== "split-image") || layout === "split-image")
    return "keep the left half of the frame calm and simple (text goes there); place the main subject in the right third";
  switch (layout) {
    case "hero":
    case "closing":
    case "big-number":
    case "quote":
      return "keep the centre of the frame calm and uncluttered (large text goes there); place the main subject towards the edges or soft and out of focus";
    case "showcase":
      return "keep the top quarter of the frame calm (a title goes there); a soft, low-detail scene";
    default:
      // title-bullets, stats, chart, cards, timeline: text and cards cover most of the frame
      return "a calm, low-detail background: soft focus, gentle light, no busy detail; the main subject small or out of focus";
  }
}

export function compileShot(input: {
  spec: ShotSpec;
  bible: StyleBible;
  cast: CastMember[];
  kind: MediaKind;
  model: string;
  mode?: CompileMode;
  /** the slide's text area (textSpaceFor): a background behind a slide's words */
  textSpace?: string;
}): CompiledPrompt {
  const { spec, bible, kind } = input;
  const family = modelFamily(input.model);
  if (input.mode === "frames" && kind === "video") return compileFrames(input.spec, input.cast, family);
  if (input.mode === "edit" && kind === "image") return compileEdit(input.spec, family);
  const inShot = castInShot(spec, input.cast);
  const subject = unhandle(clean(spec.subject), inShot);
  const action = unhandle(clean(spec.action), inShot);
  const setting = unhandle(clean(spec.setting), inShot);
  const camera = unhandle(clean(spec.cameraSpec ? cameraWords(spec.cameraSpec, family, kind) : spec.camera), inShot);
  const composition = clean(spec.composition) || (kind === "video" ? "Cinematic shot" : "Photograph");
  const avoid = uniq([...spec.avoid, ...bible.avoid]).slice(0, 6);
  const negative = uniq([...ALWAYS_AVOID, ...avoid]);

  const main = (n: number) => sentence(`${composition} of ${words(subject, n)}${action ? `, ${words(action, n)}` : ""}${setting ? `, ${words(setting, n)}` : ""}`);
  const people = inShot.map((c) => `${c.name}: ${clean(c.identity).slice(0, MAX_IDENTITY)}`);
  const sections: { text: string; shrink?: (n: number) => string }[] = [
    { text: main(60), shrink: main },
    { text: people.length ? `${people.length > 1 ? "Characters" : "Character"} (keep exactly this look): ${people.join(" | ")}.` : "" },
    { text: input.textSpace ? `Composition: ${sentence(input.textSpace)}` : "" },
    // video models follow camera language best on its own line; stills get the framing only
    // a clip needs movement: a "static" camera from the model becomes a gentle push in
    { text: kind === "video" ? `Camera: ${sentence(camera && !/^static\b/i.test(camera) ? camera : "slow, smooth push in")}` : "" },
    { text: styleLine(bible, spec.lighting) },
    { text: clean(spec.mood) ? `Mood: ${clean(spec.mood)}.` : "" },
    { text: avoid.length ? `Avoid: ${avoid.join(", ")}.` : "", shrink: (n) => (avoid.length ? `Avoid: ${avoid.slice(0, n > 10 ? 6 : 3).join(", ")}.` : "") },
  ];
  // Gemini image models follow natural prose: say "photorealistic still" explicitly; Kling/Veo do better with "cinematic"
  const lead = family === "gemini-image" ? "A single high-quality still image." : family === "veo" || family === "kling" ? (kind === "video" ? "A cinematic video shot." : "A cinematic still.") : "";
  const prompt = fit([{ text: lead }, ...sections], MAX_CHARS[family], "No text or letters.");
  return { prompt, negativePrompt: negative.join(", "), family };
}

/**
 * Frames mode (video from a first frame): the picture already fixes the subject, look and composition, so the prompt
 * describes only what MOVES — the action and the camera — and tells the model to keep the frame as it is. Re-describing
 * the subject makes models drift away from the frame.
 */
function compileFrames(spec: ShotSpec, cast: CastMember[], family: ModelFamily): CompiledPrompt {
  const inShot = castInShot(spec, cast);
  const action = unhandle(clean(spec.action), inShot) || "subtle natural motion";
  const camRaw = spec.cameraSpec ? cameraWords(spec.cameraSpec, family, "video") : clean(spec.camera);
  const camera = camRaw && !/^(static|locked-off static camera|camera stays still)\b/i.test(camRaw) ? camRaw : "slow, smooth push in";
  const sections = [
    { text: "Animate the given first frame." },
    { text: "Keep its subject, composition, colours and lighting exactly as they are; add only the motion described." },
    { text: sentence(`Action: ${action}`), shrink: (n: number) => sentence(`Action: ${words(action, n)}`) },
    { text: `Camera: ${sentence(camera)}` },
    { text: clean(spec.mood) ? `Mood: ${clean(spec.mood)}.` : "" },
  ];
  return { prompt: fit(sections, MAX_CHARS[family], "No text or letters."), negativePrompt: uniq([...ALWAYS_AVOID, "morphing", "sudden cuts"]).join(", "), family };
}

/** Image edit: the instruction (in `action`) applied to the given picture; everything else stays. */
function compileEdit(spec: ShotSpec, family: ModelFamily): CompiledPrompt {
  const instruction = clean(spec.action) || clean(spec.subject);
  const sections = [
    { text: "Edit the given image." },
    { text: sentence(instruction), shrink: (n: number) => sentence(words(instruction, n)) },
    { text: "Keep everything else exactly the same: subject, framing, colours, lighting and style." },
  ];
  return { prompt: fit(sections, MAX_CHARS[family], "Do not add text or letters."), negativePrompt: ALWAYS_AVOID.join(", "), family };
}

const FRAMING: Record<string, string> = {
  portrait: "head-and-shoulders portrait, centred, looking at the camera",
  "half-body": "half-body shot from the waist up, centred",
  "full-body": "full-body shot, head to toe visible, centred",
  sheet: "character reference sheet: the same character shown front, side and back, full body, evenly spaced",
};

/** The reference-image prompt for a character (character service). */
export function compilePortrait(input: { spec: CharacterSpec; format: keyof typeof FRAMING | string; model: string }): CompiledPrompt {
  const family = modelFamily(input.model);
  const s = input.spec;
  const framing = FRAMING[input.format] ?? FRAMING.portrait;
  const sections = [
    { text: family === "gemini-image" ? "A single high-quality character reference image." : "A character reference image." },
    { text: sentence(`${framing}`) },
    { text: `Character (exact look): ${clean(s.identity).slice(0, MAX_IDENTITY)}.` },
    { text: clean(s.pose) && input.format !== "sheet" ? `Pose and expression: ${sentence(s.pose)}` : "", shrink: (n: number) => (clean(s.pose) && input.format !== "sheet" ? `Pose: ${words(s.pose, n)}.` : "") },
    { text: `Background: ${sentence(s.background || "plain neutral studio backdrop")}` },
    { text: clean(s.style) ? `Rendering style: ${sentence(s.style)}` : "" },
    { text: "Even, soft lighting; sharp focus on the character." },
  ];
  const prompt = fit(sections, MAX_CHARS[family], "No text, letters, logos or watermarks.");
  return { prompt, negativePrompt: uniq([...ALWAYS_AVOID, "extra people", "duplicate limbs", "cropped head"]).join(", "), family };
}
