import "server-only";
import { DEFAULT_MEDIA_MODELS } from "@backend/lib/media-models";
import { GenerationError, type MediaKind, type MediaRequest, type MediaResult, type ProgressFn } from "@agents/generators/common";
import { kieGenerate, kieKey } from "@agents/generators/kie";

export { GenerationError, type MediaKind, type MediaRequest, type MediaResult, type MediaProgress, type AspectRatio } from "@agents/generators/common";

/**
 * Generation services (architecture diagram ⑦): the provider behind the model gateway (agents/gateway/media.ts) — the
 * image and video agents reach it only through the gateway. The services decide and write; this only turns a compiled
 * shot prompt into media.
 *
 *   image + video: Kie.ai (agents/generators/kie.ts), with the model the project picked (or the default)
 */

const NO_KEY = (kind: MediaKind) => `${kind === "image" ? "Image" : "Video"} generation needs a Kie.ai API key: set KIE_API_KEY or add it in the admin console.`;

/** Which service each media type uses and whether it can run right now (for the UI and the Director's state). */
export async function mediaStatus(): Promise<Record<MediaKind, { provider: string; ready: boolean; hint?: string }>> {
  const ready = !!(await kieKey());
  const status = (kind: MediaKind) => (ready ? { provider: "kie", ready: true } : { provider: "kie", ready: false, hint: NO_KEY(kind) });
  return { image: status("image"), video: status("video") };
}

/** Generate one image or video clip from a written shot prompt with the configured provider. */
export async function generateMedia(kind: MediaKind, req: MediaRequest, onProgress?: ProgressFn): Promise<MediaResult> {
  if (!req.prompt.trim()) throw new GenerationError("There is no shot description to generate from.");
  return kieGenerate(kind, req.model || DEFAULT_MEDIA_MODELS[kind], req, onProgress);
}
