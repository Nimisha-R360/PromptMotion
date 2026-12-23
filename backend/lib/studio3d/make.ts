import "server-only";
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { nanoid } from "nanoid";
import { blockedReason } from "@agents/moderation";
import { admitMedia } from "@agents/gateway/media";
import { kieRoute } from "@agents/generators/kie";
import { withUsage } from "@agents/usage";
import { creditLimitReason } from "@/lib/admin/credits";
import { exec, one, query } from "@/lib/db";
import { KieError, createTask, download, kieCredits, taskInfo, uploadFile, type TaskInfo } from "@/lib/kie/client";
import { checkImage } from "@/lib/file-check";
import { DesignError } from "./designs";
import { isGlb } from "./glb";
import { DEFAULT_MAKE, MAKE_IMAGE_MODELS, MAKE_VIDEO_MODELS, MODEL_DETAILS, SEED3D, clipLengths, estimateMake, usesImage, type MakeOptions } from "./kie-options";
import { STUDIO3D_DIR, mediaPath, storeFile, toMedia, updateMedia, type MediaRow } from "./media";
import { MAKE, type Make, type Media } from "./scene-types";

/**
 * 3D Studio · making pictures, clips and models on Kie.ai. Nothing starts without the user having confirmed the cost.
 * A job runs in the background as one or two Kie tasks (a model: a picture, then Seed3D); each task's id is stored
 * before it is waited for, so a restart picks it up again instead of losing what was paid for.
 */

const POLL_MS = { image: 3_000, model: 8_000, video: 8_000 };
const GIVE_UP_MS = { image: 10 * 60_000, model: 40 * 60_000, video: 30 * 60_000 };
type Step = keyof typeof POLL_MS;

declare global {
  var __pmStudio3dJobs: Set<string> | undefined;
  var __pmStudio3dResumed: boolean | undefined;
}
const jobs = (globalThis.__pmStudio3dJobs ??= new Set());

/** The request's options, each one checked. */
export function cleanOptions(raw: unknown, make: Make): MakeOptions {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof MakeOptions, unknown>>;
  const known = <T extends { id: string }>(list: readonly T[], id: unknown, d: string) => (list.find((m) => m.id === id) ? (id as string) : d);
  const videoModel = known(MAKE_VIDEO_MODELS, o.videoModel, DEFAULT_MAKE.videoModel);
  const lengths = clipLengths(videoModel);
  const seconds = Number(o.seconds);
  return {
    imageModel: known(MAKE_IMAGE_MODELS, o.imageModel, DEFAULT_MAKE.imageModel),
    videoModel,
    seconds: lengths.includes(seconds) ? seconds : (lengths.at(-1) ?? DEFAULT_MAKE.seconds),
    detail: known(MODEL_DETAILS, o.detail, DEFAULT_MAKE.detail) as MakeOptions["detail"],
    seamless: make === "texture" && o.seamless !== false,
  };
}

/** The words the model gets for what the user asked. */
export function makePrompt(make: Make, prompt: string, o: MakeOptions): string {
  switch (make) {
    case "texture":
      return o.seamless
        ? `Seamless tileable surface texture: ${prompt}. Photographed straight on, flat and evenly lit, no shadows, no perspective, no objects, no text. The left and right edges, and the top and bottom edges, continue into each other.`
        : `${prompt}. The picture fills the whole frame, seen straight on, no border and no surroundings.`;
    case "model":
      return `A single object: ${prompt}. The whole object in view and centred, seen slightly from above at a three-quarter angle, soft even studio light, plain white background, no other objects, no text.`;
    case "video":
      return `${prompt}. The picture fills the whole frame, as it would be shown on a screen.`;
    case "cinematic":
      return `${prompt}. Starts exactly from the given picture of a 3D scene, turned into a realistic, cinematic shot. Keep the layout, shapes and colours of the scene.`;
  }
}

