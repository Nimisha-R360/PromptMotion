import "server-only";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { z } from "zod";
import { ActionError } from "@agents/actions-error";
import { CancelledError, throwIfCancelled } from "@agents/cancel";
import { visionJson, visionProvider } from "@agents/gateway";
import type { LlmPhase } from "@agents/llm";
import { runState } from "@agents/memory/run-state";
import { assertSafe, slideWords } from "@agents/moderation";
import { CONTINUITY } from "@agents/prompts/library";
import { mediaModeration } from "@agents/subagents";
import { withUsage } from "@agents/usage";
import { traced } from "@agents/trace";
import { projectOwnerId } from "@backend/lib/access";
import { assetFile } from "@backend/lib/assets";
import { composeHtml } from "@backend/lib/compose";
import { DATA_DIR, one, query } from "@backend/lib/db";
import { getProject } from "@backend/lib/data/projects";
import { canExtractFrames, videoFrames, visionImage, type Frame } from "@backend/lib/media-frames";
import type { Project } from "@backend/lib/types";
import { buildVideoSpec } from "@backend/lib/video";
import { pinnedCast } from "./cast";
import { storedStyleBible } from "./style-bible";

/**
 * Endplay (video service): the final output. Deterministic apart from the optional continuity pass; it checks,
 * assembles and renders — it never writes creative content.
 *
 *   1. gate        every scene approved, every file it uses stored here, every generated picture passed the safety check
 *   2. assemble    the timeline (scenes, durations, transitions, overlays, voiceover, captions) — buildVideoSpec
 *   3. continuity  (optional) one vision call flags style drift, a cast member who changed, abrupt jumps; never edits
 *   4. safety      all on-screen words and the voiceover script, moderated together: nothing is exported if blocked
 *   5. render      the standalone HTML video or animated web page (MP4 once the render pipeline exists)
 *   6. save        stored with a manifest (scene revisions, pinned cast versions, models, prompt versions, cost)
 *
 * Every step is checkpointed under a run id derived from the project's content (agents/memory/run-state.ts): running
 * the same export again after a crash or Stop resumes, and an unchanged project returns the output it already made.
 */

export type EndplayFormat = "video" | "web";

export interface EndplayReporter {
  status: (phase: LlmPhase, text: string) => void;
}

export interface ContinuityIssue {
  scene: number;
  kind: "style" | "cast" | "jump";
  note: string;
}

export interface VideoOutput {
  id: string;
  format: EndplayFormat;
  bytes: number;
  createdAt: string;
  manifest: Record<string, unknown>;
  continuity: ContinuityIssue[];
}

export interface EndplayResult extends VideoOutput {
  /** the project hadn't changed: the output made before is returned */
  reused: boolean;
  /** things that didn't block the output but should be looked at */
  warnings: string[];
}

/** The output can't be made yet: the message says what to fix (shown in the chat). */
export class EndplayBlockedError extends ActionError {
  constructor(readonly problems: string[]) {
    super(`The video can't be finished yet: ${problems.slice(0, 4).join(" ")}${problems.length > 4 ? ` (and ${problems.length - 4} more)` : ""}`);
    this.name = "EndplayBlockedError";
  }
}

const OUT_DIR = path.join(DATA_DIR, "outputs");

/** The files a designed slide uses (`asset:` refs only: stock and uploads are both stored as assets). */
function refsOf(p: Project, index: number, voice: boolean): { ref: string; what: string }[] {
  const spec = p.slides[index].spec!;
  const out: { ref: string; what: string }[] = [];
  for (const ref of new Set([spec.image, ...(spec.images ?? [])].filter((x): x is string => !!x))) out.push({ ref, what: "picture" });
  if (spec.backdrop?.src) out.push({ ref: spec.backdrop.src, what: "background video" });
  if (voice && spec.voice?.src) out.push({ ref: spec.voice.src, what: "voiceover" });
  return out.filter((r) => r.ref.startsWith("asset:"));
}

