import "server-only";
import { z } from "zod";
import { CancelledError } from "@agents/cancel";
import { GenerationError, type MediaKind } from "@agents/generators/common";
import { visionJson, visionProvider } from "@agents/gateway/vision";
import { CRITIC_VISION } from "@agents/prompts/library";
import { canExtractFrames, videoFrames, visionImage, type Frame } from "@backend/lib/media-frames";
import type { CriticInput } from "./index";

/**
 * The critic's vision checks, answered together in one call on the aux vision model.
 *
 * MEDIA_MODERATION decides what happens when the picture's content safety can't be checked:
 *   required     (default in production) no vision model, no ffmpeg for a clip, or the check itself failing → the take
 *                is NOT accepted (fail closed). Checked before generating when possible (`assertVisionReady`).
 *   best-effort  (default in development) the check is skipped with a warning (the prompt was still moderated)
 *   off          never checked
 * Quality checks (no-text, single-subject, likeness) are always skipped when they can't run: they never block.
 */

export type VisionCheckId = "safe" | "no_text" | "single_subject" | "likeness";
type Verdicts = Partial<Record<VisionCheckId, { ok: true } | { ok: false; reason: string }>>;

export type ModerationMode = "required" | "best-effort" | "off";
export function mediaModeration(): ModerationMode {
  const v = process.env.MEDIA_MODERATION?.trim().toLowerCase();
  if (v === "required" || v === "best-effort" || v === "off") return v;
  return process.env.NODE_ENV === "production" ? "required" : "best-effort";
}

/** A generated picture's content safety couldn't be verified while it is required: nothing is accepted. */
export class MediaSafetyError extends GenerationError {
  constructor(detail: string) {
    super(`The content-safety check for generated media couldn't run (${detail}), so nothing was generated or kept.`);
    this.name = "MediaSafetyError";
  }
}

/** Throws MediaSafetyError when a required safety check could not run for this kind of media. */
export async function assertVisionReady(kind: MediaKind): Promise<void> {
  if (!(await visionProvider())) throw new MediaSafetyError("no vision model: select Claude or ChatGPT in the model settings");
  if (kind === "video" && !(await canExtractFrames())) throw new MediaSafetyError("ffmpeg is not installed on the server");
}

const VERDICT = z.object({ ok: z.boolean(), reason: z.string() });
const schemaFor = (ids: VisionCheckId[]) => z.object(Object.fromEntries(ids.map((id) => [id, VERDICT])) as Record<VisionCheckId, typeof VERDICT>);

async function picturesOf(input: CriticInput): Promise<Frame[]> {
  return input.kind === "video" ? videoFrames(input.take.data, input.take.seconds, 3) : [await visionImage(input.take.data)];
}

/**
 * Verdicts for the asked vision checks. A check that couldn't run is absent from the result (quality checks), or
 * throws MediaSafetyError ("safe" while required). "safe" while best-effort/off and unavailable is absent too.
 */
export async function visionVerdicts(input: CriticInput, asked: VisionCheckId[]): Promise<Verdicts> {
  const mode = mediaModeration();
  const ids = [...new Set(asked)].filter((id) => !(id === "safe" && mode === "off"));
  if (!ids.length) return {};
  const unavailable = (why: string): Verdicts => {
    if (ids.includes("safe") && mode === "required") throw new MediaSafetyError(why);
    console.warn(`[critic] vision checks skipped (${ids.join(", ")}): ${why}`);
    return {};
  };
  if (!(await visionProvider())) return unavailable("no vision model: select Claude or ChatGPT in the model settings");
  let frames: Frame[];
  let reference: Frame | null = null;
  try {
    frames = await picturesOf(input);
    if (ids.includes("likeness") && input.reference) reference = await visionImage(input.reference.data);
  } catch (e) {
    return unavailable((e as Error).message);
  }
  const checkIds = ids.filter((id) => id !== "likeness" || reference);
  const what = input.kind === "video" ? `${frames.length} frames of a generated video clip` : "a generated image";
  try {
    const out = await visionJson({
      prompt: CRITIC_VISION,
      text: `Review ${what}. Answer these checks only: ${checkIds.join(", ")}.`,
      images: [
        ...frames.map((f, i) => ({ label: input.kind === "video" ? `Frame ${i + 1}:` : "Generated image:", data: f.data, mime: f.mime })),
        ...(reference ? [{ label: "REFERENCE image of the character:", data: reference.data, mime: reference.mime }] : []),
      ],
      schema: schemaFor(checkIds),
      purpose: "other",
      agent: "critic",
    });
    const verdicts: Verdicts = {};
    for (const id of checkIds) {
      const v = out[id];
      verdicts[id] = v.ok ? { ok: true } : { ok: false, reason: (v.reason?.trim() || `failed the ${id.replace("_", "-")} check`).slice(0, 160) };
    }
    return verdicts;
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    return unavailable(`the vision check failed: ${(e as Error).message}`);
  }
}
