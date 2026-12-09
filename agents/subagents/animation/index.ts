import { generateSlide, type DesignContext, type Progress, type SlideResult } from "@agents/designer";
import type { DesignerMemory } from "@agents/memory/context";
import type { Mood, SlideBrief } from "@backend/lib/types";

/**
 * Animation agent (reusable subagent): designs one animated motion-graphic scene — layout, words and animation
 * components (remocn, Lottie, Onda, GSAP, anime.js, Motion) — with the slide designer (agents/designer). It returns
 * the scene's spec and doesn't save anything; the calling workflow stores it.
 *
 * It needs the scene's context, not a whole project: the video's title, mood, theme, start options, request and the
 * list of scenes (for the outline, the neighbouring scene and the scene's own brief). A video project is such a
 * context as it is; other workflows can build a one-scene context with sceneContext().
 */

export type AnimationContext = DesignContext;

export interface AnimationJob {
  context: AnimationContext;
  /** which scene of the context to design */
  index: number;
  /** the user's feedback on the previous design (a redesign) */
  feedback?: string;
  /** what the user's memory says to prefer / avoid */
  memory?: DesignerMemory;
  onProgress?: Progress;
  /** a generated / stock image or video plays full-frame behind the scene: the background slot is covered by it */
  backdrop?: "image" | "video";
}

export type AnimationResult = SlideResult;

export function runAnimationAgent(job: AnimationJob): Promise<AnimationResult> {
  return generateSlide(job.context, job.index, job.feedback, job.onProgress, job.memory, { backdrop: job.backdrop });
}

/** A context with a single scene, for workflows that aren't a video project. */
export function sceneContext(scene: { brief: SlideBrief; title?: string; mood?: Mood; theme?: string; prompt?: string }): AnimationContext {
  return {
    title: scene.title ?? scene.brief.title,
    mood: scene.mood ?? "elegant",
    theme: scene.theme ?? "midnight",
    options: {},
    prompt: scene.prompt ?? "",
    sourceName: null,
    media: [],
    slides: [{ brief: scene.brief, spec: null, revision: 0 }],
  };
}
