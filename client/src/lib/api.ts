import type { Mp4Job } from "@backend/lib/mp4/job";
import type { BinItem, OutputMode, Project, ProjectSummary, SlideTextPatch } from "@backend/lib/types";
import type { MediaModels } from "@backend/lib/media-models";
import type { StartOptions } from "@backend/lib/start-options";
import type { VoiceSettings } from "@backend/lib/voice/voices";
import type { ComponentMeta, FrameworkInfo, Primitive } from "@backend/runtime/registry";
import type { Theme } from "@backend/runtime/themes";
import type { UsageSummary } from "@backend/lib/usage-types";
import { authToken, claimProject, ownedProjectIds, projectIdsOfAnyAccount } from "@/lib/auth";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** Shown instead of the browser's bare "Failed to fetch" when the backend can't be reached. */
const OFFLINE_MESSAGE = "Can't reach the Prompt Motion server. Make sure the backend is running (npm run dev), then try again.";
const offline = () => new ApiError(0, "offline", OFFLINE_MESSAGE);
const isAbort = (e: unknown) => (e as Error)?.name === "AbortError";

/**
 * fetch that turns a refused / dropped connection into a readable ApiError (aborts pass through untouched). Carries the
 * signed-in user's session, so the server knows whose projects and usage it is.
 */
