import "server-only";
import { exec, one } from "@backend/lib/db";
import { creditLimitReason } from "@backend/lib/admin/credits";
import { currentSignal } from "@agents/cancel";
import { usageContext } from "@agents/usage";
import { voiceRequest } from "@backend/lib/film/requests";
import { elevenCredits } from "@backend/lib/voice/voices";
import { download, env, GenerationError, pause, type AspectRatio, type MediaKind, type MediaRequest, type MediaResult, type ProgressFn } from "./common";

/**
 * Kie.ai (https://docs.kie.ai): one gateway and one API key for every image and video model.
 *   POST /api/v1/jobs/createTask { model, input } → taskId
 *   GET  /api/v1/jobs/recordInfo?taskId= → state waiting · queuing · generating · success · fail, resultJson.resultUrls
 * Kie reports errors in the body's `code` (HTTP is usually 200). Generated files are kept by Kie for 14 days, so the
 * result is downloaded and saved as a project asset at once.
 *
 * Key: the one saved in the admin console (app_settings `media.key.kie`), else KIE_API_KEY from the environment.
 * Every generation is recorded in media_usage (with the credits Kie reports) for the admin console, and the admin's
 * credit limits are checked before a task starts.
 */

const BASE = () => env("KIE_BASE_URL", "https://api.kie.ai").replace(/\/+$/, "");
const MAX_BYTES: Record<MediaKind, number> = { image: 40e6, video: 400e6 };
/** how long a take may take before we give up (Kie's own limit is ~10 min without a result) */
const TIMEOUT_MS: Record<MediaKind, number> = { image: 5 * 60_000, video: 20 * 60_000 };

type Input = Record<string, unknown>;
interface Route {
  /** Kie's model id */
  model: string;
  input: (req: MediaRequest) => Input;
}

const pickAspect = (a: AspectRatio | undefined, allowed: readonly string[], fallback = "16:9") => (a && allowed.includes(a) ? a : fallback);
/** the nearest allowed length to what was asked */
const nearest = (want: number | undefined, allowed: number[], d: number) => (want ? allowed.reduce((b, v) => (Math.abs(v - want) < Math.abs(b - want) ? v : b)) : d);
const clamp = (want: number | undefined, min: number, max: number, d: number) => Math.min(max, Math.max(min, Math.round(want ?? d)));

const NB_ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const KLING_ASPECTS = ["16:9", "9:16", "1:1", "21:9", "4:3", "3:4"];