/** What the output is made from: a change to any of it is a new run. */
const basisOf = (p: Project, format: EndplayFormat) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        format,
        title: p.title,
        theme: p.theme,
        mood: p.mood,
        voiceover: p.voiceover,
        slides: p.slides.map((s) => [s.id, s.revision, s.status, s.updatedAt]),
      }),
    )
    .digest("hex")
    .slice(0, 32);

interface Gate {
  scenes: number;
  warnings: string[];
}

async function gate(p: Project, format: EndplayFormat): Promise<Gate> {
  if (!p.slides.length) throw new EndplayBlockedError(["the video has no slides yet."]);
  const problems: string[] = [];
  const warnings: string[] = [];
  const notApproved = p.slides.filter((s) => s.status !== "approved").map((s) => s.index + 1);
  if (notApproved.length) problems.push(`approve slide${notApproved.length > 1 ? "s" : ""} ${notApproved.join(", ")} first.`);
  const voice = p.voiceover.on && format === "video";
  const mode = mediaModeration();
  const checks = new Map(
    (await query<{ asset_ref: string; safe: boolean }>(`SELECT asset_ref, safe FROM media_checks WHERE project_id = $1`, [p.id])).map((r) => [r.asset_ref, r.safe]),
  );
  for (const s of p.slides) {
    if (!s.spec) {
      problems.push(`slide ${s.index + 1} has no design.`);
      continue;
    }
    for (const { ref, what } of refsOf(p, s.index, voice)) {
      if (!(await assetFile(p.id, ref.slice("asset:".length)))) problems.push(`slide ${s.index + 1}'s ${what} file is missing — replace it.`);
    }
    // a generated picture must have passed the critic's content-safety check (fail closed in production)
    const shot = s.brief.shot;
    const usesShot = shot && (s.spec.image === shot.ref || s.spec.images?.includes(shot.ref));
    if (usesShot && mode !== "off" && !checks.get(shot.ref)) {
      const msg = `slide ${s.index + 1}'s generated ${shot.kind === "video" ? "clip" : "image"} hasn't passed the content-safety check — regenerate it.`;
      if (mode === "required") problems.push(msg);
      else warnings.push(msg);
    }
  }
  if (problems.length) throw new EndplayBlockedError(problems);
  return { scenes: p.slides.length, warnings };
}

/** One frame per scene that has a picture or clip (at most 12), for the continuity pass. */
async function sceneFrames(p: Project): Promise<{ scene: number; frame: Frame }[]> {
  const ffmpeg = await canExtractFrames();
  const out: { scene: number; frame: Frame }[] = [];
  for (const s of p.slides) {
    if (out.length >= 12) break;
    const ref = s.spec?.image ?? s.spec?.backdrop?.src;
    if (!ref?.startsWith("asset:")) continue;
    const file = await assetFile(p.id, ref.slice("asset:".length));
    if (!file) continue;
    try {
      const data = await fs.promises.readFile(file.file);
      if (file.mime.startsWith("image/")) out.push({ scene: s.index + 1, frame: await visionImage(data) });
      else if (file.mime.startsWith("video/") && ffmpeg) out.push({ scene: s.index + 1, frame: (await videoFrames(data, undefined, 1))[0] });
    } catch (e) {
      console.warn(`[endplay] scene ${s.index + 1}: no frame for the continuity pass:`, (e as Error).message);
    }
  }
  return out;
}

const ISSUES = z.object({
  issues: z.array(z.object({ scene: z.number().int(), kind: z.enum(["style", "cast", "jump"]), note: z.string().transform((s) => s.replace(/\s+/g, " ").trim().slice(0, 160)) })),
});