export async function request(input: string, init?: RequestInit): Promise<Response> {
  const token = authToken();
  const headers = new Headers(init?.headers);
  if (token && !headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
  try {
    return await fetch(input, { ...init, headers });
  } catch (e) {
    if (isAbort(e)) throw e;
    throw offline();
  }
}

export async function json<T>(res: Response): Promise<T> {
  if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
  const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  // the Vite dev proxy answers an empty 502 when the backend isn't running
  if (res.status === 502 && !body) throw offline();
  throw new ApiError(res.status, body?.error?.code ?? "error", body?.error?.message ?? `Request failed (${res.status})`);
}

const post = (url: string, body?: unknown) =>
  request(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export type LlmPhase =
  | "warming"
  | "thinking"
  | "planning"
  | "revising"
  | "designing"
  | "redesigning"
  | "editing"
  | "applying"
  | "theming"
  | "splitting"
  | "answering"
  | "validating"
  | "narrating"
  | "recording"
  | "generating"
  | "waiting";
export interface LlmStatus {
  online: boolean;
  model: string | null;
  url: string;
  /** design guide already in the model's prompt cache */
  warm: boolean;
  /** what the model is doing right now (any tab / project) */
  activity: { projectId: string | null; phase: LlmPhase; label: string; startedAt: number } | null;
  /** which model the agents run on */
  provider?: LlmProvider;
  /** why the cloud provider can't be used (bad key, no credits, unknown model) */
  error?: string | null;
}

export type LlmProvider = "local" | "anthropic" | "openai" | "groq";
/** how hard the cloud model thinks (the chat box's Effort); null = not chosen */
export type LlmEffort = "low" | "medium" | "high";
export interface LlmSettings {
  provider: LlmProvider;
  effort: LlmEffort | null;
  anthropicModel: string;
  openaiModel: string;
  groqModel: string;
  hasAnthropicKey: boolean;
  hasOpenaiKey: boolean;
  hasGroqKey: boolean;
}
export type LlmSettingsPatch = Partial<{ provider: LlmProvider; effort: LlmEffort; anthropicApiKey: string; anthropicModel: string; openaiApiKey: string; openaiModel: string; groqApiKey: string; groqModel: string }>;

export type StockProvider = "pixabay" | "pexels";
/** Stock background videos from Pixabay / Pexels (keys never come back to the browser). */
export interface StockSettings {
  /** the library in use has a key */
  hasKey: boolean;
  /** the library searches use (null: no key yet) */
  provider: StockProvider | null;
  /** which libraries have a key */
  keys: Record<StockProvider, boolean>;
  /** the key in use: saved in the app, or from an environment variable (can't be removed here) */
  keySource: "app" | "env" | null;
  /** new slides get the background video their outline asked for */
  auto: boolean;
}

export interface Registry {
  frameworks: FrameworkInfo[];
  components: ComponentMeta[];
  primitives: Primitive[];
  themes: Theme[];
  layouts: { id: string; description: string }[];
}

/** A long-running job on a project (agent turn, outline, slide design, voiceover) — see backend/lib/jobs.ts. */
export interface JobInfo {
  id: string;
  kind: "agent" | "outline" | "slide" | "voice";
  status: "running" | "done" | "failed" | "cancelled";
  label: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export const api = {
  /** the project's running (or latest) job: reconnect after a dropped stream or a reload */
  job: (id: string) => request(`/api/projects/${id}/job`, { cache: "no-store" }).then(json<{ job: JobInfo | null }>),
  /** Stop: cancel the running job on the server (not just this browser's stream) */
  cancelJob: (id: string) => post(`/api/projects/${id}/job/cancel`).then(json<{ cancelled: boolean }>),
  registry: () => request("/api/registry").then(json<Registry>),
  llm: () => request("/api/llm", { cache: "no-store" }).then(json<LlmStatus>),
  llmSettings: () => request("/api/llm/settings", { cache: "no-store" }).then(json<LlmSettings>),
  saveLlmSettings: (body: LlmSettingsPatch) =>
    request("/api/llm/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json<LlmSettings>),
  /** tokens used and money spent on the selected model, and what's left of the starting credit */
  usage: () => request("/api/llm/usage", { cache: "no-store" }).then(json<UsageSummary>),
  /** the account's balance right now (USD); spending is counted from this moment. null removes it */
  setCredit: (creditUsd: number | null) =>
    request("/api/llm/usage", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ creditUsd }) }).then(json<UsageSummary>),
  validateLlmKey: (body: { provider: Exclude<LlmProvider, "local">; apiKey?: string; model?: string }) =>
    post("/api/llm/validate", body).then(json<{ ok: boolean; error: string | null; reachable: boolean; model: string }>),
  /** the signed-in user's projects only (ownership is recorded client-side until SSO — see lib/auth.ts) */
  projects: () =>
    request("/api/projects", { cache: "no-store" })
      .then(json<{ data: ProjectSummary[] }>)
      .then((r) => {
        const mine = ownedProjectIds();
        return { ...r, data: r.data.filter((p) => mine.has(p.id)) };
      }),
  /** videos made before accounts existed (linked to no account): the signed-in user can add them to theirs */
  unclaimedProjects: () =>
    request("/api/projects", { cache: "no-store" })
      .then(json<{ data: ProjectSummary[] }>)
      .then((r) => {
        const taken = projectIdsOfAnyAccount();
        return r.data.filter((p) => !taken.has(p.id));
      }),
  project: (id: string) => request(`/api/projects/${id}`, { cache: "no-store" }).then(json<Project>),
  create: (prompt: string, options?: StartOptions) =>
    post("/api/projects", { prompt, options })
      .then(json<Project>)
      .then((p) => (claimProject(p.id), p)),
  upload: (files: File[], instructions?: string) => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    if (instructions) fd.append("instructions", instructions);
    return request("/api/uploads", { method: "POST", body: fd })
      .then(json<Project>)
      .then((p) => (claimProject(p.id), p));
  },
  /** attach images / video clips to a project (the agent places them on slides) */
  attachMedia: (id: string, files: File[]) => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    return request(`/api/projects/${id}/media`, { method: "POST", body: fd }).then(json<{ refs: string[]; project: Project }>);
  },
  patch: (id: string, body: { title?: string; theme?: string; mood?: string; voiceover?: Partial<VoiceSettings>; output?: OutputMode; mediaModels?: Partial<MediaModels> }) =>
    request(`/api/projects/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json<Project>),
  /** delete a video: it moves to the Bin (restorable for 30 days) */
  remove: (id: string) => request(`/api/projects/${id}`, { method: "DELETE" }).then(json<void>),
  /** the signed-in user's videos in the Bin, and how many days the Bin keeps them */
  bin: () =>
    request("/api/bin", { cache: "no-store" })
      .then(json<{ data: BinItem[]; days: number }>)
      .then((r) => {
        const mine = ownedProjectIds();
        return { ...r, data: r.data.filter((p) => mine.has(p.id)) };
      }),
  /** take a video out of the Bin */
  restoreFromBin: (id: string) => post(`/api/bin/${id}`).then(json<Project>),
  /** delete a video in the Bin for good */
  deleteForever: (id: string) => request(`/api/bin/${id}`, { method: "DELETE" }).then(json<void>),
  approveOutline: (id: string) => post(`/api/projects/${id}/outline/approve`).then(json<Project>),
  approveSlide: (id: string, index: number) => post(`/api/projects/${id}/slides/${index}/approve`).then(json<Project>),
  stockSettings: () => request("/api/stock/settings", { cache: "no-store" }).then(json<StockSettings>),
  /** `provider` + `apiKey` saves that library's key ("" removes it; a new key is checked first); `provider` alone switches library */
  saveStockSettings: (body: { provider?: StockProvider; apiKey?: string; auto?: boolean }) =>
    request("/api/stock/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json<StockSettings>),
  /** upload your own video as a slide's background (`duration`: seconds, as measured by the browser) */
  uploadBackdrop: (id: string, index: number, file: File, duration?: number) => {
    const fd = new FormData();
    fd.append("file", file);
    if (duration) fd.append("duration", String(duration));
    return request(`/api/projects/${id}/slides/${index}/backdrop`, { method: "PUT", body: fd }).then(json<Project>);
  },
  /** take the background video off a slide */
  removeBackdrop: (id: string, index: number) => request(`/api/projects/${id}/slides/${index}/backdrop`, { method: "DELETE" }).then(json<Project>),
  /** `removeComponent`: take a library component off the slide (what it replaced comes back) */
  patchSlide: (id: string, index: number, body: { text?: SlideTextPatch; animations?: Record<string, string>; removeComponent?: string; layout?: string; duration?: number; style?: string; card?: string | null }) =>
    request(`/api/projects/${id}/slides/${index}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json<Project>),
  /** timeline edits: reorder a slide (`to`: new 0-based position), duplicate it, remove it (answers a `restoreToken`), put a removed slide back, or add a new (not yet designed) slide after `after` */
  timeline: (
    id: string,
    body: { op: "move"; index: number; to: number } | { op: "duplicate" | "delete"; index: number } | { op: "restore"; index: number; token: string } | { op: "add"; after: number; prompt?: string },
  ) =>
    post(`/api/projects/${id}/timeline`, body).then(json<Project & { restoreToken?: string }>),
  /** Export → MP4: the project's recording (null: none yet), start one (draft: every designed slide), stop it */
  mp4Job: (id: string) => request(`/api/projects/${id}/export/mp4`, { cache: "no-store" }).then(json<{ job: Mp4Job | null }>),
  startMp4: (id: string, draft: boolean) => post(`/api/projects/${id}/export/mp4`, { draft }).then(json<{ job: Mp4Job }>),
  stopMp4: (id: string) => request(`/api/projects/${id}/export/mp4`, { method: "DELETE" }).then(json<{ stopped: boolean }>),
  /** the project's AI film (its shots are slides here; null: no AI shots yet) */
  projectFilm: (id: string) => request(`/api/projects/${id}/film`, { cache: "no-store" }).then(json<{ filmId: string | null }>),
  /** add an AI shot (a picture / clip made with the AI film tools) as a new slide after `after`; nothing is generated yet */
  addAiShot: (id: string, after: number, description: string) => post(`/api/projects/${id}/film`, { after, description }).then(json<Project>),
  /** which service makes images / video clips and whether it can run now (the chat's output selector) */
  generators: () => request("/api/generators", { cache: "no-store" }).then(json<GeneratorStatus>),
  /** what the Director agent remembers about a project */
  memory: (id: string) => request(`/api/projects/${id}/memory`, { cache: "no-store" }).then(json<ProjectMemory>),
  forgetMemory: (id: string, memoryId: string) => request(`/api/projects/${id}/memory/${memoryId}`, { method: "DELETE" }).then(json<void>),
  /** the signed-in user's reusable characters */
  characters: () =>
    request("/api/characters", { cache: "no-store" })
      .then(json<{ data: Character[] }>)
      .then((r) => r.data),
  createCharacter: (body: { name: string; description: string; image?: File }) => request("/api/characters", { method: "POST", body: characterForm(body) }).then(json<Character>),
  /** `image: null` removes the reference image */
  updateCharacter: (id: string, body: { name?: string; description?: string; image?: File | null }) =>
    request(`/api/characters/${encodeURIComponent(id)}`, { method: "PATCH", body: characterForm(body) }).then(json<Character>),
  deleteCharacter: (id: string) => request(`/api/characters/${encodeURIComponent(id)}`, { method: "DELETE" }).then(json<void>),
  /** step 1: the character agent writes the image prompt (from the description / template), streamed word by word */
  writeCharacterPrompt: (body: CharacterPromptInput, h: CharacterPromptHandlers, signal?: AbortSignal) => streamCharacterPrompt(body, h, signal),
  /** step 2: the image agent makes the takes from the prompt the user approved (`approved`) */
  generateCharacter: (body: CharacterGenerateInput, h: CharacterStreamHandlers, signal?: AbortSignal) => streamCharacterTakes(body, h, signal),
  /** keep one take: it becomes a new character */
  pickCharacterTake: (takeId: string, name?: string) =>
    post(`/api/characters/takes/${encodeURIComponent(takeId)}/pick`, name ? { name } : {}).then(json<{ characterId: string }>),
};