/** The app's model ids (backend/lib/media-models.ts) → Kie models, text-to-image / text-to-video. */
const ROUTES: Record<MediaKind, Record<string, Route>> = {
  image: {
    "kling-4.0": {
      model: "kling-4-0/image",
      input: (r) => ({ prompt: r.prompt, aspect_ratio: pickAspect(r.aspect, ["9:16", "2:3", "3:4", "1:1", "4:3", "3:2", "16:9", "21:9"]), resolution: "2k", mode: "default", count: 1 }),
    },
    // image edit / follow a picture: the source picture(s) go in image_input (image_urls on the Lite model)
    "nano-banana-2.1": {
      model: "nano-banana-2-1",
      input: (r) => ({ prompt: r.prompt, ...(r.imageUrls?.length ? { image_input: r.imageUrls.slice(0, 8) } : {}), aspect_ratio: pickAspect(r.aspect, NB_ASPECTS), resolution: "1K", output_format: "png" }),
    },
    "nano-banana-2": {
      model: "nano-banana-2",
      input: (r) => ({ prompt: r.prompt, ...(r.imageUrls?.length ? { image_input: r.imageUrls.slice(0, 8) } : {}), aspect_ratio: pickAspect(r.aspect, NB_ASPECTS), resolution: "1K", output_format: "png" }),
    },
    "nano-banana-2-lite": {
      model: "nano-banana-2-lite",
      input: (r) => ({ prompt: r.prompt, ...(r.imageUrls?.length ? { image_urls: r.imageUrls.slice(0, 8) } : {}), aspect_ratio: pickAspect(r.aspect, NB_ASPECTS) }),
    },
  },
  video: {
    "kling-4.0": {
      model: "kling-4.0/reference-to-video",
      input: (r) => ({ prompt: r.prompt, duration: clamp(r.seconds, 3, 30, 5), resolution: "720p", aspect_ratio: pickAspect(r.aspect, KLING_ASPECTS) }),
    },
    "kling-4.0-flash": {
      model: "kling-4.0/flash-keyframe-to-video",
      input: (r) => ({ prompt: r.prompt, duration: clamp(r.seconds, 3, 20, 5), resolution: "720p", aspect_ratio: pickAspect(r.aspect, KLING_ASPECTS) }),
    },
    "veo-3.1": {
      model: "veo-3-1",
      input: (r) => ({
        prompt: r.prompt,
        // Kie.ai turned the Fast (veo3_fast) and Quality (veo3) tiers off: every tier runs on Lite (veo3_lite)
        model: "veo3_lite",
        // frames mode: the first (and optional last) frame, as on the film page (backend/lib/film/requests.ts)
        ...(r.firstFrameUrl
          ? { generation_type: "FIRST_AND_LAST_FRAMES_2_VIDEO", image_urls: [r.firstFrameUrl, ...(r.lastFrameUrl ? [r.lastFrameUrl] : [])] }
          : { generation_type: "TEXT_2_VIDEO" }),
        aspect_ratio: pickAspect(r.aspect, ["16:9", "9:16"]),
        resolution: "720p",
        duration: nearest(r.seconds, [4, 6, 8], 8),
      }),
    },
    "gemini-omni-1.2-flash": {
      model: "google/gemini-omni-flash-1-2",
      input: (r) => ({ prompt: r.prompt, duration: clamp(r.seconds, 3, 15, 6), aspect_ratio: pickAspect(r.aspect, ["16:9", "9:16"]), resolution: "720p", ...(r.firstFrameUrl ? { first_frame_url: r.firstFrameUrl } : {}) }),
    },
  },
};

/** Frames mode (a first frame given) on the models whose text route can't take one: their keyframe routes. */
const FRAME_ROUTES: Record<string, Route> = {
  "kling-4.0": {
    model: "kling-4.0/keyframe-to-video",
    input: (r) => ({ prompt: r.prompt, duration: clamp(r.seconds, 3, 30, 5), resolution: "720p", aspect_ratio: pickAspect(r.aspect, KLING_ASPECTS), first_frame_url: r.firstFrameUrl }),
  },
  "kling-4.0-flash": {
    model: "kling-4.0/flash-keyframe-to-video",
    input: (r) => ({ prompt: r.prompt, duration: clamp(r.seconds, 3, 20, 5), resolution: "720p", aspect_ratio: pickAspect(r.aspect, KLING_ASPECTS), first_frame_url: r.firstFrameUrl }),
  },
};

/** app models Kie has no text-to-image / text-to-video model for: say so instead of sending a request that fails */
const NOT_ON_KIE: Record<MediaKind, Record<string, string>> = {
  image: {
    "elevenlabs-v4": "ElevenLabs V4 is a text-to-speech model on Kie.ai: it can't make images.",
    "veo-3.1": "Veo 3.1 makes videos only: pick an image model such as Nano Banana 2.1.",
    "veo-3": "Veo 3 makes videos only: pick an image model such as Nano Banana 2.1.",
    "gemini-omni-1.2-flash": "Gemini Omni 1.2 Flash makes videos only on Kie.ai: pick an image model such as Nano Banana 2.1.",
    "kling-4.0-flash": "Kling 4.0 Flash makes videos only on Kie.ai: pick Kling 4.0 for images.",
  },
  video: {
    "elevenlabs-v4": "ElevenLabs V4 is a text-to-speech model on Kie.ai: it can't make videos.",
    "veo-3": "Veo 3 has been replaced by Veo 3.1 on Kie.ai: pick Veo 3.1.",
  },
};

/**
 * The Kie request for a model: a known app model, or (for models added in the admin console) the id used as Kie's own
 * model id with the common inputs.
 */
