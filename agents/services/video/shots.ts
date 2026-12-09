import "server-only";
import { createHash } from "node:crypto";
import { ActionError } from "@agents/actions-error";
import { CancelledError, throwIfCancelled } from "@agents/cancel";
import { GenerationError, type MediaKind, type MediaRequest, type MediaResult } from "@agents/generate";
import { recordShotSignal, type ShotOwner } from "@agents/memory/shot-signals";
import { blockedReason } from "@agents/moderation";
import { COMPILER_VERSION, compileShot, type ShotSpec } from "@agents/services/compiler";
import { checksFor, runImageAgent, runVideoAgent, TakeRejectedError } from "@agents/subagents";
import type { TakeHooks } from "@agents/subagents/shared/take";
import { withUsage } from "@agents/usage";
import { projectOwnerId } from "@backend/lib/access";
import { assetFile, saveAsset } from "@backend/lib/assets";
import { addMessage, getProject } from "@backend/lib/data/projects";
import {
  addRejectedCredits,
  approveTake,
  chooseTake,
  getShot,
  insertShot,
  insertTake,
  listShots,
  shotRow,
  takeById,
  updateShot,
  type NewShot,
  type ProjectModels,
} from "@backend/lib/data/shots";
import { publish } from "@backend/lib/events";
import { enqueueJob, getQueueJob, isTerminal, LeaseLostError, registerJobHandler, RetryableJobError, type JobContext } from "@backend/lib/job-queue";
import { uploadFile } from "@backend/lib/kie/client";
import { estimateMediaCredits, mediaCapabilities, mediaModelName } from "@backend/lib/media-models";
import type { Shot, ShotAspect, ShotMediaKind, ShotMode, ShotQuality, ShotSpecView } from "@backend/lib/shot-types";
import type { Project } from "@backend/lib/types";
import { resolveCast } from "./cast";
import { expandPrompt, exactSpec, type ExpandedSpec } from "./expander";
import { mediaModelFor } from "./scene-media";
import { ensureStyleBible } from "./style-bible";

/**
 * Video service · shots and takes (AgentDesign/03, 07; Phase 1). The same functions serve the Shots panel's buttons
 * and the agent's tools (generate_shot, regenerate_shot, generate_image, edit_image, choose_take):
 *
 *   raw prompt → Prompt Expander (ShotSpec v2; skipped with "use my prompt exactly") → compiler (per model family;
 *   frames and edit templates) → a generation JOB (lib/job-queue.ts) making N variations in parallel, each a
 *   checkpointed step: image / video worker (gateway: moderation, quota, cache; critic with the shot's profile;
 *   retries with a new seed) → stored asset → a take row (once per idempotency key).
 *
 * A worker killed mid-job resumes the job: finished takes are not generated (or paid for) again. The cost is shown
 * before (estimate per take × variations, on the button or the confirm card) and after (each take's recorded cost).
 * Choosing a take is free; approving one is the user's button.
 */

export const SHOT_JOB = "shot.generate";
export const MAX_VARIATIONS = 4;

export async function projectModels(project: Pick<Project, "mediaModels">): Promise<ProjectModels> {
  return { image: await mediaModelFor(project, "image"), video: await mediaModelFor(project, "video") };
}

async function need(projectId: string): Promise<Project> {
  const p = await getProject(projectId);
  if (!p) throw new ActionError("Project not found");
  return p;
}

export async function shotsOf(projectId: string): Promise<Shot[]> {
  return listShots(projectId, await projectModels(await need(projectId)));
}

export async function shotOf(projectId: string, shotId: string): Promise<Shot> {
  const shot = await getShot(projectId, shotId, await projectModels(await need(projectId)));
  if (!shot) throw new ActionError("That shot doesn't exist.");
  return shot;
}

/** "asset:ID" that belongs to this project (a frame / picture to edit): its file, or an error the user can act on. */
async function projectPicture(projectId: string, ref: string | null | undefined, what: string) {
  const id = (ref ?? "").replace(/^asset:/, "");
  const f = id ? await assetFile(projectId, id) : undefined;
  if (!f) throw new ActionError(`The ${what} isn't one of this project's pictures.`);
  if (!f.mime.startsWith("image/")) throw new ActionError(`The ${what} must be a picture (PNG, JPG or WebP).`);
  return f;
}

