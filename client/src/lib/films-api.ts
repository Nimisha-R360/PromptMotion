import {
  styleOf,
  type Film,
  type FilmAspect,
  type FilmItemKind,
  type FilmKind,
  type FilmPictureChange,
  type FilmPlan,
  type FilmReady,
  type FilmSettings,
  type FilmStage,
  type FilmStyle,
  type FilmSummary,
  type FilmVideoChange,
  type FilmVideoFix,
} from "@backend/lib/film/types";
import { json, request } from "@/lib/api";

/** AI films and kie.ai (see backend/app/api/films and backend/app/api/kie) */

export interface KieStatus {
  hasKey: boolean;
  source: "app" | "env" | null;
  /** the balance right now (null: no key, or it couldn't be checked) */
  credits: number | null;
  error: string | null;
  spent: { total: number; last7days: number; pending: number; byStep: { step: string; credits: number; tasks: number }[] };
  /** the admin's warning level (null: no warning), and whether the balance is below it */
  lowBalance: number | null;
  low: boolean;
}

export interface StepEstimate {
  estimate: number;
  balance: number | null;
  jobs: { kind: FilmItemKind; target: string; credits: number; blocked?: string }[];
  /** a credit limit (set in the admin console) that would stop this, in words; null: none */
  limit: string | null;
  /** videos, when asked: whether each shot can work from its picture (the check before a video) */
  ready?: { target: string; ready: FilmReady }[];
}

export interface StepStarted {
  started: number;
  estimate: number;
  balance: number | null;
  skipped: { target: string; why: string }[];
  film: Film;
}

export interface FilmExportResult {
  seconds: number;
  bytes: number;
  shots: number;
  missing: string[];
  warnings: string[];
  url: string;
}