export function kieRoute(kind: MediaKind, modelId: string, req?: Pick<MediaRequest, "firstFrameUrl">): Route {
  if (kind === "video" && req?.firstFrameUrl && FRAME_ROUTES[modelId]) return FRAME_ROUTES[modelId];
  const known = ROUTES[kind][modelId];
  if (known) return known;
  const why = NOT_ON_KIE[kind][modelId];
  if (why) throw new GenerationError(why);
  return {
    model: modelId,
    input: (r) => ({ prompt: r.prompt, aspect_ratio: r.aspect ?? "16:9", ...(kind === "video" && r.seconds ? { duration: Math.round(r.seconds) } : {}) }),
  };
}

let keyCache: { at: number; key: string } | null = null;
/** the admin console's Kie key, else KIE_API_KEY (re-read every 10 s, so a new key applies without a restart) */
export async function kieKey(): Promise<string> {
  if (keyCache && Date.now() - keyCache.at < 10_000) return keyCache.key;
  let saved = "";
  try {
    saved = (await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = 'media.key.kie'`))?.value?.trim() ?? "";
  } catch {
    // no database: the environment's key still works
  }
  const key = saved || process.env.KIE_API_KEY?.trim() || "";
  keyCache = { at: Date.now(), key };
  return key;
}

/** A problem with Kie.ai as a whole (unreachable, rate limit, maintenance): another model wouldn't do any better. */
class KieGatewayError extends GenerationError {}

/** Kie's body codes → a message for the user; `retryable` when the same request may work later */
function kieError(code: number, msg: string | undefined): GenerationError {
  const detail = msg?.trim() ? `: ${msg.trim()}` : "";
  switch (code) {
    case 401:
      return new GenerationError("Kie.ai rejected the API key. Check KIE_API_KEY or the key in the admin console.");
    case 402:
      return new GenerationError("The Kie.ai account is out of credits. Top it up at kie.ai to keep generating.");
    case 400:
    case 422:
      return new GenerationError(`Kie.ai didn't accept the request${detail}`);
    case 429:
      return new KieGatewayError("Kie.ai is rate-limiting requests right now.", true);
    case 433:
      return new GenerationError("This Kie.ai key has reached its usage limit.");
    case 455:
      return new KieGatewayError("Kie.ai is under maintenance. Try again shortly.", true);
    case 505:
      return new GenerationError(`This model is turned off on Kie.ai${detail}`);
    case 501:
      return new GenerationError(`Kie.ai couldn't generate it${detail}`, true);
    default:
      return new GenerationError(`Kie.ai error ${code}${detail}`, code >= 500);
  }
}

async function call<T>(key: string, path: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE()}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
  } catch {
    if (signal?.aborted) throw new GenerationError("Stopped.");
    throw new KieGatewayError("Can't reach Kie.ai.", true);
  }
  const body = (await res.json().catch(() => null)) as { code?: number; msg?: string; data?: T } | null;
  const code = body?.code ?? res.status;
  if (!res.ok || code !== 200) throw kieError(code === 200 ? res.status : code, body?.msg);
  return body!.data as T;
}

interface TaskInfo {
  state?: "waiting" | "queuing" | "generating" | "success" | "fail";
  resultJson?: string | null;
  failCode?: string | null;
  failMsg?: string | null;
  progress?: number;
  creditsConsumed?: number | null;
}

/** the first result URL, wherever this model puts it (resultUrls; Veo 3.1 also documents data.result_urls / origin_urls) */
function resultUrl(json: string | null | undefined): string | null {
  if (!json) return null;
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(json);
  } catch {
    return null;
  }
  const data = (r.data ?? {}) as Record<string, unknown>;
  for (const list of [r.resultUrls, data.result_urls, data.resultUrls, data.origin_urls, r.originUrls])
    if (Array.isArray(list) && typeof list[0] === "string") return list[0];
  return typeof r.resultUrl === "string" ? r.resultUrl : null;
}

/** an MP4 / MOV's length from its movie header (mvhd), in seconds */
export function mp4Seconds(b: Buffer): number | undefined {
  const at = b.indexOf("mvhd", 0, "latin1");
  if (at < 4) return undefined;
  const v = b[at + 4];
  const ts = v === 1 ? b.readUInt32BE(at + 24) : b.readUInt32BE(at + 16);
  const dur = v === 1 ? Number(b.readBigUInt64BE(at + 28)) : b.readUInt32BE(at + 20);
  return ts > 0 && dur > 0 ? dur / ts : undefined;
}

