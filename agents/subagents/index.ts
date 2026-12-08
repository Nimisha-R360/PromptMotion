/**
 * Reusable subagents: each does one job behind a typed input and result, and knows nothing about the workflow that
 * calls it (the video studio today, other agents such as a character agent later).
 *
 *   image      finished prompt → still image (checked by the critic, retried)
 *   video      finished prompt → video clip  (checked by the critic, retried)
 *   animation  scene context    → animated motion-graphic scene spec (the slide designer)
 *   critic     a take          → verdict, with pluggable checks
 */
export { runImageAgent, type ImageJob, type ImageHooks, type ImageResult } from "./image";
export { runVideoAgent, type VideoJob, type VideoHooks, type VideoResult } from "./video";
export { runAnimationAgent, sceneContext, type AnimationContext, type AnimationJob, type AnimationResult } from "./animation";
export { review, registerCheck, DEFAULT_CHECKS, type CriticCheck, type CriticInput, type Verdict } from "./critic";
export { TakeRejectedError } from "./shared/take";
