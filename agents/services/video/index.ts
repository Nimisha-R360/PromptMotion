/**
 * Video service (agent-service.png): owns the video's prompts, approvals and saving. The director (chat) and the REST
 * routes call it through agents/actions.ts; it calls the stateless subagents, which reach models only through the
 * gateway.
 *
 *   director → planner (outline + style bible) → cast → shot writer → compiler → scene agents → critic
 *            → [the user approves each scene] → endplay (gate → assemble → continuity → safety → render → save)
 */
export { generateSceneMedia, shotApproved, type SceneBackdrop, type SceneReporter } from "./scene-media";
export { runEndplay, listOutputs, outputFile, EndplayBlockedError, type EndplayFormat, type EndplayResult, type VideoOutput, type ContinuityIssue } from "./endplay";
export { ensureStyleBible, storedStyleBible, ruleBible } from "./style-bible";
export { resolveCast, pinnedCast } from "./cast";
export { sceneSpec, ruleSpec } from "./shot-spec";
export { findMentions } from "./mentions";