const STAGE: Record<string, string> = { waiting: "queued", queuing: "queued", generating: "generating" };

/**
 * Video models with a stand-in for when Kie can't run them: Kie's Veo 3.1 has been failing tasks on its side
 * ("Internal Error, Please try again later", no credits charged; see agents/tests/kie-live.test.ts).
 */
const VIDEO_FALLBACK: Record<string, string> = { "veo-3.1": "kling-4.0-flash" };
/** after a model fails this way, go straight to its fallback for a while instead of waiting ~1 min for it to fail again */
const OUTAGE_MS = 10 * 60_000;
const outageUntil = new Map<string, number>();

/** the model's own failure on Kie's side (task failed, timed out): its fallback may work */
const fallsBack = (e: unknown, signal: AbortSignal | undefined) =>
  e instanceof GenerationError && e.retryable && !(e instanceof KieGatewayError) && !signal?.aborted;

/**
 * Generate one image or clip on Kie.ai. A video model with a fallback (VIDEO_FALLBACK) that fails on Kie's side is
 * replaced by the fallback for this clip and for the next OUTAGE_MS; the result says so in `fallbackFrom`.
 */
export async function kieGenerate(kind: MediaKind, modelId: string, req: MediaRequest, onProgress?: ProgressFn): Promise<MediaResult> {
  const fallback = kind === "video" ? VIDEO_FALLBACK[modelId] : undefined;
  if (!fallback) return generateOnce(kind, modelId, req, onProgress);
  const viaFallback = async () => ({ ...(await generateOnce(kind, fallback, { ...req, model: fallback }, onProgress)), fallbackFrom: modelId });
  if ((outageUntil.get(modelId) ?? 0) > Date.now()) return viaFallback();
  try {
    return await generateOnce(kind, modelId, req, onProgress);
  } catch (e) {
    if (!fallsBack(e, currentSignal())) throw e;
    outageUntil.set(modelId, Date.now() + OUTAGE_MS);
    console.warn(`[kie] ${modelId} failed (${(e as Error).message}): using ${fallback} for the next ${OUTAGE_MS / 60_000} minutes`);
    try {
      return await viaFallback();
    } catch (e2) {
      if (!(e2 instanceof GenerationError)) throw e2;
      throw new GenerationError(`${(e as Error).message} The fallback model ${fallback} failed too: ${e2.message}`, e2.retryable);
    }
  }
}

/** for tests: forget the models marked as failing */
export function resetKieOutages() {
  outageUntil.clear();
}

async function generateOnce(kind: MediaKind, modelId: string, req: MediaRequest, onProgress?: ProgressFn): Promise<MediaResult> {
  const key = await kieKey();
  if (!key) throw new GenerationError(`${kind === "image" ? "Image" : "Video"} generation needs a Kie.ai API key: set KIE_API_KEY or add it in the admin console.`);
  const route = kieRoute(kind, modelId, req);
  // the admin console's credit limits (the cost isn't known ahead, so a limit that is used up stops it); the person is
  // the one the call is made for, else the project's owner
  const ctx = usageContext();
  const userId =
    ctx?.userId ?? (ctx?.projectId ? ((await one<{ user_id: string | null }>(`SELECT user_id FROM projects WHERE id = $1`, [ctx.projectId]))?.user_id ?? null) : null);
  const overLimit = await creditLimitReason({ userId, estimate: 0 });
  if (overLimit) throw new GenerationError(overLimit);
  const signal = currentSignal();
  const started = Date.now();
  const run = { taskId: null as string | null, credits: 0 };
  try {
    const result = await runTask(kind, modelId, route, key, req, signal, started, run, onProgress);
    void recordMedia({ kind, model: modelId, taskId: run.taskId, status: "success", credits: run.credits, seconds: result.seconds, elapsedMs: result.elapsedMs });
    // what kie.ai charged (0 when it didn't say): the take records it as its real cost
    return run.credits > 0 ? { ...result, credits: run.credits } : result;
  } catch (e) {
    void recordMedia({
      kind,
      model: modelId,
      taskId: run.taskId,
      status: signal?.aborted ? "cancelled" : "failed",
      credits: run.credits,
      elapsedMs: Date.now() - started,
      error: (e as Error).message,
    });
    throw e;
  }
}

