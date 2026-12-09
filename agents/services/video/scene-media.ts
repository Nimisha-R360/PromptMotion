import "server-only";
import { ActionError } from "@agents/actions-error";
import { throwIfCancelled } from "@agents/cancel";
import type { MediaKind, MediaProgress } from "@agents/generate";
import type { LlmPhase } from "@agents/llm";
import { avoidNotes, recordShotSignal, type ShotOwner } from "@agents/memory/shot-signals";
import { compileShot, castInShot, textSpaceFor } from "@agents/services/compiler";
import { checksFor, runImageAgent, runVideoAgent, TakeRejectedError } from "@agents/subagents";
import { withUsage } from "@agents/usage";
import { agentMediaModel } from "@agents/agent-models";
import { projectOwnerId } from "@backend/lib/access";
import { saveAsset } from "@backend/lib/assets";
import { exec } from "@backend/lib/db";
import { DEFAULT_MEDIA_MODELS } from "@backend/lib/media-models";
import { addMessage, getProject, updateSlideBrief } from "@backend/lib/data/projects";
import type { Project } from "@backend/lib/types";
import type { Backdrop } from "@backend/runtime/types";
import { resolveCast } from "./cast";
import { sceneSpec } from "./shot-spec";
import { ensureStyleBible } from "./style-bible";

/**
 * Video service · scene media: make a scene's (slide's) background, a generated image or video clip.
 *
 *   style bible → cast (@Character → pinned version) → shot spec (LLM, structured; batched on cloud models)
 *   → compiler (deterministic, per model) → image / video agent (gateway: prompt moderation, quota, cache;
 *   critic "scene" profile: file, content safety, no text, + likeness when a character is in the shot)
 *   → project asset + safety record → returned as the slide's backdrop. The slide designer's animated slide plays over
 *   it (agents/actions.ts: the caller puts it behind the slide and shows the review card).
 *
 * The service owns the prompts and saving; the subagents stay stateless. Only the user approves.
 */

export interface SceneReporter {
  status: (phase: LlmPhase, text: string) => void;
  progress?: (tokens: number) => void;
}

