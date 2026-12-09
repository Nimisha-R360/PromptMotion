import "server-only";
import { z } from "zod";
import { CancelledError } from "@agents/cancel";
import { structured } from "@agents/gateway";
import type { MediaKind } from "@agents/generators/common";
import { dataBlock, neutralise, sanitize } from "@agents/injection";
import { promptTag } from "@agents/prompts";
import { PROMPT_EXPANDER } from "@agents/prompts/library";
import { CAMERA_ANGLES, CAMERA_FRAMINGS, CAMERA_MOVES, type Camera, type CastMember, type ShotSpec, type StyleBible } from "@agents/services/compiler";

/**
 * Prompt Expander (AgentDesign/03): a user's short shot idea → a structured ShotSpec v2 (with a structured camera).
 * The UI shows the raw prompt, this spec and the compiled prompt side by side. "Use my prompt exactly" skips it
 * (exactSpec). Without a model a rule-based spec is used, so generating never waits on the LLM.
 */

export type ShotMode = "text" | "frames" | "edit";

const text = (max: number) => z.string().transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max));
const list = (max: number, n: number) => z.array(text(max)).transform((a) => a.filter(Boolean).slice(0, n));
const CAMERA = z.object({
  move: z.enum(CAMERA_MOVES),
  framing: z.enum(CAMERA_FRAMINGS).optional(),
  angle: z.enum(CAMERA_ANGLES).optional(),
  speed: z.enum(["slow", "normal", "fast"]).optional(),
});
const SPEC = z.object({
  subject: text(200),
  action: text(300),
  setting: text(240),
  composition: text(120),
  camera: CAMERA,
  lighting: text(160),
  mood: text(60),
  cast: list(80, 3),
  avoid: list(80, 3),
});

export interface ExpandedSpec {
  spec: ShotSpec;
  source: "llm" | "rule" | "user";
  promptVersion: string;
}

export interface ExpandInput {
  prompt: string;
  kind: MediaKind;
  mode: ShotMode;
  bible: StyleBible;
  cast: CastMember[];
  /** the shot's previous spec and the user's feedback on its takes (regenerate) */
  previous?: ShotSpec;
  feedback?: string;
}

const camWords = (c: Camera) => [c.speed && c.speed !== "normal" ? c.speed : "", c.move.replace(/-/g, " "), c.framing ? `${c.framing.replace(/-/g, " ")} shot` : ""].filter(Boolean).join(" ");

/** "Use my prompt exactly": the user's words become the subject; the compiler still adds the style and cast. */
export function exactSpec(prompt: string, kind: MediaKind, mode: ShotMode): ShotSpec {
  const words = neutralise(sanitize(prompt)).slice(0, 600);
  const cameraSpec: Camera = kind === "video" ? { move: "dolly-in", speed: "slow" } : { move: "static" };
  return {
    subject: mode === "text" ? words : "",
    action: mode === "text" ? "" : words,
    setting: "",
    composition: "",
    camera: camWords(cameraSpec),
    cameraSpec,
    lighting: "",
    mood: "",
    cast: [],
    avoid: [],
  };
}

/** The spec without a model: the user's words, a sensible camera for the kind and mode. */
export function ruleExpand(input: Pick<ExpandInput, "prompt" | "kind" | "mode" | "cast" | "feedback">): ShotSpec {
  const words = neutralise(sanitize(input.prompt)).slice(0, 300);
  const fb = neutralise(sanitize(input.feedback)).slice(0, 200);
  const cameraSpec: Camera = input.kind === "video" ? { move: "dolly-in", framing: "medium", speed: "slow" } : { move: "static", framing: "medium" };
  const mentioned = input.cast.filter((c) => new RegExp(`@${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu").test(input.prompt));
  const motionOnly = input.mode !== "text";
  return {
    subject: motionOnly ? "" : words,
    action: motionOnly ? [words, fb].filter(Boolean).join(", ") : fb,
    setting: "",
    composition: input.kind === "video" ? "cinematic medium shot" : "medium shot",
    camera: camWords(cameraSpec),
    cameraSpec,
    lighting: "",
    mood: "",
    cast: mentioned.map((c) => c.handle),
    avoid: [],
  };
}

export async function expandPrompt(input: ExpandInput): Promise<ExpandedSpec> {
  const handles = new Map(input.cast.map((c) => [c.handle.toLowerCase().replace(/^@/, ""), c.handle]));
  try {
    const res = await structured({
      prompt: PROMPT_EXPANDER,
      dynamic: [
        `Media: ${input.kind === "video" ? "a VIDEO clip" : "a STILL image"} · mode: ${input.mode}`,
        `STYLE BIBLE (added by the compiler, don't restate it): ${input.bible.look}; palette ${input.bible.palette.join(", ")}.`,
        input.cast.length ? `CAST (use only these handles, never describe their looks): ${input.cast.map((c) => c.handle).join(", ")}` : "CAST: none.",
      ].join("\n"),
      user: [
        dataBlock("THE USER'S SHOT IDEA", input.prompt),
        input.previous ? `Previous spec of this shot (the user wants changes): ${JSON.stringify({ ...input.previous, cameraSpec: undefined })}` : "",
        input.feedback ? dataBlock("USER FEEDBACK ON THE PREVIOUS TAKES", input.feedback) : "",
        "Return the shot spec as JSON.",
      ]
        .filter(Boolean)
        .join("\n"),
      schema: SPEC,
      maxTokens: 420,
      temperature: 0.6,
      purpose: "design",
      agent: "shot-writer",
    });
    const v = res.value;
    if (v.subject || v.action) {
      const cast = [...new Set(v.cast.map((h) => handles.get(h.toLowerCase().replace(/^@/, ""))).filter((h): h is string => !!h))];
      return { spec: { ...v, camera: camWords(v.camera), cameraSpec: v.camera, cast }, source: "llm", promptVersion: res.promptVersion };
    }
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    console.warn("[expander] model failed, using the rule-based spec:", (e as Error).message);
  }
  return { spec: ruleExpand(input), source: "rule", promptVersion: `${promptTag(PROMPT_EXPANDER)}+rule` };
}