export interface CharacterPromptInput {
  /** the description; empty for a template click (the template decides the character) */
  prompt: string;
  format: "portrait" | "half-body" | "full-body" | "sheet";
  /** the template picked on the New character page */
  theme?: string;
  model?: string;
  /** template clicks: names already made from this template, so the agent makes a different character */
  avoid?: string[];
}

export interface CharacterGenerateInput extends CharacterPromptInput {
  count?: number;
  /** `prompt` is the image prompt the user read (and maybe edited): it is used as it is */
  approved?: boolean;
  /** the name the agent gave the character */
  name?: string;
}

export interface CharacterPromptHandlers {
  onStatus?: (text: string) => void;
  /** the next words of the prompt, as the agent sends them */
  onToken?: (text: string) => void;
}

/** A generated picture of the character, waiting to be picked (expires after a day). */
export interface CharacterTake {
  id: string;
  name: string;
  /** address of the picture */
  image: string;
  model: string;
}

export interface CharacterBatch {
  batchId: string;
  name: string;
  /** the prompt sent to the image model */
  prompt: string;
  via: "llm" | "rule" | "user";
  takes: CharacterTake[];
  /** takes that couldn't be made */
  failed: number;
}

export interface CharacterStreamHandlers {
  onStatus?: (text: string) => void;
  /** the prompt sent to the image model (before the pictures) */
  onPrompt?: (written: { prompt: string; name: string; via: "llm" | "rule" | "user" }) => void;
}

