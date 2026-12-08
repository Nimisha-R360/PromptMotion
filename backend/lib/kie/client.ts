import "server-only";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { exec, one } from "@/lib/db";

/**
 * kie.ai: one API key and one prepaid credit balance for every image, video and voice model
 * (docs.kie.ai). Generation is asynchronous: create a task, then ask for its state until it succeeds or fails.
 *
 *  - The key is kept on the server (app_settings `kie.apiKey`, or the KIE_API_KEY environment variable) and never
 *    sent to the browser.
 *  - Errors come back with HTTP 200 and an error `code` in the body; they are turned into plain sentences here.
 *  - Results are kept by kie.ai for 14 days and uploads for 24 hours, so everything is downloaded right away.
 */

const API = "https://api.kie.ai";
const UPLOAD_API = "https://kieai.redpandaai.co";
const KEY_SETTING = "kie.apiKey";
const TIMEOUT_MS = 30_000;
/** the largest file downloaded from kie.ai (a 1080p clip of 30 s is about 40 MB) */
const MAX_DOWNLOAD = 400 * 1024 * 1024;

export class KieError extends Error {
  constructor(
    /** kie.ai's error code (401 key, 402 credits, 429 busy …), or 0 when it couldn't be reached */
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

// ───────────── the key ─────────────

export async function kieKey(): Promise<{ key: string | null; source: "app" | "env" | null }> {
  const row = await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1`, [KEY_SETTING]);
  if (row?.value) return { key: row.value, source: "app" };
  const env = process.env.KIE_API_KEY?.trim();
  return env ? { key: env, source: "env" } : { key: null, source: null };
}

/** save the key ("" removes it) */
export async function saveKieKey(key: string) {
  if (key.trim())
    await exec(`INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [KEY_SETTING, key.trim()]);
  else await exec(`DELETE FROM app_settings WHERE key = $1`, [KEY_SETTING]);
}

async function requireKey(): Promise<string> {
  const { key } = await kieKey();
  if (!key) throw new KieError(401, "Add your kie.ai API key first (AI films → kie.ai settings).");
  return key;
}

// ───────────── requests ─────────────

function explain(code: number, msg: string): string {
  if (code === 401) return "kie.ai refused the API key. Check it in the kie.ai settings.";
  if (code === 402) return "The kie.ai balance is too low for this. Top up at kie.ai (the whole team shares this balance).";
  if (code === 429) return "kie.ai is busy (too many requests at once). Try again in a few seconds.";
  if (code === 455 || /maintenance/i.test(msg)) return "kie.ai is under maintenance. Try again later.";
  return `kie.ai: ${msg || `error ${code}`}`;
}

function unreachable(e: unknown): KieError {
  const cause = (e as { cause?: { code?: string } }).cause?.code ?? "";
  if ((e as Error).name === "TimeoutError") return new KieError(0, "kie.ai didn't answer in time. Try again.");
  if (/CERT|SIGNATURE|SELF_SIGNED/.test(cause)) return new KieError(0, "Your network's firewall blocked kie.ai (it re-signs the connection). Ask IT to allow api.kie.ai and kieai.redpandaai.co, or use another network.");
  return new KieError(0, "Can't reach kie.ai. Check the internet connection and try again.");
}

async function call<T>(url: string, init: RequestInit & { key?: string } = {}): Promise<T> {
  const key = init.key ?? (await requireKey());
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { authorization: `Bearer ${key}`, ...(init.body && typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...init.headers }, signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw unreachable(e);
  }
  const body = (await res.json().catch(() => null)) as { code?: number; msg?: string; data?: T } | null;
  if (!body) throw new KieError(res.status, explain(res.status, `unexpected answer (HTTP ${res.status})`));
  const code = body.code ?? res.status;
  if (code !== 200) throw new KieError(code, explain(code, body.msg ?? ""));
  return body.data as T;
}

/** the account's credits left (a free request; also how a new key is checked) */
export async function kieCredits(key?: string): Promise<number> {
  const data = await call<number>(`${API}/api/v1/chat/credit`, { key });
  return Number(data) || 0;
}

/** start a generation task; returns its id */
export async function createTask(model: string, input: Record<string, unknown>): Promise<string> {
  const data = await call<{ taskId?: string }>(`${API}/api/v1/jobs/createTask`, { method: "POST", body: JSON.stringify({ model, input }) });
  if (!data?.taskId) throw new KieError(500, "kie.ai didn't start the task (no task id).");
  return data.taskId;
}

export type TaskState = "waiting" | "queuing" | "generating" | "success" | "fail";
export interface TaskInfo {
  state: TaskState;
  /** result files (images, videos, audio) */
  urls: string[];
  /** what the task cost (0 for a failed one) */
  credits: number;
  error: string | null;
  progress: number | null;
}

export async function taskInfo(taskId: string): Promise<TaskInfo> {
  const d = await call<{ state?: string; resultJson?: string | null; failMsg?: string | null; failCode?: string | null; creditsConsumed?: number | null; progress?: number | null }>(
    `${API}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,
  );
  const state = (["waiting", "queuing", "generating", "success", "fail"].includes(d?.state ?? "") ? d!.state : "waiting") as TaskState;
  let urls: string[] = [];
  if (d?.resultJson) {
    try {
      const r = JSON.parse(d.resultJson) as { resultUrls?: string[]; data?: { result_urls?: string[] } };
      urls = r.resultUrls ?? r.data?.result_urls ?? [];
    } catch {
      /* no result yet */
    }
  }
  return {
    state,
    urls: urls.filter((u) => typeof u === "string" && /^https:\/\//.test(u)),
    credits: Number(d?.creditsConsumed) || 0,
    error: state === "fail" ? d?.failMsg || (d?.failCode ? `error ${d.failCode}` : "the model couldn't make it") : null,
    progress: typeof d?.progress === "number" ? d.progress : null,
  };
}

/**
 * Put a local file on kie.ai's file host (free; deleted after 24 hours) so a model can read it, e.g. a character's
 * picture as a reference or a shot's first frame. Returns its address.
 */
export async function uploadFile(file: string, mime: string): Promise<string> {
  const form = new FormData();
  form.append("file", await fs.openAsBlob(file, { type: mime }), path.basename(file));
  form.append("uploadPath", "prompt-motion");
  form.append("fileName", path.basename(file));
  const data = await call<{ downloadUrl?: string }>(`${UPLOAD_API}/api/file-stream-upload`, { method: "POST", body: form, signal: AbortSignal.timeout(120_000) });
  if (!data?.downloadUrl) throw new KieError(500, "kie.ai didn't return the uploaded file's address.");
  return data.downloadUrl;
}

/** download a result file to `dest`; returns its type */
export async function download(url: string, dest: string): Promise<{ mime: string; bytes: number }> {
  const get = async (u: string) => {
    try {
      return await fetch(u, { signal: AbortSignal.timeout(300_000) });
    } catch (e) {
      throw unreachable(e);
    }
  };
  let res = await get(url);
  // some result links must first be turned into a temporary download link
  if (!res.ok) {
    const link = await call<string>(`${API}/api/v1/common/download-url`, { method: "POST", body: JSON.stringify({ url }) }).catch(() => null);
    if (link) res = await get(link);
  }
  if (!res.ok || !res.body) throw new KieError(res.status, `Couldn't download the result from kie.ai (HTTP ${res.status}).`);
  const size = Number(res.headers.get("content-length") ?? 0);
  if (size > MAX_DOWNLOAD) throw new KieError(413, "The result file is unexpectedly large; it wasn't downloaded.");
  const part = `${dest}.part`;
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  let bytes = 0;
  try {
    await pipeline(
      Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
      async function* (chunks) {
        for await (const c of chunks as AsyncIterable<Buffer>) {
          bytes += c.length;
          if (bytes > MAX_DOWNLOAD) throw new KieError(413, "The result file is unexpectedly large; it wasn't downloaded.");
          yield c;
        }
      },
      fs.createWriteStream(part),
    );
    await fs.promises.rename(part, dest);
  } catch (e) {
    await fs.promises.rm(part, { force: true });
    throw e;
  }
  return { mime: (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(), bytes };
}
