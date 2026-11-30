import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { exec, one, query, DATA_DIR } from "@/lib/db";
import type { SlideSpec } from "@/runtime/types";
import type { MediaAsset } from "@/lib/types";

const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
export const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/** video clips ("scenes") the user can attach for the agent to place on slides */
export const VIDEO_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};
/** voiceover audio made by the local voice model (lib/voice/tts.ts) */
export const AUDIO_MIME: Record<string, string> = { mp3: "audio/mpeg" };
/** mime of an attachable media file (image or video clip) from its name, or undefined */
export const mediaMime = (fileName: string) => {
  const ext = path.extname(fileName).slice(1).toLowerCase();
  return IMAGE_MIME[ext] ?? VIDEO_MIME[ext];
};

export async function saveAsset(projectId: string, data: Buffer, mime: string, name = ""): Promise<string> {
  const ext = Object.entries({ ...IMAGE_MIME, ...VIDEO_MIME, ...AUDIO_MIME }).find(([, m]) => m === mime)?.[0] ?? "bin";
  const id = nanoid(10);
  const dir = path.join(UPLOAD_DIR, projectId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.${ext}`);
  await fs.promises.writeFile(file, data);
  await exec(`INSERT INTO assets (id, project_id, mime, file, bytes, name) VALUES ($1, $2, $3, $4, $5, $6)`, [id, projectId, mime, file, data.length, name.slice(0, 200)]);
  return `asset:${id}`;
}


/** Images / video clips uploaded to a project (attached in the chat, or from an uploaded deck). */
export async function listMedia(projectId: string): Promise<MediaAsset[]> {
  const rows = await query<{ id: string; name: string; mime: string; bytes: number }>(
    `SELECT id, name, mime, bytes FROM assets WHERE project_id = $1 AND (mime LIKE 'image/%' OR mime LIKE 'video/%') ORDER BY seq`,
    [projectId],
  );
  return rows
    .filter((r) => r.mime.startsWith("image/") || r.mime.startsWith("video/"))
    .map((r, i) => ({ ref: `asset:${r.id}`, name: r.name || `media ${i + 1}`, mime: r.mime, kind: r.mime.startsWith("video/") ? "video" : "image", bytes: r.bytes }));
}

/** The stored file of one asset (for serving thumbnails in the studio). */
export async function assetFile(projectId: string, assetId: string): Promise<{ mime: string; file: string } | undefined> {
  const row = await one<{ mime: string; file: string }>(`SELECT mime, file FROM assets WHERE id = $1 AND project_id = $2`, [assetId, projectId]);
  return row && fs.existsSync(row.file) ? row : undefined;
}

const dataUriCache = new Map<string, string>();
async function assetDataUri(ref: string, projectId: string): Promise<string | undefined> {
  const id = ref.slice("asset:".length);
  if (dataUriCache.has(id)) return dataUriCache.get(id);
  const row = await one<{ mime: string; file: string }>(`SELECT mime, file FROM assets WHERE id = $1 AND project_id = $2`, [id, projectId]);
  if (!row || !fs.existsSync(row.file)) return undefined;
  const uri = `data:${row.mime};base64,${fs.readFileSync(row.file).toString("base64")}`;
  if (dataUriCache.size > 200) dataUriCache.clear();
  dataUriCache.set(id, uri);
  return uri;
}

/** Remove one stored asset (e.g. a voiceover replaced by a new recording). */
export async function deleteAsset(projectId: string, ref: string | undefined) {
  if (!ref?.startsWith("asset:")) return;
  const id = ref.slice("asset:".length);
  const row = await one<{ file: string }>(`DELETE FROM assets WHERE id = $1 AND project_id = $2 RETURNING file`, [id, projectId]);
  if (!row) return;
  fs.rmSync(row.file, { force: true });
  dataUriCache.delete(id);
}

/** Inline uploaded images and voiceover audio so the exported HTML is fully standalone. */
export async function resolveAssets(spec: SlideSpec, projectId: string): Promise<SlideSpec> {
  const isRef = (x?: string) => !!x?.startsWith("asset:");
  if (!isRef(spec.image) && !spec.images?.some(isRef) && !isRef(spec.voice?.src)) return spec;
  const resolve = async (x: string) => (isRef(x) ? assetDataUri(x, projectId) : x);
  const [voiceSrc, image, images] = await Promise.all([
    spec.voice ? resolve(spec.voice.src) : undefined,
    spec.image ? resolve(spec.image) : undefined,
    spec.images ? Promise.all(spec.images.map(resolve)) : undefined,
  ]);
  return {
    ...spec,
    image,
    ...(images ? { images: images.filter((x): x is string => !!x) } : {}),
    // a recording whose file is gone is left out (the slide plays silently)
    voice: spec.voice && voiceSrc ? { ...spec.voice, src: voiceSrc } : undefined,
  };
}

export function deleteProjectAssets(projectId: string) {
  fs.rmSync(path.join(UPLOAD_DIR, projectId), { recursive: true, force: true });
}
