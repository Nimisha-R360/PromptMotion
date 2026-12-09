/**
 * Reusable subagents: each does one job behind a typed input and result, and knows nothing about the workflow that
 * calls it (the video studio today, other agents such as a character agent later).
 *
 *   image      finished prompt → still image (checked by the critic, retried)
 *   video      finished prompt → video clip  (checked by the critic, retried)
 *   animation  scene context    → animated motion-graphic scene spec (the slide designer)
 *   critic     a take          → verdict, with pluggable checks and profiles (technical · scene · portrait · ingredient · edit)
 *
 * Every model call they make goes through the model gateway (agents/gateway).
 */
export { runImageAgent, type ImageJob, type ImageHooks, type ImageResult } from "./image";
export { runVideoAgent, type VideoJob, type VideoHooks, type VideoResult } from "./video";
export { runAnimationAgent, sceneContext, type AnimationContext, type AnimationJob, type AnimationResult } from "./animation";
export { review, reviewTake, registerCheck, checksFor, CHECK_PROFILES, DEFAULT_CHECKS, MediaSafetyError, mediaModeration, type CheckProfile, type CriticCheck, type CriticInput, type Review, type Verdict } from "./critic";
export { TakeRejectedError } from "./shared/take";