/** A take of this project as a picture ref (frames from a generated image). */
export async function takeRef(projectId: string, takeId: string): Promise<string> {
  const t = await takeById(projectId, takeId);
  if (!t) throw new ActionError("That take doesn't exist.");
  return t.asset_ref;
}

export interface ShotInput {
  kind: ShotMediaKind;
  mode: ShotMode;
  prompt: string;
  exact?: boolean;
  firstFrame?: string | null;
  lastFrame?: string | null;
  seconds?: number | null;
  aspect?: ShotAspect;
  model?: string | null;
  quality?: ShotQuality;
}

/** The guard's model-capability check (AgentDesign/04 · Guard 7): mode, frames, quality the model can do. */
async function validate(projectId: string, s: ShotInput, model: string) {
  const caps = mediaCapabilities(s.kind, model);
  const name = mediaModelName(s.kind, model);
  if (s.mode === "frames") {
    if (s.kind !== "video") throw new ActionError("Frames mode makes a video from a picture: use it for video shots.");
    if (!caps.frames) throw new ActionError(`${name} can't start a video from a frame: pick Veo 3.1, Kling 4.0, Kling 4.0 Flash or Gemini Omni 1.2 Flash.`);
    await projectPicture(projectId, s.firstFrame, "first frame");
    if (s.lastFrame) {
      if (!caps.lastFrame) throw new ActionError(`${name} can't take a last frame (Veo 3.1 can).`);
      await projectPicture(projectId, s.lastFrame, "last frame");
    }
  } else if (s.mode === "edit") {
    if (s.kind !== "image") throw new ActionError("Only pictures can be edited.");
    if (!caps.edit) throw new ActionError(`${name} can't edit pictures: pick a Nano Banana model.`);
    await projectPicture(projectId, s.firstFrame, "picture to edit");
  }
  if (s.quality === "quality" && !caps.qualityTier) s.quality = "fast";
}

/** Expand (unless exact) and compile the shot's prompt; stores raw / expanded / compiled. */
export async function prepareShot(projectId: string, shotId: string, opts: { feedback?: string; spec?: ShotSpecView } = {}): Promise<Shot> {
  const project = await need(projectId);
  const row = await shotRow(shotId);
  if (!row || row.project_id !== projectId) throw new ActionError("That shot doesn't exist.");
  const models = await projectModels(project);
  const model = row.model ?? models[row.media_kind];
  const userId = (await projectOwnerId(projectId)) ?? null;
  const [style, cast] = await Promise.all([ensureStyleBible(project), resolveCast(projectId, userId, [row.raw_prompt, opts.feedback])]);
  throwIfCancelled();
  let written: ExpandedSpec;
  if (opts.spec) written = { spec: opts.spec as ShotSpec, source: "user", promptVersion: "user" };
  else if (row.exact) {
    // "use my prompt exactly": feedback is added to the user's own words
    const prompt = [row.raw_prompt, opts.feedback].filter(Boolean).join(". ");
    written = { spec: exactSpec(prompt, row.media_kind, row.mode as "text" | "frames" | "edit"), source: "user", promptVersion: "exact" };
  } else
    written = await expandPrompt({
      prompt: row.raw_prompt,
      kind: row.media_kind,
      mode: row.mode as "text" | "frames" | "edit",
      bible: style.bible,
      cast: cast.members,
      previous: opts.feedback ? (row.spec as ShotSpec | null) ?? undefined : undefined,
      feedback: opts.feedback,
    });
  const compiled = compileShot({ spec: written.spec, bible: style.bible, cast: cast.members, kind: row.media_kind, model, mode: row.mode as "text" | "frames" | "edit" });
  await updateShot(shotId, {
    spec: written.spec as ShotSpecView,
    specSource: written.source,
    specPromptVersion: `${written.promptVersion}|${style.promptVersion}`,
    compiledPrompt: compiled.prompt,
    ...(opts.feedback && row.exact ? { rawPrompt: [row.raw_prompt, opts.feedback].filter(Boolean).join(". ").slice(0, 2000) } : {}),
  });
  return getShot(projectId, shotId, models).then((s) => s!);
}

