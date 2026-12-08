import { clipSeconds, type FilmAspect, type ImageModelId, type VideoModelId } from "./types";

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