const send = (url: string, method: string, body?: unknown) =>
  request(url, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const filmsApi = {
  kie: () => request("/api/kie", { cache: "no-store" }).then(json<KieStatus>),

  list: () => request("/api/films", { cache: "no-store" }).then(json<FilmSummary[]>),
  /** "Improve": a short idea → a fuller request the person can edit (text AI, 1 or 2 cents; nothing is made) */
  improve: (v: { text: string; kind: FilmKind } & AiChoices) => send("/api/films/enhance", "POST", v).then(json<{ text: string }>),
  create: (v: { kind?: FilmKind; title: string; brief: string; style: FilmStyle; aspect?: FilmAspect; targetSeconds: number }) => send("/api/films", "POST", v).then(json<Film>),
  get: (id: string) => request(`/api/films/${id}`, { cache: "no-store" }).then(json<Film>),
  update: (id: string, patch: Partial<{ title: string; brief: string; style: FilmStyle; aspect: FilmAspect; settings: Partial<FilmSettings>; plan: FilmPlan | null; stage: FilmStage }>) =>
    send(`/api/films/${id}`, "PATCH", patch).then(json<Film>),
  remove: (id: string) => send(`/api/films/${id}`, "DELETE").then(json<void>),

  /** a message to the AI director: it writes or changes the plan (the app's text model, not kie.ai) */
  /** `fix`: "Fix it" on a shot's video (only the video is made again when its picture is right) */
  /** `picture`: the Change box on a picture (the director changes the shot; the picture is then edited) */
  /** `video`: the Change box on a video (the director changes the shot; the video is then made again from it) */
  chat: (id: string, message: string, signal?: AbortSignal, fix?: FilmVideoFix, picture?: FilmPictureChange, video?: FilmVideoChange) =>
    request(`/api/films/${id}/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, fix, picture, video }), signal }).then(json<Film>),
  /** `ready`: videos: also check each shot can work from its picture first (the vision model, no kie.ai credits) */
  estimate: (id: string, kind: FilmItemKind, targets: string[], ready?: boolean) =>
    send(`/api/films/${id}/generate`, "POST", { kind, targets, dryRun: true, ...(ready ? { ready } : {}) }).then(json<StepEstimate>),
  /**
   * `changes`: pictures to change instead of drawing them again, with what to change, by shot id (edit mode); for
   * videos, the person's words from the Change box (shown on the new video).
   * `matches`: the other shot each change copies from ("the same door as shot 1"), by shot id.
   */
  generate: (id: string, kind: FilmItemKind, targets: string[], changes?: Record<string, string>, matches?: Record<string, string>) =>
    send(`/api/films/${id}/generate`, "POST", {
      kind,
      targets,
      ...(changes && Object.keys(changes).length ? { changes } : {}),
      ...(matches && Object.keys(matches).length ? { matches } : {}),
    }).then(json<StepStarted>),
  choose: (id: string, item: string) => send(`/api/films/${id}/items/${item}`, "PATCH", { chosen: true }).then(json<Film>),
  /** the checker's warning on this version is wrong: stop showing it */
  ignoreCheck: (id: string, item: string) => send(`/api/films/${id}/items/${item}`, "PATCH", { ignoreCheck: true }).then(json<Film>),
  /** the warning before this shot's video is wrong: stop showing it */
  ignoreReady: (id: string, item: string) => send(`/api/films/${id}/items/${item}`, "PATCH", { ignoreReady: true }).then(json<Film>),
  /** have this storyboard picture / video checked now (the app's vision model, no kie.ai credits) */
  check: (id: string, item: string) => send(`/api/films/${id}/items/${item}`, "PATCH", { check: true }).then(json<Film>),
  removeItem: (id: string, item: string) => send(`/api/films/${id}/items/${item}`, "DELETE").then(json<Film>),
  upload: (id: string, target: string, file: File) => {
    const form = new FormData();
    form.append("target", target);
    form.append("file", file);
    return request(`/api/films/${id}/upload`, { method: "POST", body: form }).then(json<Film>);
  },
  exportFilm: (id: string) => send(`/api/films/${id}/export`, "POST").then(json<FilmExportResult>),
};

export const itemUrl = (filmId: string, itemId: string) => `/api/films/${filmId}/items/${itemId}`;
export const exportUrl = (filmId: string, download = false) => `/api/films/${filmId}/export${download ? "?download=1" : ""}`;

/** the idea a new film or set of pictures was started with: sent to the director once its chat opens */
const firstMessages = new Map<string, string>();
/** the idea to send for this film (once: it's forgotten when taken) */
export function takeFirstMessage(filmId: string): string | undefined {
  const text = firstMessages.get(filmId);
  firstMessages.delete(filmId);
  return text;
}

/** what was picked on the home page before starting (left out: the AI decides from the description) */
export interface AiChoices {
  aspect?: FilmAspect;
  style?: FilmStyle;
  /** a film's length, seconds */
  seconds?: number;
}

const SIZE_WORDS: Record<FilmAspect, string> = { "1:1": "square 1:1", "4:5": "portrait 4:5", "9:16": "tall 9:16", "16:9": "wide 16:9" };

/** the idea, with what was picked added on a line of its own so the AI keeps it (and the chat shows it) */
export function ideaWithChoices(kind: FilmKind, idea: string, c: AiChoices): string {
  const parts = [
    c.aspect && `${kind === "image" ? "Size" : "Shape"}: ${SIZE_WORDS[c.aspect]}`,
    c.style && `Style: ${styleOf(c.style).label}`,
    kind === "film" && c.seconds && `Length: ${c.seconds} seconds`,
  ].filter(Boolean);
  return parts.length ? `${idea.trim()}\n\n${parts.join(" · ")}` : idea.trim();
}

/**
 * Start an AI film or a set of AI pictures from an idea (typed on the home page): creates it (free) and returns its
 * id; its chat sends the idea to the AI when it opens. Nothing is spent on kie.ai here.
 */
export async function startAi(kind: FilmKind, idea: string, choices: AiChoices = {}): Promise<string> {
  const image = kind === "image";
  const f = await filmsApi.create({
    kind,
    title: image ? "New picture" : "New film",
    brief: "",
    style: choices.style ?? (image ? "realistic" : "cartoon3d"),
    aspect: choices.aspect ?? (image ? undefined : "16:9"),
    targetSeconds: choices.seconds ?? 15,
  });
  firstMessages.set(f.id, ideaWithChoices(kind, idea, choices));
  return f.id;
}