/** POST to a character SSE endpoint: every event goes to `on`; resolves with the `done` event's data. */
async function readCharacterStream<T>(url: string, body: unknown, on: (event: string, data: { text?: string }) => void, signal?: AbortSignal): Promise<T> {
  const res = await request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) await json(res);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let result: T | null = null;
  let error: string | null = null;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (e) {
      if (isAbort(e)) throw e;
      throw offline();
    }
    if (chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const event = raw.match(/^event: (.*)$/m)?.[1];
      const dataLine = raw.match(/^data: (.*)$/m)?.[1];
      if (!event || !dataLine) continue;
      const data = JSON.parse(dataLine);
      if (event === "done") result = data as T;
      else if (event === "error") error = data.message;
      else on(event, data);
    }
  }
  if (error) throw new ApiError(500, "generation_failed", error);
  if (!result) throw new ApiError(500, "generation_failed", "The stream ended unexpectedly");
  return result;
}

const streamCharacterPrompt = (body: CharacterPromptInput, h: CharacterPromptHandlers, signal?: AbortSignal) =>
  readCharacterStream<{ prompt: string; name: string; via: "llm" | "rule" }>(
    "/api/characters/prompt",
    body,
    (event, data) => {
      if (event === "status") h.onStatus?.(data.text ?? "");
      else if (event === "token") h.onToken?.(data.text ?? "");
    },
    signal,
  );