/** A new shot (draft): checked, expanded and compiled. Nothing is generated or paid for yet. */
export async function createShot(projectId: string, input: ShotInput): Promise<Shot> {
  const project = await need(projectId);
  const prompt = input.prompt.replace(/\s+/g, " ").trim().slice(0, 2000);
  if (!prompt) throw new ActionError(input.mode === "edit" ? "Say what to change in the picture." : "Describe the shot first.");
  const blocked = await blockedReason(prompt, "request");
  if (blocked) throw new ActionError(blocked);
  const models = await projectModels(project);
  const s = { ...input, prompt };
  const model = s.model || models[s.kind];
  await validate(projectId, s, model);
  const row: NewShot = {
    kind: s.kind,
    mode: s.mode,
    rawPrompt: prompt,
    exact: !!s.exact,
    firstFrame: s.mode === "text" ? null : s.firstFrame ?? null,
    lastFrame: s.mode === "frames" ? s.lastFrame ?? null : null,
    seconds: s.kind === "video" ? s.seconds ?? null : null,
    aspect: s.aspect ?? "16:9",
    model: s.model || null,
    quality: s.quality ?? "fast",
  };
  const id = await insertShot(projectId, row);
  return prepareShot(projectId, id);
}

export interface ShotEdit {
  prompt?: string;
  exact?: boolean;
  spec?: ShotSpecView;
  firstFrame?: string | null;
  lastFrame?: string | null;
  seconds?: number | null;
  aspect?: ShotAspect;
  model?: string | null;
  quality?: ShotQuality;
}

/** Edit a shot (inspector): a new prompt is expanded again; an edited spec is compiled as is. */
export async function editShot(projectId: string, shotId: string, e: ShotEdit): Promise<Shot> {
  const shot = await shotOf(projectId, shotId);
  if (shot.status === "queued" || shot.status === "generating") throw new ActionError("This shot is generating: wait for it (or stop it) before editing.");
  if (e.prompt != null) {
    const blocked = await blockedReason(e.prompt, "request");
    if (blocked) throw new ActionError(blocked);
  }
  const next: ShotInput = {
    kind: shot.kind,
    mode: shot.mode,
    prompt: e.prompt ?? shot.rawPrompt,
    exact: e.exact ?? shot.exact,
    firstFrame: e.firstFrame !== undefined ? e.firstFrame : shot.firstFrame,
    lastFrame: e.lastFrame !== undefined ? e.lastFrame : shot.lastFrame,
    seconds: e.seconds !== undefined ? e.seconds : shot.seconds,
    aspect: e.aspect ?? shot.aspect,
    model: e.model !== undefined ? e.model : shot.modelIsDefault ? null : shot.model,
    quality: e.quality ?? shot.quality,
  };
  await validate(projectId, next, next.model || (await projectModels(await need(projectId)))[shot.kind]);
  await updateShot(shotId, {
    rawPrompt: next.prompt.slice(0, 2000),
    exact: next.exact,
    firstFrame: next.firstFrame ?? null,
    lastFrame: next.lastFrame ?? null,
    seconds: next.seconds ?? null,
    aspect: next.aspect,
    model: next.model ?? null,
    quality: next.quality,
    ...(shot.status === "failed" ? { status: "draft" as const, lastError: null } : {}),
  });
  // only the spec edited: compile it as is; anything that changes what is asked for: expand again
  const reExpand = e.prompt != null || e.exact != null;
  return prepareShot(projectId, shotId, e.spec && !reExpand ? { spec: e.spec } : {});
}

/** Credits before generating: per take × variations (null when the model has no known price). */
export function estimateShot(shot: Pick<Shot, "estimatePerTake">, variations: number): number | null {
  return shot.estimatePerTake == null ? null : Math.round(shot.estimatePerTake * clampVariations(variations) * 10) / 10;
}
export const clampVariations = (n: number | undefined) => Math.max(1, Math.min(MAX_VARIATIONS, Math.round(n ?? 1)));

/**
 * Queue the generation of `variations` takes (the user confirmed the cost, or asked for it and it is cheap). Returns
 * the job; the takes arrive through the event stream (take.ready) and the Shots panel.
 */