const EXT: Record<string, string> = { "video/webm": "webm", "video/mp4": "mp4", "video/quicktime": "mov", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** The critic's verdict for a stored asset (the endplay checks it before anything is exported). */
async function recordMediaCheck(projectId: string, ref: string, review: { checks: string[]; safe: boolean } | undefined) {
  await exec(
    `INSERT INTO media_checks (project_id, asset_ref, checks, safe) VALUES ($1, $2, $3, $4)
     ON CONFLICT (project_id, asset_ref) DO UPDATE SET checks = excluded.checks, safe = excluded.safe, checked_at = now()`,
    [projectId, ref, review?.checks ?? [], review?.safe ?? false],
  );
}

/** The model a slide's image / video is made with: the project's own pick; a project still on the app default gets the admin's default for this agent, if set. */
export async function mediaModelFor(project: Pick<Project, "mediaModels">, kind: MediaKind): Promise<string> {
  const picked = project.mediaModels?.[kind];
  return (picked && picked !== DEFAULT_MEDIA_MODELS[kind] ? picked : await agentMediaModel(kind === "video" ? "video" : "image").catch(() => null)) || picked || DEFAULT_MEDIA_MODELS[kind];
}

/** A generated background, ready to go behind the slide (`spec.backdrop`). */
export interface SceneBackdrop {
  backdrop: Backdrop;
  kind: MediaKind;
  prompt: string;
  provider: string;
  model: string;
  generationSeconds: number;
}

export interface SceneMediaOpts {
  description?: string;
  feedback?: string;
  /** the slide's design when it isn't saved yet (its first design): where its words sit decides the composition */
  layout?: string;
  style?: string;
}

export async function generateSceneMedia(
  projectId: string,
  index: number,
  kind: MediaKind,
  opts: SceneMediaOpts,
  r: SceneReporter,
): Promise<SceneBackdrop> {
  const project = await getProject(projectId);
  if (!project) throw new ActionError("Project not found");
  const slide = project.slides[index];
  if (!slide) throw new ActionError(`Slide ${index + 1} does not exist (the video has ${project.slides.length} slides).`);
  if (project.stage !== "designing" && project.stage !== "complete") throw new ActionError("Approve the outline first.");
  const userId = (await projectOwnerId(projectId)) ?? null;
  const owner: ShotOwner = { projectId, userId };
  // every model call below is counted for this service (and this user's quota)
  // … and its media calls are the image / video agent's (admin console · Agents)
  const agent = kind === "video" ? "video" : "image";
  return withUsage({ projectId, service: "video", agent, ...(userId ? { userId } : {}) }, () => run(project, index, kind, opts, r, owner));
}

async function run(project: Project, index: number, kind: MediaKind, opts: SceneMediaOpts, r: SceneReporter, owner: ShotOwner): Promise<SceneBackdrop> {
  const projectId = project.id;
  const slide = project.slides[index];
  const n = index + 1;
  const what = kind === "video" ? "background video" : "background image";
  r.status("generating", `Writing the ${what} prompt for slide ${n}…`);

  // a regenerate with feedback rejects the previous take: remembered (with its embedding) so similar looks are avoided
  const previous = slide.brief.shot?.kind === kind ? slide.brief.shot : undefined;
  if (opts.feedback && previous) await recordShotSignal(owner, kind, "rejected", previous.prompt, opts.feedback);

  const sceneText = [slide.spec?.title ?? slide.brief.title, slide.brief.goal, opts.description].filter(Boolean).join(". ");
  const [style, cast, avoid] = await Promise.all([
    ensureStyleBible(project),
    resolveCast(projectId, owner.userId, [project.prompt, slide.brief.title, slide.brief.goal, opts.description, opts.feedback]),
    avoidNotes(owner, kind, sceneText),
  ]);
  throwIfCancelled();
  const written = await sceneSpec(project, index, kind, { bible: style.bible, cast: cast.members, avoid }, opts);
  const model = await mediaModelFor(project, kind);
  // the slide's words go over this background: keep their part of the frame calm
  const textSpace = textSpaceFor(opts.layout ?? slide.spec?.layout, opts.style ?? slide.spec?.style);
  const compiled = compileShot({ spec: written.spec, bible: style.bible, cast: cast.members, kind, model, textSpace });
  const inShot = castInShot(written.spec, cast.members);
  const reference = inShot.map((c) => cast.references.get(c.characterId)).find(Boolean);

  type Attempt = { attempt: number; maxAttempts: number; retryReason?: string };
  const retry = (a: Attempt) => (a.attempt > 1 ? ` (retry ${a.attempt - 1}/${a.maxAttempts - 1}: ${a.retryReason})` : "");
  const hooks = {
    onAttempt: (a: Attempt) => r.status("generating", `Generating the ${what} for slide ${n}…${retry(a)}`),
    onProgress: (g: MediaProgress, a: Attempt) => {
      const detail = g.completed != null && g.total ? `step ${g.completed}/${g.total}` : g.percent != null ? `${g.percent}%` : g.queuePosition ? `queue position ${g.queuePosition}` : g.stage.replace(/_/g, " ");
      r.status("generating", `Generating the ${what} for slide ${n}: ${detail} · ${clock(g.elapsedMs)}${retry(a)}`);
    },
  };
  const job = {
    prompt: compiled.prompt,
    negativePrompt: compiled.negativePrompt,
    aspect: "16:9" as const,
    model,
    checks: checksFor("scene", { likeness: !!reference }),
    reference,
  };
  let take;
  try {
    take = kind === "video" ? await runVideoAgent(job, hooks) : await runImageAgent(job, hooks);
  } catch (e) {
    if (e instanceof TakeRejectedError) throw new ActionError(`The ${what} for slide ${n} failed the quality check ${e.attempts} times: ${e.reason}. Try again or describe it differently.`);
    throw e;
  }
  throwIfCancelled();
  const ref = await saveAsset(projectId, take.data, take.mime, `${kind}-slide-${n}.${EXT[take.mime] ?? (kind === "video" ? "mp4" : "png")}`);
  await recordMediaCheck(projectId, ref, take.review);
  // keep the take's prompt with the slide (regenerating with feedback starts from its spec) and show it in the chat
  const latest = (await getProject(projectId))!.slides[index];
  await updateSlideBrief(projectId, index, {
    ...latest.brief,
    shot: { kind, prompt: compiled.prompt, provider: take.provider, model: take.model, ref, promptVersion: written.promptVersion },
  });
  const backdrop: Backdrop = {
    src: ref,
    source: "generated",
    kind,
    id: 0,
    query: (latest.spec?.title ?? latest.brief.title).slice(0, 80),
    by: `${take.provider} · ${take.model}`,
    duration: kind === "video" && take.seconds && take.seconds > 0 ? Math.round(take.seconds * 10) / 10 : 0,
  };
  const castNote = inShot.length ? `\nCast: ${inShot.map((c) => `${c.name} v${c.version}`).join(", ")}` : "";
  await addMessage(
    projectId,
    "assistant",
    "text",
    `${kind === "video" ? "🎬" : "🖼"} Slide ${n}: ${what} made with ${take.provider} (${take.model}${take.seconds ? `, ${take.seconds.toFixed(1)} s` : ""}) in ${clock(take.elapsedMs)}${take.cached ? " (reused)" : ""}.${castNote}\nPrompt: “${compiled.prompt}”`,
    {
      index,
      media: [ref],
      shot: { kind, provider: take.provider, model: take.model, via: written.source, promptVersion: written.promptVersion, style: style.promptVersion, cast: inShot.map((c) => ({ id: c.characterId, version: c.version })) },
    },
  );
  return { backdrop, kind, prompt: compiled.prompt, provider: take.provider, model: take.model, generationSeconds: Math.round(take.elapsedMs / 1000) };
}

/** A slide with a generated shot was approved: remember the look as one the user accepts. */
export async function shotApproved(project: Project, index: number): Promise<void> {
  const shot = project.slides[index]?.brief.shot;
  if (!shot) return;
  const userId = (await projectOwnerId(project.id).catch(() => null)) ?? null;
  await recordShotSignal({ projectId: project.id, userId }, shot.kind, "approved", shot.prompt);
}
