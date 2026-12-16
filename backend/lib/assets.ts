import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import sharp from "sharp";
import { exec, one, query, DATA_DIR } from "@/lib/db";
import { signProjectView } from "@/lib/signed";
import type { SlideSpec } from "@/runtime/types";
import type { MediaAsset } from "@/lib/types";
import { checkImage, checkVideo, FileRejected } from "@/lib/file-check";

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

/** An upload whose contents are not an allowed image / video clip (the message says why). */
export { FileRejected as MediaRejectedError };

/**
 * Check an uploaded image / video clip and make it safe to store and serve:
 *  - the contents must really be the kind of file claimed (magic bytes), whatever the extension says, and must open:
 *    a picture in full and of a sensible size, a clip with a picture that plays (lib/file-check.ts);
 *  - SVGs can carry scripts, so they are rendered to PNG (librsvg runs no scripts) and never stored as SVG.
 * Throws MediaRejectedError when the file is not acceptable.
 */
export async function safeMedia(data: Buffer, claimed: string): Promise<{ data: Buffer; mime: string }> {
  if (claimed === "image/svg+xml") {
    if (!/<svg[\s>]/i.test(data.subarray(0, 65536).toString("utf8"))) throw new FileRejected("it is not an SVG image");
    try {
      const png = await sharp(data, { density: 144, limitInputPixels: 40_000_000 })
        .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer();
      return { data: png, mime: "image/png" };
    } catch {
      throw new FileRejected("the SVG image could not be read");
    }
  }
  const real = claimed.startsWith("video/") ? await checkVideo(data) : await checkImage(data);
  return { data, mime: real.mime };
}

/** `source`: where the file came from when it isn't the user's own upload (e.g. "pixabay" for a stock clip). */
export async function saveAsset(projectId: string, data: Buffer, mime: string, name = "", source?: string): Promise<string> {
  // every stored image / video clip is checked (and SVGs converted) — the voiceover audio is made by the app itself
  if (mime.startsWith("image/") || mime.startsWith("video/")) ({ data, mime } = await safeMedia(data, mime));
  const ext = Object.entries({ ...IMAGE_MIME, ...VIDEO_MIME, ...AUDIO_MIME }).find(([, m]) => m === mime)?.[0] ?? "bin";
  const id = nanoid(10);
  const dir = path.join(UPLOAD_DIR, projectId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.${ext}`);
  await fs.promises.writeFile(file, data);
  await exec(`INSERT INTO assets (id, project_id, mime, file, bytes, name, source) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
    id,
    projectId,
    mime,
    file,
    data.length,
    name.slice(0, 200),
    source ?? null,
  ]);
  return `asset:${id}`;
}


/** Images / video clips uploaded to a project (attached in the chat, or from an uploaded deck). Stock clips aren't the user's. */
export async function listMedia(projectId: string): Promise<MediaAsset[]> {
  const rows = await query<{ id: string; name: string; mime: string; bytes: number }>(
    `SELECT id, name, mime, bytes FROM assets WHERE project_id = $1 AND source IS NULL AND (mime LIKE 'image/%' OR mime LIKE 'video/%') ORDER BY seq`,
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
/** `cache: false` for large files (stock videos): they are read again on each export instead of kept in memory. */
async function assetDataUri(ref: string, projectId: string, cache = true): Promise<string | undefined> {
  const id = ref.slice("asset:".length);
  if (dataUriCache.has(id)) return dataUriCache.get(id);
  const row = await one<{ mime: string; file: string }>(`SELECT mime, file FROM assets WHERE id = $1 AND project_id = $2`, [id, projectId]);
  if (!row || !fs.existsSync(row.file)) return undefined;
  const uri = `data:${row.mime};base64,${(await fs.promises.readFile(row.file)).toString("base64")}`;
  if (!cache) return uri;
  if (dataUriCache.size > 200) dataUriCache.clear();
  dataUriCache.set(id, uri);
  return uri;
}

/**
 * Address of a stored file on this server (the studio preview streams a stock video instead of inlining it). It
 * carries a signed view token: the preview runs in a sandboxed (opaque-origin) iframe, which never sends the
 * SameSite=Strict session cookie, so without it the media route answers 401 and the background stays blank.
 */
async function assetUrl(ref: string, projectId: string): Promise<string | undefined> {
  const id = ref.slice("asset:".length);
  const row = await one<{ file: string }>(`SELECT file FROM assets WHERE id = $1 AND project_id = $2`, [id, projectId]);
  if (!row || !fs.existsSync(row.file)) return undefined;
  return `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(id)}?view=${encodeURIComponent(await signProjectView(projectId, 6 * 3600))}`;
}

/** A stored file's type, name and origin (null `source` = the user's own upload). */
export async function assetInfo(projectId: string, ref: string): Promise<{ mime: string; name: string; source: string | null } | undefined> {
  if (!ref.startsWith("asset:")) return undefined;
  const row = await one<{ mime: string; name: string; source: string | null }>(`SELECT mime, name, source FROM assets WHERE id = $1 AND project_id = $2`, [
    ref.slice("asset:".length),
    projectId,
  ]);
  return row ?? undefined;
}

/**
 * Remove a file the app stored for a background video (a stock clip, or a video uploaded as a background).
 * The user's own media (attached in the chat) is never removed this way: it stays in their media list.
 */
export async function deleteBackdropAsset(projectId: string, ref: string | undefined) {
  if (!ref?.startsWith("asset:")) return;
  const id = ref.slice("asset:".length);
  const row = await one<{ file: string }>(`DELETE FROM assets WHERE id = $1 AND project_id = $2 AND source IS NOT NULL RETURNING file`, [id, projectId]);
  if (!row) return;
  fs.rmSync(row.file, { force: true });
  dataUriCache.delete(id);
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

/**
 * Inline uploaded images, voiceover audio and background videos so the exported HTML is fully standalone.
 * `linkVideo`: the background video is streamed from this server instead (studio preview: the page stays small).
 */
export async function resolveAssets(spec: SlideSpec, projectId: string, opts: { linkVideo?: boolean } = {}): Promise<SlideSpec> {
  const isRef = (x?: string) => !!x?.startsWith("asset:");
  if (!isRef(spec.image) && !spec.images?.some(isRef) && !isRef(spec.voice?.src) && !isRef(spec.backdrop?.src)) return spec;
  const resolve = async (x: string) => (isRef(x) ? assetDataUri(x, projectId) : x);
  const backdropSrc = async (x: string) => (!isRef(x) ? x : opts.linkVideo ? assetUrl(x, projectId) : assetDataUri(x, projectId, false));
  const [voiceSrc, image, images, videoSrc] = await Promise.all([
    spec.voice ? resolve(spec.voice.src) : undefined,
    spec.image ? resolve(spec.image) : undefined,
    spec.images ? Promise.all(spec.images.map(resolve)) : undefined,
    spec.backdrop ? backdropSrc(spec.backdrop.src) : undefined,
  ]);
  return {
    ...spec,
    image,
    ...(images ? { images: images.filter((x): x is string => !!x) } : {}),
    // a recording whose file is gone is left out (the slide plays silently)
    voice: spec.voice && voiceSrc ? { ...spec.voice, src: voiceSrc } : undefined,
    // … and so is a background video
    backdrop: spec.backdrop && videoSrc ? { ...spec.backdrop, src: videoSrc } : undefined,
  };
}

export function deleteProjectAssets(projectId: string) {
  fs.rmSync(path.join(UPLOAD_DIR, projectId), { recursive: true, force: true });
}