export interface MakeRequest {
  designId: string;
  make: Make;
  prompt: string;
  target: string | null;
  options: unknown;
  /** the credits the user saw and agreed to */
  confirmed: number;
  /** cinematic: the camera's view, a JPEG or PNG */
  frame: Buffer | null;
}

/** Start making something the user has confirmed. */
export async function startMake(userId: string, v: MakeRequest): Promise<Media> {
  if (!MAKE.includes(v.make)) throw new DesignError(400, "invalid_body", "Unknown kind of media.");
  const prompt = v.prompt.replace(/\s+/g, " ").trim();
  if (prompt.length < 3) throw new DesignError(400, "invalid_body", "Describe what to make.");
  if (prompt.length > 1500) throw new DesignError(400, "too_long", "Keep the description under 1,500 characters.");
  if (!(await one(`SELECT 1 FROM studio3d_designs WHERE id = $1 AND user_id = $2`, [v.designId, userId]))) throw new DesignError(404, "not_found", "Design not found");
  const options = cleanOptions(v.options, v.make);
  const estimate = estimateMake(v.make, options);
  // a model without a known price is confirmed as "price unknown" (-1)
  if (estimate === null ? v.confirmed !== -1 : !(v.confirmed >= estimate)) throw new DesignError(409, "confirm", "The estimated cost has changed. Check it and confirm again.");
  const blocked = await blockedReason(prompt, "request");
  if (blocked) throw new DesignError(422, "content_blocked", blocked);
  const running = await one<{ n: number }>(`SELECT count(*)::int AS n FROM studio3d_media WHERE user_id = $1 AND status = 'running'`, [userId]);
  if ((running?.n ?? 0) >= 4) throw new DesignError(409, "busy", "Four things are already being made. Wait for one to finish.");
  const over = await creditLimitReason({ userId, estimate: estimate ?? 0 });
  if (over) throw new DesignError(402, "credit_limit", over);
  try {
    const balance = await kieCredits();
    if ((estimate ?? 1) > balance) throw new DesignError(402, "not_enough_credits", `This needs about ${estimate ?? "?"} credits, but the kie.ai balance is ${Math.floor(balance)}.`);
  } catch (e) {
    if (e instanceof KieError) throw new DesignError(502, "kie", e.message);
    throw e;
  }

  const id = nanoid(12);
  let source: string | null = null;
  if (v.make === "cinematic") {
    if (!v.frame) throw new DesignError(400, "no_frame", "The camera view is missing.");
    const kind = await checkImage(v.frame, ["image/jpeg", "image/png"]).catch(() => null);
    if (!kind) throw new DesignError(415, "unsupported", "The camera view can't be used.");
    source = path.join("media", `${id}-start.${kind.ext}`);
    await fs.promises.mkdir(path.dirname(mediaPath(source)), { recursive: true });
    await fs.promises.writeFile(mediaPath(source), v.frame);
  }
  const row = await one<MediaRow>(
    `INSERT INTO studio3d_media (id, user_id, design_id, kind, source, name, status, stage, prompt, model, options, step, credits, target, source_file)
     VALUES ($1, $2, $3, $4, $5, $6, 'running', 'Starting', $7, $8, $9::jsonb, $10, $11, $12, $13) RETURNING *`,
    [
      id,
      userId,
      v.designId,
      v.make === "texture" ? "image" : v.make === "model" ? "model" : "video",
      v.make,
      prompt.slice(0, 80),
      prompt,
      usesImage(v.make) ? options.imageModel : options.videoModel,
      JSON.stringify(options),
      usesImage(v.make) ? "image" : "video",
      estimate,
      v.target,
      source,
    ],
  );
  void run(row!);
  return toMedia(row!);
}

/** Pick up the jobs a restart interrupted (once per server process). */
export async function resumeJobs() {
  if (globalThis.__pmStudio3dResumed) return;
  globalThis.__pmStudio3dResumed = true;
  for (const row of await query<MediaRow>(`SELECT * FROM studio3d_media WHERE status = 'running'`)) {
    if (jobs.has(row.id)) continue;
    if (row.task_id) void run(row);
    // without a task id it isn't known whether Kie got the request: never started again by itself (it could be charged twice)
    else await updateMedia(row.id, { status: "failed", stage: null, error: "The server restarted before this step began. Make it again.", credits: row.spent });
  }
}

