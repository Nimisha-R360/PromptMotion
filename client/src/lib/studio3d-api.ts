import { json, request } from "@/lib/api";
import type { AssetInfo, Design, DesignMessage, DesignSummary } from "@backend/lib/studio3d/scene-types";

/** 3D Studio (/3d) · the backend's /api/3d routes. */

const send = (url: string, method: string, body?: unknown) =>
  request(url, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const studio3dApi = {
  list: async () => (await json<{ data: DesignSummary[] }>(await request("/api/3d/designs"))).data,
  create: async (title = "") => json<Design>(await send("/api/3d/designs", "POST", { title })),
  get: async (id: string) => json<{ design: Design; messages: DesignMessage[] }>(await request(`/api/3d/designs/${encodeURIComponent(id)}`)),
  rename: async (id: string, title: string) => json<Design>(await send(`/api/3d/designs/${encodeURIComponent(id)}`, "PATCH", { title })),
  remove: async (id: string) => json<void>(await send(`/api/3d/designs/${encodeURIComponent(id)}`, "DELETE")),
  chat: async (id: string, message: string, signal?: AbortSignal) =>
    json<{ design: Design; messages: DesignMessage[] }>(
      await request(`/api/3d/designs/${encodeURIComponent(id)}/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message }), signal }),
    ),
  assets: async () => (await json<{ data: AssetInfo[] }>(await request("/api/3d/assets"))).data,
};
