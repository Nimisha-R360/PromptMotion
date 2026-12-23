import { json, request } from "@/lib/api";
import type { MakeOptions } from "@backend/lib/studio3d/kie-options";
import type { AssetInfo, Build, Design, DesignMessage, DesignSummary, DesignVersion, Make, Media, Scene, VideoJob } from "@backend/lib/studio3d/scene-types";

/** 3D Studio (/3d) · the backend's /api/3d routes. */

const send = (url: string, method: string, body?: unknown, signal?: AbortSignal) =>
  request(url, { method, signal, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const design = (id: string, rest = "") => `/api/3d/designs/${encodeURIComponent(id)}${rest}`;
const media = (id: string) => `/api/3d/media/${encodeURIComponent(id)}`;

export const MAX_UPLOAD = 50 * 1024 * 1024;
/** the server takes at most 10 MB in one request */
const PART = 6 * 1024 * 1024;

export const studio3dApi = {
  list: async () => (await json<{ data: DesignSummary[] }>(await request("/api/3d/designs"))).data,
  create: async (title = "") => json<Design>(await send("/api/3d/designs", "POST", { title })),
  get: async (id: string) => json<{ design: Design; messages: DesignMessage[] }>(await request(design(id))),
  rename: async (id: string, title: string) => json<Design>(await send(design(id), "PATCH", { title })),
  remove: async (id: string) => json<void>(await send(design(id), "DELETE")),
  chat: async (id: string, message: string, signal?: AbortSignal) => json<{ design: Design; messages: DesignMessage[] }>(await send(design(id, "/chat"), "POST", { message }, signal)),
  assets: async () => (await json<{ data: AssetInfo[] }>(await request("/api/3d/assets"))).data,

  /** Save the scene made from save `rev`; with `version` (a name) also as a version. */
  save: async (id: string, scene: Scene, rev: number, version?: string) => json<{ rev: number; version?: number }>(await send(design(id, "/scene"), "PUT", { scene, rev, version })),
  versions: async (id: string) => (await json<{ data: DesignVersion[] }>(await request(design(id, "/versions")))).data,
  restore: async (id: string, version: number, rev: number) => json<Design>(await send(design(id, "/versions"), "POST", { version, rev })),

  build: async (id: string) => (await json<{ build: Build | null }>(await request(design(id, "/publish")))).build,
  publish: async (id: string) => (await json<{ build: Build }>(await send(design(id, "/publish"), "POST"))).build,
  unpublish: async (id: string) => json<unknown>(await send(design(id, "/publish"), "DELETE")),
  zip: async (id: string) => {
    const r = await request(design(id, "/zip"));
    if (!r.ok) await json(r);
    return { blob: await r.blob(), name: /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "scene.zip" };
  },
  video: async (id: string) => (await json<{ job: VideoJob | null }>(await request(design(id, "/video")))).job,
  startVideo: async (id: string, seconds: number, height: number) => (await json<{ job: VideoJob }>(await send(design(id, "/video"), "POST", { seconds, height }))).job,
  stopVideo: async (id: string) => json<unknown>(await send(design(id, "/video"), "DELETE")),

  media: async () => (await json<{ data: Media[] }>(await request("/api/3d/media"))).data,
  renameMedia: async (id: string, name: string) => json<Media>(await send(media(id), "PATCH", { name })),
  mediaApplied: async (id: string) => json<Media>(await send(media(id), "PATCH", { applied: true })),
  removeMedia: async (id: string) => json<void>(await send(media(id), "DELETE")),
  /** `credits`: the estimate the user agreed to (-1: the price isn't known) */
  make: async (id: string, v: { make: Make; prompt: string; target?: string; options: MakeOptions; credits: number; frame?: string }) => json<Media>(await send(design(id, "/make"), "POST", v)),
  upload: async (designId: string, file: File, onProgress?: (done: number) => void): Promise<Media> => {
    if (file.size > MAX_UPLOAD) throw new Error(`${file.name} is over 50 MB.`);
    if (!file.size) throw new Error(`${file.name} is empty.`);
    const upload = crypto.randomUUID().replaceAll("-", "");
    const total = Math.ceil(file.size / PART);
    for (let index = 0; index < total; index++) {
      const f = new FormData();
      f.set("upload", upload);
      f.set("index", String(index));
      f.set("total", String(total));
      f.set("name", file.name);
      f.set("designId", designId);
      f.set("part", file.slice(index * PART, (index + 1) * PART), "part");
      const r = await json<{ media: Media | null }>(await request("/api/3d/media", { method: "POST", body: f }));
      onProgress?.((index + 1) / total);
      if (r.media) return r.media;
    }
    throw new Error("The upload didn't finish. Try again.");
  },
};