const streamCharacterTakes = (body: CharacterGenerateInput, h: CharacterStreamHandlers, signal?: AbortSignal) =>
  readCharacterStream<CharacterBatch>(
    "/api/characters/generate",
    body,
    (event, data) => {
      if (event === "status") h.onStatus?.(data.text ?? "");
      else if (event === "prompt") h.onPrompt?.(data as { prompt: string; name: string; via: "llm" | "rule" | "user" });
    },
    signal,
  );

/** A reusable character (backend/lib/characters.ts): name, look and reference image, kept in the user's character library. */
export interface Character {
  id: string;
  name: string;
  description: string;
  /** address of the reference image, or null when it has none yet */
  image: string | null;
  createdAt: string;
  updatedAt: string;
}

function characterForm(body: { name?: string; description?: string; image?: File | null }) {
  const fd = new FormData();
  if (body.name !== undefined) fd.append("name", body.name);
  if (body.description !== undefined) fd.append("description", body.description);
  if (body.image) fd.append("image", body.image);
  else if (body.image === null) fd.append("removeImage", "1");
  return fd;
}

export type GeneratorStatus = Record<"image" | "video", { provider: string; ready: boolean; hint?: string }>;

export interface MemoryItem {
  id: string;
  kind: "preference" | "constraint" | "decision" | "fact" | "avoid";
  key: string;
  content: string;
  confidence: number;
  source: "explicit" | "extracted" | "signal";
  updatedAt: string;
}
export interface ProjectMemory {
  memories: MemoryItem[];
  signals: { componentId: string; approved: number; rejected: number }[];
  summary: string;
}

/** images / video clips the chat can attach for the agent (other files are uploaded as a slide deck) */
export const MEDIA_EXT = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".mp4", ".m4v", ".webm", ".mov"];
export const isMediaFile = (f: File) => MEDIA_EXT.some((e) => f.name.toLowerCase().endsWith(e));
/** URL of an uploaded media file (`asset:<id>`) for thumbnails */
/** an MP4 recording of a project (backend/lib/mp4/export-job.ts) */
export type { Mp4Job } from "@backend/lib/mp4/job";
export const mp4DownloadUrl = (projectId: string) => `/api/projects/${projectId}/export/mp4?download=1`;

export const mediaUrl = (projectId: string, ref: string) => `/api/projects/${projectId}/media/${encodeURIComponent(ref.replace(/^asset:/, ""))}`;

export interface StreamHandlers {
  onStatus?: (text: string, phase?: string) => void;
  onProgress?: (tokens: number) => void;
  /** agent tool call started */
  onTool?: (name: string, args: unknown) => void;
}

/** POST to an SSE endpoint and resolve with the final project from the `done` event. */
export async function streamProject(url: string, body: unknown, h: StreamHandlers, signal?: AbortSignal): Promise<Project> {
  const res = await request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}), signal });
  if (!res.ok || !res.body) await json(res);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let result: Project | null = null;
  let error: string | null = null;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (e) {
      if (isAbort(e)) throw e;
      throw offline(); // the server stopped mid-run
    }
    const { value, done } = chunk;
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const event = raw.match(/^event: (.*)$/m)?.[1];
      const dataLine = raw.match(/^data: (.*)$/m)?.[1];
      if (!event || !dataLine) continue;
      const data = JSON.parse(dataLine);
      if (event === "status") h.onStatus?.(data.text, data.phase);
      else if (event === "progress") h.onProgress?.(data.tokens);
      else if (event === "tool") h.onTool?.(data.name, data.args);
      else if (event === "done") result = data as Project;
      else if (event === "error") error = data.message;
    }
  }
  if (error) throw new ApiError(500, "generation_failed", error);
  if (!result) throw new ApiError(500, "generation_failed", "The stream ended unexpectedly");
  return result;
}