export async function startShotGeneration(
  projectId: string,
  shotId: string,
  opts: { variations?: number; userId: string | null; requestKey?: string | null },
): Promise<{ jobId: string; estimate: number | null; created: boolean }> {
  const shot = await shotOf(projectId, shotId);
  if (!shot.compiledPrompt) throw new ActionError("This shot has no prompt yet.");
  if (shot.jobId) {
    const job = await getQueueJob(shot.jobId);
    if (job && !isTerminal(job.status)) throw new ActionError(`Shot ${shot.number} is already generating.`);
  }
  const variations = clampVariations(opts.variations);
  const estimate = estimateShot(shot, variations);
  const { job, created } = await enqueueJob({
    kind: SHOT_JOB,
    input: { shotId, variations },
    userId: opts.userId,
    projectId,
    label: `Shot ${shot.number}: ${variations} ${shot.kind === "video" ? "clip" : "picture"}${variations > 1 ? "s" : ""}`,
    // the critic may retry a take up to twice: the cap allows that, and nothing beyond it
    maxCredits: estimate == null ? null : estimate * 3,
    maxAttempts: 3,
    // a double click (same request key) queues one job, not two
    idempotencyKey: opts.requestKey ? `shot:${shotId}:${opts.requestKey}` : null,
  });
  if (created) await updateShot(shotId, { status: "queued", jobId: job.id, lastError: null });
  return { jobId: job.id, estimate, created };
}

/** Regenerate with the user's feedback: the spec is rewritten from it, the old takes are kept, new ones are added. */
export async function regenerateShot(projectId: string, shotId: string, feedback: string, opts: { variations?: number; userId: string | null; requestKey?: string | null }) {
  const shot = await shotOf(projectId, shotId);
  const fb = feedback.replace(/\s+/g, " ").trim().slice(0, 600);
  if (fb) {
    const blocked = await blockedReason(fb, "request");
    if (blocked) throw new ActionError(blocked);
    const chosen = shot.takes.find((t) => t.id === shot.chosenTakeId) ?? shot.takes.at(-1);
    // remembered so similar looks are avoided later (memory: shot signals)
    if (chosen?.prompt) await recordShotSignal({ projectId, userId: opts.userId }, shot.kind, "rejected", chosen.prompt, fb).catch(() => {});
    await prepareShot(projectId, shotId, { feedback: fb });
  }
  return startShotGeneration(projectId, shotId, opts);
}

export async function chooseShotTake(projectId: string, shotId: string, takeId: string): Promise<Shot> {
  if (!(await chooseTake(projectId, shotId, takeId))) throw new ActionError("That take isn't one of this shot's.");
  await publish({ projectId, type: "project.changed", data: { shotId } });
  return shotOf(projectId, shotId);
}

export async function approveShotTake(projectId: string, shotId: string, takeId: string, userId: string | null): Promise<Shot> {
  if (!(await approveTake(projectId, shotId, takeId))) throw new ActionError("That take isn't one of this shot's.");
  const shot = await shotOf(projectId, shotId);
  const take = shot.takes.find((t) => t.id === takeId);
  if (take?.prompt) await recordShotSignal({ projectId, userId }, shot.kind, "approved", take.prompt).catch(() => {});
  await publish({ projectId, type: "project.changed", data: { shotId } });
  return shot;
}

// ───────────── the generation job ─────────────

type TakeRunner = (kind: MediaKind, job: MediaRequest & { checks: string[]; reference?: { data: Buffer; mime: string } }, hooks: TakeHooks) => Promise<MediaResult>;
type FrameUploader = (file: string, mime: string) => Promise<string>;
let runTakeFn: TakeRunner = (kind, job, hooks) => (kind === "video" ? runVideoAgent(job, hooks) : runImageAgent(job, hooks));
let uploadFn: FrameUploader = uploadFile;
/** tests: replace the generator and the frame upload (no paid calls) */
export function _setShotRunners(r: { take?: TakeRunner; upload?: FrameUploader }) {
  if (r.take) runTakeFn = r.take;
  if (r.upload) uploadFn = r.upload;
}

