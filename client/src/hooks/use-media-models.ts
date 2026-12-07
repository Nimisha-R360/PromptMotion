import { useEffect, useState } from "react";
import { IMAGE_MODELS, VIDEO_MODELS } from "@backend/lib/media-models";
import { fetchModels } from "@/lib/admin-api";

type Option = { id: string; name: string };
const FALLBACK: Record<"image" | "video", Option[]> = { image: [...IMAGE_MODELS], video: [...VIDEO_MODELS] };

let cache: { at: number; lists: Record<"image" | "video", Option[]> } | null = null;
const TTL_MS = 30_000;

/**
 * The image and video models the studio offers: the admin console's catalog (enabled models), refreshed every 30 s.
 * Until it loads, or when it can't, the models the app shipped with.
 */
export function useMediaModels(): Record<"image" | "video", Option[]> {
  const [lists, setLists] = useState(cache?.lists ?? FALLBACK);
  useEffect(() => {
    if (cache && Date.now() - cache.at < TTL_MS) return;
    let alive = true;
    fetchModels()
      .then((all) => {
        const next = {
          image: all.filter((m) => m.kind === "image").map((m) => ({ id: m.modelId, name: m.name })),
          video: all.filter((m) => m.kind === "video").map((m) => ({ id: m.modelId, name: m.name })),
        };
        cache = { at: Date.now(), lists: next };
        if (alive) setLists(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return lists;
}
