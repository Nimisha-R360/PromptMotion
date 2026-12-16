import { clipSeconds, type FilmAspect, type ImageModelId, VIDEO_MODELS, type VideoModelId } from "./types";

/** The kie.ai request (model + input) for each kind of item, as each model's docs on docs.kie.ai describe it. */

export function imageRequest(model: ImageModelId, prompt: string, refs: string[], aspect: FilmAspect): { model: string; input: Record<string, unknown> } {
  if (model === "nano-banana-2-lite") return { model, input: { prompt, image_urls: refs, aspect_ratio: aspect } };
  return { model, input: { prompt, image_input: refs, aspect_ratio: aspect, resolution: "1K", output_format: "jpg" } };
}

export function videoRequest(model: VideoModelId, prompt: string, frameUrl: string, seconds: number, picture: FilmAspect): { model: string; input: Record<string, unknown> } {
  const duration = clipSeconds(model, seconds);
  // the video models make 16:9 or 9:16 only
  const aspect = picture === "9:16" || picture === "4:5" ? "9:16" : "16:9";
  switch (model) {
    case "veo3_lite":
    case "veo3_fast":
    case "veo3":
      return { model: "veo-3-1", input: { prompt, model, image_urls: [frameUrl], generation_type: "FIRST_AND_LAST_FRAMES_2_VIDEO", aspect_ratio: aspect, resolution: "720p", duration } };
    case "gemini-omni-1-2":
      return { model: "google/gemini-omni-flash-1-2", input: { prompt, duration, aspect_ratio: aspect, resolution: "720p", first_frame_url: frameUrl } };
    case "kling-4-flash":
      return { model: "kling-4.0/flash-keyframe-to-video", input: { prompt, duration, resolution: "720p", aspect_ratio: aspect, first_frame_url: frameUrl } };
    case "kling-4":
      return { model: "kling-4.0/keyframe-to-video", input: { prompt, duration, resolution: "720p", aspect_ratio: aspect, first_frame_url: frameUrl } };
  }
}

export const voiceRequest = (text: string, voice: string) => ({ model: "elevenlabs/text-to-speech-v4", input: { text, voice, stability: 0.5, similarity_boost: 0.75 } });

/**
 * Why a kie.ai task failed, in words. "Internal Error, Please try again later" is the model failing on kie.ai's or
 * Google's side (Veo 3.1 does this for a while at a time, uncharged): trying again at once fails the same way.
 */
export function failedOnKie(row: { kind: string; model: string | null }, error: string | null, credits: number): string {
  if (!/internal error|try again later/i.test(error ?? "")) return `The model couldn't make it: ${error}`;
  const name = row.kind === "clip" && row.model && row.model in VIDEO_MODELS ? VIDEO_MODELS[row.model as keyof typeof VIDEO_MODELS].label : "The model";
  return (
    `${name} failed on kie.ai's side ("Internal Error")${credits > 0 ? "" : ", nothing was charged"}. It's usually down for a while when this happens: ` +
    (row.kind === "clip" ? "try again in 15–30 minutes, or pick another video model above and press Redo." : "try again in 15–30 minutes.")
  );
}