const EXT: Record<string, string> = { "video/webm": "webm", "video/mp4": "mp4", "video/quicktime": "mov", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const seedOf = (jobId: string) => createHash("sha256").update(jobId).digest().readUInt32BE(0) % 1_000_000;
const isLeaseLost = (e: unknown) => e instanceof LeaseLostError;

async function generationJob(input: Record<string, unknown>, ctx: JobContext): Promise<unknown> {
  const shotId = String(input.shotId);
  const variations = clampVariations(Number(input.variations));
  const row = await shotRow(shotId);
  if (!row) throw new Error("The shot was deleted.");
  const projectId = row.project_id;
  const project = await need(projectId);
  const userId = ctx.job.userId ?? (await projectOwnerId(projectId)) ?? null;
  const models = await projectModels(project);
  const model = row.model ?? models[row.media_kind];
  const kind = row.media_kind;
  const number = (await listShots(projectId, models)).findIndex((s) => s.id === shotId) + 1;
  const owner: ShotOwner = { projectId, userId };
  const perTake = estimateMediaCredits(kind, model, row.seconds == null ? undefined : Number(row.seconds), row.quality);

  return withUsage({ projectId, service: "video", agent: kind, ...(userId ? { userId } : {}) }, async () => {
    try {
      await updateShot(shotId, { status: "generating", jobId: ctx.job.id, lastError: null });
      await publish({ projectId, jobId: ctx.job.id, type: "project.changed", data: { shotId } });
      ctx.progress(`Shot ${number}: getting ready…`);

      // frames / the picture to edit go to kie.ai's file host (free; kept 24 h): once per job
      const urls: { first?: string | null; last?: string | null } = row.mode === "text" ? {} : await ctx.checkpoint("frames", async () => {
        const first = row.first_frame ? await projectPicture(projectId, row.first_frame, row.mode === "edit" ? "picture to edit" : "first frame") : null;
        const last = row.last_frame ? await projectPicture(projectId, row.last_frame, "last frame") : null;
        return { first: first ? await uploadFn(first.file, first.mime) : null, last: last ? await uploadFn(last.file, last.mime) : null };
      });

      const cast = await resolveCast(projectId, userId, [row.raw_prompt]);
      const reference = [...cast.references.values()][0];
      const profile = row.mode === "edit" ? "edit" : "scene";
      const checks = checksFor(profile, { likeness: !!reference && row.mode === "text" });
      const base = seedOf(ctx.job.id);
      const prompt = row.compiled_prompt ?? "";
      const promptVersions = { spec: row.spec_prompt_version ?? "", compiler: COMPILER_VERSION };
      let done = 0;

      const one = (i: number) =>
        ctx.checkpoint(
          `take-${i + 1}`,
          async (pay) => {
            const seed = base + i * 7919;
            const req: MediaRequest = {
              prompt,
              model,
              aspect: row.aspect,
              seed,
              quality: row.quality,
              ...(kind === "video" && row.seconds != null ? { seconds: Number(row.seconds) } : {}),
              ...(row.mode === "frames" && urls.first ? { firstFrameUrl: urls.first, ...(urls.last ? { lastFrameUrl: urls.last } : {}) } : {}),
              ...(row.mode === "edit" && urls.first ? { imageUrls: [urls.first] } : {}),
            };
            let take: MediaResult;
            try {
              take = await runTakeFn(kind, { ...req, checks, ...(reference && row.mode === "text" ? { reference } : {}) }, {
                onAttempt: (a) => a.attempt > 1 && ctx.progress(`Shot ${number}, take ${i + 1}: retrying (${a.retryReason ?? "rejected"})`),
                onProgress: (g) => ctx.progress(`Shot ${number}, take ${i + 1}: ${g.percent != null ? `${g.percent}%` : g.stage.replace(/_/g, " ")}`),
              });
            } catch (e) {
              if (e instanceof TakeRejectedError && e.spentCredits > 0) {
                await addRejectedCredits(shotId, e.spentCredits);
              }
              throw e;
            }
            throwIfCancelled();
            const ref = await saveAsset(projectId, take.data, take.mime, `${kind}-shot-${number}-take-${i + 1}.${EXT[take.mime] ?? (kind === "video" ? "mp4" : "png")}`, "generated");
            const credits = take.cached ? 0 : (take.credits ?? perTake ?? 0);
            const t = await insertTake({
              shotId,
              projectId,
              ref,
              mime: take.mime,
              seed: take.seed ?? seed,
              provider: take.provider,
              model: take.model,
              seconds: take.seconds ?? null,
              request: { ...req, prompt },
              compilerVersion: COMPILER_VERSION,
              promptVersions,
              critic: take.review ? { profile, checks: take.review.checks, safe: take.review.safe } : null,
              credits,
              creditsEstimated: !take.cached && take.credits == null,
              jobId: ctx.job.id,
              idempotencyKey: ctx.idempotencyKey(`take-${i + 1}`),
            });
            pay(credits);
            done++;
            ctx.progress(`Shot ${number}: ${done} of ${variations} take${variations > 1 ? "s" : ""} ready`);
            await publish({ projectId, jobId: ctx.job.id, type: "take.ready", data: { shotId, takeId: t.id, credits } });
            return { takeId: t.id, credits };
          },
          perTake ? { estimate: perTake } : undefined,
        );

      const results = await Promise.allSettled(Array.from({ length: variations }, (_, i) => one(i)));
      const errors = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason as unknown);
      const cancelled = errors.find((e) => e instanceof CancelledError || isLeaseLost(e));
      if (cancelled) throw cancelled;
      for (const e of errors)
        await publish({ projectId, jobId: ctx.job.id, type: "take.rejected", data: { shotId, reason: (e as Error).message?.slice(0, 300) ?? "failed" } });
      const made = results.filter((r): r is PromiseFulfilledResult<{ takeId: string; credits: number }> => r.status === "fulfilled").map((r) => r.value);
      // a busy provider: retry the job later — only the missing takes run again
      const retryable = errors.find((e) => e instanceof GenerationError && e.retryable);
      if (retryable) throw new RetryableJobError((retryable as Error).message);
      if (!made.length) throw errors[0] ?? new Error("No take was made.");

      const fresh = await getShot(projectId, shotId, models);
      // nothing chosen yet: the first of the new takes, as the panel lists them
      const firstNew = fresh?.takes.find((t) => made.some((m) => m.takeId === t.id))?.id ?? made[0].takeId;
      await updateShot(shotId, { status: "review", jobId: null, lastError: null, ...(fresh && !fresh.chosenTakeId ? { chosenTakeId: firstNew } : {}) });
      const spent = Math.round(made.reduce((s, m) => s + m.credits, 0) * 10) / 10;
      const what = kind === "video" ? "clip" : "picture";
      await addMessage(
        projectId,
        "assistant",
        "text",
        `Shot ${number}: ${made.length} ${what}${made.length > 1 ? "s" : ""} ready with ${mediaModelName(kind, model)} (${spent} credits${errors.length ? `; ${errors.length} failed the quality check` : ""}). Choose one in the Shots panel.`,
        { shotId },
      );
      await publish({ projectId, jobId: ctx.job.id, type: "project.changed", data: { shotId } });
      return { takes: made.map((m) => m.takeId), spent };
    } catch (e) {
      if (isLeaseLost(e)) throw e; // another worker owns the job now
      const has = (await getShot(projectId, shotId, models))?.takes.length ?? 0;
      const willRetry = e instanceof RetryableJobError && ctx.job.attempt < ctx.job.maxAttempts;
      if (e instanceof CancelledError) await updateShot(shotId, { status: has ? "review" : "draft", jobId: null });
      else if (!willRetry) {
        const message = (e as Error).message?.slice(0, 500) || "Generation failed.";
        await updateShot(shotId, { status: has ? "review" : "failed", jobId: null, lastError: message });
        await addMessage(projectId, "assistant", "text", `Shot ${number} couldn't be generated: ${message}`, { shotId });
      } else await updateShot(shotId, { status: "queued" });
      await publish({ projectId, jobId: ctx.job.id, type: "project.changed", data: { shotId } });
      throw e;
    }
  });
}