async function continuity(p: Project, warnings: string[]): Promise<ContinuityIssue[]> {
  if (!(await visionProvider("continuity"))) {
    warnings.push("The continuity check was skipped: it needs Claude or ChatGPT as the model.");
    return [];
  }
  const frames = await sceneFrames(p);
  if (frames.length < 2) return [];
  const [style, cast] = await Promise.all([storedStyleBible(p.id), pinnedCast(p.id)]);
  try {
    const out = await visionJson({
      prompt: CONTINUITY,
      dynamic: [
        style ? `STYLE BIBLE: ${style.bible.look}; palette ${style.bible.palette.join(", ")}; ${style.bible.grade}.` : "STYLE BIBLE: none.",
        cast.length ? `CAST: ${cast.map((c) => `${c.name} (v${c.version})`).join(", ")}` : "CAST: none.",
      ].join("\n"),
      text: `${frames.length} scenes of the finished video, in order. Report continuity issues as JSON {"issues":[...]}.`,
      images: frames.map((f) => ({ label: `Scene ${f.scene}:`, data: f.frame.data, mime: f.frame.mime })),
      schema: ISSUES,
      purpose: "other",
      agent: "continuity",
    });
    const scenes = new Set(frames.map((f) => f.scene));
    return out.issues.filter((i) => scenes.has(i.scene)).slice(0, 12);
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    // advisory only: a failed pass never blocks the output
    warnings.push(`The continuity check couldn't run: ${(e as Error).message}`);
    return [];
  }
}

/** All the words that will be on screen or spoken, in chunks the moderation classifier handles well. */
async function finalSafety(p: Project, voice: boolean) {
  const texts = p.slides.map((s) => slideWords(voice ? s.spec : s.spec ? { ...s.spec, narration: undefined } : null, null)).filter(Boolean);
  const chunks: string[] = [];
  let cur = "";
  for (const t of texts) {
    if (cur && cur.length + t.length > 6000) {
      chunks.push(cur);
      cur = "";
    }
    cur += (cur ? "\n" : "") + t;
  }
  if (cur) chunks.push(cur);
  for (const c of chunks) await assertSafe(c, "slide");
}

async function projectCost(projectId: string) {
  const [llm, media] = await Promise.all([
    one<{ usd: number; tokens: number }>(
      `SELECT coalesce(sum(cost_usd), 0)::float8 AS usd, coalesce(sum(input_tokens + output_tokens), 0)::float8 AS tokens FROM llm_usage WHERE project_id = $1`,
      [projectId],
    ),
    one<{ credits: number; n: number }>(`SELECT coalesce(sum(credits), 0)::float8 AS credits, count(*)::int AS n FROM media_usage WHERE project_id = $1 AND NOT cached`, [projectId]),
  ]);
  return { llmUsd: Math.round((llm?.usd ?? 0) * 10_000) / 10_000, llmTokens: llm?.tokens ?? 0, mediaCredits: media?.credits ?? 0, generations: media?.n ?? 0 };
}

interface OutputRow {
  id: string;
  format: EndplayFormat;
  file: string;
  bytes: number;
  manifest: Record<string, unknown>;
  continuity: ContinuityIssue[];
  created_at: string;
}
const mapOutput = (r: OutputRow): VideoOutput => ({ id: r.id, format: r.format, bytes: Number(r.bytes), createdAt: r.created_at, manifest: r.manifest, continuity: r.continuity });

export async function runEndplay(projectId: string, opts: { format: EndplayFormat; continuity?: boolean }, r: EndplayReporter): Promise<EndplayResult> {
  const owner = await projectOwnerId(projectId);
  if (owner === undefined) throw new ActionError("Project not found");
  const userId = owner;
  return withUsage({ projectId, service: "video", ...(userId ? { userId } : {}) }, () =>
    traced({ agent: "endplay", kind: "step", detail: `${opts.format} output` }, () => endplay(projectId, userId, opts, r), (o) => (o.reused ? "unchanged: reused the last output" : `saved ${o.format} output ${o.id}`)),
  );
}