async function runTask(
  kind: MediaKind,
  modelId: string,
  route: Route,
  key: string,
  req: MediaRequest,
  signal: AbortSignal | undefined,
  started: number,
  run: { taskId: string | null; credits: number },
  onProgress?: ProgressFn,
): Promise<MediaResult> {
  const { taskId } = await call<{ taskId: string }>(key, "/api/v1/jobs/createTask", { method: "POST", body: JSON.stringify({ model: route.model, input: route.input(req) }) }, signal);
  run.taskId = taskId;
  onProgress?.({ stage: "queued", elapsedMs: Date.now() - started });

  let url: string | null = null;
  for (let wait = 2_000; !url; wait = Math.min(wait + 1_000, kind === "image" ? 4_000 : 8_000)) {
    await pause(wait, signal);
    if (signal?.aborted) throw new GenerationError("Stopped.");
    if (Date.now() - started > TIMEOUT_MS[kind]) throw new GenerationError(`Kie.ai took more than ${TIMEOUT_MS[kind] / 60_000} minutes: try again.`, true);
    let info: TaskInfo;
    try {
      info = await call<TaskInfo>(key, `/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, { method: "GET" }, signal);
    } catch (e) {
      if (e instanceof GenerationError && e.retryable) continue; // a hiccup while polling: keep waiting for the task
      throw e;
    }
    if (typeof info.creditsConsumed === "number") run.credits = info.creditsConsumed;
    if (info.state === "fail") throw kieError(Number(info.failCode) || 501, info.failMsg ?? undefined);
    if (info.state === "success") {
      url = resultUrl(info.resultJson);
      if (!url) throw new GenerationError("Kie.ai finished but returned no file.", true);
      break;
    }
    onProgress?.({ stage: STAGE[info.state ?? ""] ?? "generating", percent: typeof info.progress === "number" ? info.progress : null, elapsedMs: Date.now() - started });
  }

  onProgress?.({ stage: "downloading", elapsedMs: Date.now() - started });
  const file = await download(url, MAX_BYTES[kind], signal);
  const input = route.input(req);
  return {
    kind,
    data: file.data,
    mime: file.mime,
    provider: "Kie.ai",
    model: modelId,
    seconds: kind === "video" ? (mp4Seconds(file.data) ?? (typeof input.duration === "number" ? input.duration : undefined)) : undefined,
    elapsedMs: Date.now() - started,
  };
}

/** a voice is a few seconds of MP3 (an ElevenLabs minute at 128 kbps is about 1 MB) */
const MAX_SPEECH_BYTES = 20e6;
const SPEECH_TIMEOUT_MS = 3 * 60_000;
/** the app's model id for ElevenLabs V4 (lib/media-models.ts), as the admin console lists it */
export const SPEECH_MODEL = "elevenlabs-v4";

/**
 * Read `text` with an ElevenLabs V4 voice on Kie.ai (the same request films use, film/requests.ts voiceRequest): MP3
 * bytes and what Kie charged. The admin's credit limits are checked first (with what the text will cost); every attempt
 * is recorded in media_usage as audio. A busy Kie (429) is asked again twice; anything else throws a GenerationError.
 */
export async function kieSpeech(text: string, voice: string): Promise<{ data: Buffer; credits: number }> {
  const key = await kieKey();
  if (!key) throw new GenerationError("There's no Kie.ai API key: an admin can add it in the admin console, under API keys.");
  const ctx = usageContext();
  const userId =
    ctx?.userId ?? (ctx?.projectId ? ((await one<{ user_id: string | null }>(`SELECT user_id FROM projects WHERE id = $1`, [ctx.projectId]))?.user_id ?? null) : null);
  const overLimit = await creditLimitReason({ userId, estimate: elevenCredits(text) });
  if (overLimit) throw new GenerationError(overLimit);
  const signal = currentSignal();
  const started = Date.now();
  const run = { taskId: null as string | null, credits: 0 };
  const req = voiceRequest(text, voice);
  try {
    for (let tries = 0; !run.taskId; tries++) {
      try {
        run.taskId = (await call<{ taskId: string }>(key, "/api/v1/jobs/createTask", { method: "POST", body: JSON.stringify(req) }, signal)).taskId;
      } catch (e) {
        if (!(e instanceof KieGatewayError) || tries >= 2 || signal?.aborted) throw e;
        await pause(2_000 * (tries + 1), signal);
      }
    }
    let url: string | null = null;
    for (let wait = 1_500; !url; wait = Math.min(wait + 500, 3_000)) {
      await pause(wait, signal);
      if (signal?.aborted) throw new GenerationError("Stopped.");
      if (Date.now() - started > SPEECH_TIMEOUT_MS) throw new GenerationError(`Kie.ai took more than ${SPEECH_TIMEOUT_MS / 60_000} minutes.`, true);
      let info: TaskInfo;
      try {
        info = await call<TaskInfo>(key, `/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(run.taskId)}`, { method: "GET" }, signal);
      } catch (e) {
        if (e instanceof GenerationError && e.retryable) continue;
        throw e;
      }
      if (typeof info.creditsConsumed === "number") run.credits = info.creditsConsumed;
      if (info.state === "fail") throw kieError(Number(info.failCode) || 501, info.failMsg ?? undefined);
      if (info.state === "success") {
        url = resultUrl(info.resultJson);
        if (!url) throw new GenerationError("Kie.ai finished but returned no file.", true);
      }
    }
    const file = await download(url, MAX_SPEECH_BYTES, signal);
    void recordMedia({ kind: "audio", model: SPEECH_MODEL, taskId: run.taskId, status: "success", credits: run.credits, elapsedMs: Date.now() - started });
    return { data: file.data, credits: run.credits };
  } catch (e) {
    void recordMedia({
      kind: "audio",
      model: SPEECH_MODEL,
      taskId: run.taskId,
      status: signal?.aborted ? "cancelled" : "failed",
      credits: run.credits,
      elapsedMs: Date.now() - started,
      error: (e as Error).message,
    });
    throw e;
  }
}

/** Record one generation for the admin console (never fails the generation itself). */
async function recordMedia(r: { kind: MediaKind | "audio"; model: string; taskId: string | null; status: "success" | "failed" | "cancelled"; credits: number; seconds?: number; elapsedMs: number; error?: string }) {
  try {
    const ctx = usageContext();
    const projectId = ctx?.projectId ?? null;
    await exec(
      `INSERT INTO media_usage (kind, provider, model, task_id, status, credits, seconds, elapsed_ms, error, project_id, user_id, service, agent)
       VALUES ($1, 'kie', $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::text, (SELECT user_id FROM projects WHERE id = $9)), $11, $12)`,
      [r.kind, r.model, r.taskId, r.status, r.credits, r.seconds ?? null, Math.round(r.elapsedMs), r.error?.slice(0, 500) ?? null, projectId, ctx?.userId ?? null, ctx?.service ?? null, ctx?.agent ?? null],
    );
  } catch (e) {
    console.warn("[kie] couldn't record usage:", (e as Error).message);
  }
}

let creditCache: { at: number; value: { credits: number | null; error?: string } } | null = null;
/** The Kie.ai account's credit balance (cached 30 s); null with a reason when it can't be read. */
export async function kieCredits(): Promise<{ credits: number | null; error?: string }> {
  if (creditCache && Date.now() - creditCache.at < 30_000) return creditCache.value;
  const key = await kieKey();
  let value: { credits: number | null; error?: string };
  if (!key) value = { credits: null, error: "No Kie.ai API key: set KIE_API_KEY or add it under API keys." };
  else
    try {
      const n = await call<number>(key, "/api/v1/chat/credit", { method: "GET" });
      value = { credits: Number(n) };
    } catch (e) {
      value = { credits: null, error: (e as Error).message };
    }
  creditCache = { at: Date.now(), value };
  return value;
}
