import type { BrandKit } from "@backend/lib/brand-types";
import { json, request } from "@/lib/api";

/** the team's brand kit (see backend/app/api/brand): saved once, used in every AI video */

export type BrandAssetKind = "logo" | "screen" | "music";

const send = (url: string, method: string, body?: unknown) =>
  request(url, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const brandApi = {
  get: () => request("/api/brand", { cache: "no-store" }).then(json<BrandKit>),
  update: (patch: Partial<Pick<BrandKit, "name" | "about" | "audience" | "colors">>) => send("/api/brand", "PATCH", patch).then(json<BrandKit>),
  /** the logo (replaces the old one), an app screen with what it shows, or a music track */
  add: (kind: BrandAssetKind, file: File, note = "") => {
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", file);
    form.append("note", note);
    return request("/api/brand/assets", { method: "POST", body: form }).then(json<BrandKit>);
  },
  /** what an app screen shows, or a track's name */
  note: (id: string, note: string) => send(`/api/brand/assets/${id}`, "PATCH", { note }).then(json<BrandKit>),
  remove: (id: string) => send(`/api/brand/assets/${id}`, "DELETE").then(json<BrandKit>),
};

export const brandAssetUrl = (id: string) => `/api/brand/assets/${id}`;