async function endplay(projectId: string, userId: string | null, opts: { format: EndplayFormat; continuity?: boolean }, r: EndplayReporter): Promise<EndplayResult> {
  const project = await getProject(projectId);
  if (!project) throw new ActionError("Project not found");
  const format = opts.format;
  const runId = `endplay:${projectId}:${basisOf(project, format)}`;
  const done = await one<OutputRow>(`SELECT id, format, file, bytes, manifest, continuity, created_at FROM video_outputs WHERE run_id = $1`, [runId]);
  if (done && fs.existsSync(done.file)) return { ...mapOutput(done), reused: true, warnings: [] };

  const rs = runState(runId, projectId);
  r.status("validating", "Checking every scene before the final output…");
  const checked = await rs.step("gate", () => gate(project, format));
  const warnings = [...checked.warnings];
  throwIfCancelled();

  r.status("validating", "Assembling the timeline…");
  const spec = await buildVideoSpec(project, "approved", 0, format);
  if (!spec) throw new EndplayBlockedError(["approve at least one slide first."]);
  spec.loop = false;
  spec.focus = undefined;

  let issues: ContinuityIssue[] = [];
  if (opts.continuity !== false) {
    r.status("validating", "Checking continuity across the scenes…");
    issues = await rs.step("continuity", () => continuity(project, warnings));
  }
  throwIfCancelled();

  r.status("validating", "Final content-safety check of every word…");
  await rs.step("safety", async () => {
    await finalSafety(project, project.voiceover.on && format === "video");
    return { ok: true };
  });
  throwIfCancelled();

  r.status("applying", format === "web" ? "Rendering the animated web page…" : "Rendering the video…");
  const html = composeHtml(spec);
  const id = nanoid(16);
  const dir = path.join(OUT_DIR, projectId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.html`);
  await fs.promises.writeFile(file, html);

  const [style, cast, cost] = await Promise.all([storedStyleBible(projectId), pinnedCast(projectId), projectCost(projectId)]);
  const manifest = {
    version: 1,
    project: { id: project.id, title: project.title, theme: project.theme, mood: project.mood },
    format,
    runId,
    scenes: project.slides.map((s) => ({
      scene: s.index + 1,
      slideId: s.id,
      revision: s.revision,
      layout: s.spec?.layout ?? null,
      title: s.spec?.title ?? s.brief.title,
      duration: s.spec?.duration ?? null,
      voiceover: !!(project.voiceover.on && format === "video" && s.spec?.voice?.src),
      media: s.brief.shot ? { kind: s.brief.shot.kind, provider: s.brief.shot.provider, model: s.brief.shot.model, promptVersion: s.brief.shot.promptVersion ?? null } : null,
    })),
    cast,
    styleBible: style ? { promptVersion: style.promptVersion, source: style.source } : null,
    cost,
  };
  const row = await one<OutputRow>(
    `INSERT INTO video_outputs (id, project_id, user_id, run_id, format, file, bytes, manifest, continuity)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)
     ON CONFLICT (run_id) DO NOTHING
     RETURNING id, format, file, bytes, manifest, continuity, created_at`,
    [id, projectId, userId, runId, format, file, Buffer.byteLength(html), JSON.stringify(manifest), JSON.stringify(issues)],
  );
  if (!row) {
    // the same run finished at the same moment elsewhere: keep that one
    fs.rmSync(file, { force: true });
    const other = (await one<OutputRow>(`SELECT id, format, file, bytes, manifest, continuity, created_at FROM video_outputs WHERE run_id = $1`, [runId]))!;
    return { ...mapOutput(other), reused: true, warnings };
  }
  return { ...mapOutput(row), reused: false, warnings };
}

export async function listOutputs(projectId: string): Promise<VideoOutput[]> {
  return (await query<OutputRow>(`SELECT id, format, file, bytes, manifest, continuity, created_at FROM video_outputs WHERE project_id = $1 ORDER BY created_at DESC LIMIT 50`, [projectId])).map(mapOutput);
}

/** An output's file (server path) and a download name, or null. */
export async function outputFile(projectId: string, outputId: string): Promise<{ file: string; name: string } | null> {
  const row = await one<{ file: string; format: EndplayFormat; title: string }>(
    `SELECT o.file, o.format, p.title FROM video_outputs o JOIN projects p ON p.id = o.project_id WHERE o.id = $1 AND o.project_id = $2`,
    [outputId, projectId],
  );
  if (!row || !fs.existsSync(row.file)) return null;
  const base = row.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "video";
  return { file: row.file, name: `${base}${row.format === "web" ? "-web" : ""}.html` };
}