async function run(row: MediaRow) {
  if (jobs.has(row.id)) return;
  jobs.add(row.id);
  try {
    await work(row);
  } catch (e) {
    const spent = Number((await one<{ spent: string }>(`SELECT spent FROM studio3d_media WHERE id = $1`, [row.id]).catch(() => null))?.spent ?? 0);
    await updateMedia(row.id, { status: "failed", stage: null, error: (e as Error).message.slice(0, 400), credits: String(spent) }).catch((x) => console.error("[studio3d] couldn't record a failed job:", x));
  } finally {
    jobs.delete(row.id);
  }
}

async function work(row: MediaRow) {
  const o = cleanOptions(row.options, row.source as Make);
  const prompt = makePrompt(row.source as Make, row.prompt ?? "", o);
  let step = row.step as Step;
  let task = row.task_id;
  if (step === "image") {
    const route = kieRoute("image", o.imageModel);
    const input = route.input({ prompt, aspect: "1:1", model: o.imageModel });
    const done = await runTask(row, "image", o.imageModel, prompt, task, async () => ({ model: route.model, input }), "Making the picture");
    const file = path.join("media", `${row.id}-picture`);
    await fetchResult(done, file);
    if (row.source === "texture") {
      const kept = await storeFile(row.id, await fs.promises.readFile(mediaPath(file)));
      await fs.promises.rm(mediaPath(file), { force: true });
      return finish(row, kept);
    }
    await updateMedia(row.id, { source_file: file, step: "model", task_id: null, stage: "Making the 3D model" });
    row = { ...row, source_file: file };
    [step, task] = ["model", null];
  }
  if (step === "model") {
    const detail = MODEL_DETAILS.find((d) => d.id === o.detail)!;
    const done = await runTask(
      row,
      "model",
      SEED3D,
      prompt,
      task,
      async () => ({ model: SEED3D, input: { front_image_url: await sendPicture(row.source_file!), geometry_quality: detail.id, texture: true, texture_resolution: "4k", file_format: "glb" } }),
      "Making the 3D model",
    );
    await updateMedia(row.id, { stage: "Preparing the model" });
    const file = path.join("media", `${row.id}-result`);
    await fetchResult(done, file);
    const data = await glbIn(await fs.promises.readFile(mediaPath(file)));
    await fs.promises.rm(mediaPath(file), { force: true });
    return finish(row, await storeFile(row.id, data));
  }
  const done = await runTask(
    row,
    "video",
    o.videoModel,
    prompt,
    task,
    async () => {
      const firstFrameUrl = row.source === "cinematic" ? await sendPicture(row.source_file!) : undefined;
      const req = { prompt, aspect: "16:9" as const, seconds: o.seconds, model: o.videoModel, firstFrameUrl };
      const route = kieRoute("video", o.videoModel, req);
      return { model: route.model, input: route.input(req) };
    },
    "Making the clip",
  );
  const file = path.join("media", `${row.id}-result`);
  await fetchResult(done, file);
  const kept = await storeFile(row.id, await fs.promises.readFile(mediaPath(file)));
  await fs.promises.rm(mediaPath(file), { force: true });
  return finish(row, kept);
}

/** the .glb in Seed3D's answer: the file itself, or a ZIP with it inside */
export async function glbIn(data: Buffer): Promise<Buffer> {
  if (isGlb(data)) return data;
  if (data.toString("latin1", 0, 2) !== "PK") throw new Error("Made (and charged), but Kie.ai didn't return a 3D model.");
  const zip = await JSZip.loadAsync(data);
  const entry = Object.values(zip.files).find((f) => !f.dir && /\.glb$/i.test(f.name));
  if (!entry) throw new Error("Made (and charged), but there was no .glb in Kie.ai's answer.");
  return entry.async("nodebuffer");
}