registerJobHandler(SHOT_JOB, generationJob);

/** The Prompt Expander's preview (free, nothing saved): raw → spec → compiled, for the "new shot" form. */
export async function previewExpand(projectId: string, input: { prompt: string; kind: ShotMediaKind; mode: ShotMode; exact?: boolean; model?: string | null }) {
  const project = await need(projectId);
  const prompt = input.prompt.replace(/\s+/g, " ").trim().slice(0, 2000);
  if (!prompt) throw new ActionError("Describe the shot first.");
  const blocked = await blockedReason(prompt, "request");
  if (blocked) throw new ActionError(blocked);
  const model = input.model || (await projectModels(project))[input.kind];
  const userId = (await projectOwnerId(projectId)) ?? null;
  const [style, cast] = await Promise.all([ensureStyleBible(project), resolveCast(projectId, userId, [prompt])]);
  const written = input.exact
    ? { spec: exactSpec(prompt, input.kind, input.mode), source: "user" as const, promptVersion: "exact" }
    : await expandPrompt({ prompt, kind: input.kind, mode: input.mode, bible: style.bible, cast: cast.members });
  const compiled = compileShot({ spec: written.spec, bible: style.bible, cast: cast.members, kind: input.kind, model, mode: input.mode });
  return { spec: written.spec as ShotSpecView, source: written.source, compiledPrompt: compiled.prompt, model };
}