async function sendPicture(file: string) {
  const at = mediaPath(file);
  const head = await sniff(at);
  return uploadFile(at, head);
}
async function sniff(file: string) {
  const { mime } = await checkImage(await fs.promises.readFile(file));
  return mime;
}

async function fetchResult(info: TaskInfo, file: string) {
  if (!info.urls[0]) throw new Error("Kie.ai finished but returned no file.");
  await fs.promises.mkdir(STUDIO3D_DIR, { recursive: true });
  await download(info.urls[0], mediaPath(file));
}

async function finish(row: MediaRow, f: Awaited<ReturnType<typeof storeFile>>) {
  const spent = await one<{ spent: string }>(`SELECT spent FROM studio3d_media WHERE id = $1`, [row.id]);
  await updateMedia(row.id, { status: "done", stage: null, error: null, task_id: null, credits: spent?.spent ?? "0", kind: f.kind, file: f.file, mime: f.mime, bytes: f.bytes, size: f.size });
}

/** Start a Kie task (or go on with `taskId`) and wait for its result. What it cost is recorded either way. */
async function runTask(row: MediaRow, step: Step, label: string, prompt: string, taskId: string | null, request: () => Promise<{ model: string; input: Record<string, unknown> }>, stage: string): Promise<TaskInfo> {
  // spending is counted with the app's other pictures and clips (admin console, daily limits)
  const kind = step === "video" ? "video" : "image";
  const feature = step === "video" ? "videos" : "pictures";
  const record = (status: string, id: string | null, credits: number, error: string | null) =>
    exec(`INSERT INTO media_usage (kind, provider, model, task_id, status, credits, feature, user_id, service, error) VALUES ($1, 'kie', $2, $3, $4, $5, $6, $7, 'studio3d', $8)`, [kind, label, id, status, credits, feature, row.user_id, error]);
  let release = () => {};
  try {
    if (!taskId) {
      release = await withUsage({ userId: row.user_id, service: "studio3d" }, () => admitMedia(kind, prompt));
      const req = await request();
      try {
        taskId = await createTask(req.model, req.input);
      } catch (e) {
        if (e instanceof KieError) await record("failed", null, 0, e.message.slice(0, 500)).catch(() => undefined);
        throw e;
      }
      // stored first: from here on the task is paid for
      await updateMedia(row.id, { task_id: taskId, step, stage });
      const o = cleanOptions(row.options, row.source as Make);
      const cost = step === "model" ? MODEL_DETAILS.find((d) => d.id === o.detail)!.credits : (estimateMake(step === "image" ? "texture" : "video", o) ?? 0);
      await record("running", taskId, cost, null);
    }
    const started = Date.now();
    for (let misses = 0; ; ) {
      await new Promise((r) => setTimeout(r, POLL_MS[step]));
      let info: TaskInfo;
      try {
        info = await taskInfo(taskId);
        misses = 0;
      } catch (e) {
        if (++misses >= 8) throw e;
        continue;
      }
      if (info.state === "success" || info.state === "fail") {
        const ok = info.state === "success";
        await exec(`UPDATE media_usage SET credits = $2, status = $3, error = $4, elapsed_ms = (extract(epoch FROM now() - created_at) * 1000)::int WHERE task_id = $1 AND status = 'running'`, [taskId, info.credits, ok ? "success" : "failed", info.error?.slice(0, 500) ?? null]);
        await exec(`UPDATE studio3d_media SET spent = spent + $2 WHERE id = $1`, [row.id, info.credits]);
        if (!ok) throw new Error(`Kie.ai couldn't make it: ${info.error}`);
        return info;
      }
      if (Date.now() - started > GIVE_UP_MS[step]) {
        await exec(`UPDATE media_usage SET status = 'failed', error = 'took too long (the estimate is counted)' WHERE task_id = $1 AND status = 'running'`, [taskId]);
        throw new Error("Kie.ai took too long. It may still finish and be charged; check kie.ai/logs.");
      }
    }
  } finally {
    release();
  }
}
