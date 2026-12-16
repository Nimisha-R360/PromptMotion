import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import { nanoid } from "nanoid";
import sharp from "sharp";

/**
 * One place that checks every uploaded file before the app keeps or reads it. The file's name and the browser's type
 * are never trusted:
 *  - what the file really is comes from its first bytes;
 *  - a picture must open in full (a broken or cut-off file is refused) and be a sensible size: big enough to use, and
 *    not so many pixels that opening it would swamp the server (a "pixel bomb": a small file of an enormous picture);
 *  - a video clip or music track is opened with ffprobe and ffmpeg: it must have a picture (or sound), play from the
 *    start, and not be too long or too large;
 *  - a slide deck (.pptx) must really be one and not unpack to far more than it should (a "zip bomb"); a PDF must
 *    start like one; a text file must be text.
 * A refusal throws FileRejected, whose message says why in plain words (to follow "<file> can't be used: ").
 */

const run = promisify(execFile);
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

export const FILE_LIMITS = {
  /** pixels in one picture: a full-size photo from a 108-megapixel phone camera fits; a "pixel bomb" doesn't */
  maxPixels: 120_000_000,
  /** shortest side of a picture or video, in pixels */
  minSide: 32,
  /** longest side of a video clip (4K) */
  maxVideoSide: 4096,
  videoSeconds: 600,
  audioSeconds: 900,
  /** everything inside a .pptx once unpacked */
  deckUnpacked: 300 * 1024 * 1024,
  deckEntries: 5000,
};
export type FileLimits = typeof FILE_LIMITS;

export class FileRejected extends Error {}

export type FileKind = "image" | "video" | "audio";
export interface FileType {
  kind: FileKind;
  mime: string;
  ext: string;
}

const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString("latin1");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** What a file really is, from its first bytes; null when it's none of the kinds the app takes. */
export function sniffFile(b: Buffer): FileType | null {
  if (b.length < 12) return null;
  if (b.subarray(0, 8).equals(PNG_SIGNATURE)) return { kind: "image", mime: "image/png", ext: "png" };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (/^GIF8[79]a$/.test(ascii(b, 0, 6))) return { kind: "image", mime: "image/gif", ext: "gif" };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return { kind: "image", mime: "image/webp", ext: "webp" };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WAVE") return { kind: "audio", mime: "audio/wav", ext: "wav" };
  if (ascii(b, 0, 4) === "OggS") return { kind: "audio", mime: "audio/ogg", ext: "ogg" };
  if (b.readUInt32BE(0) === 0x1a45dfa3) return { kind: "video", mime: "video/webm", ext: "webm" };
  const box = ascii(b, 4, 8);
  if (box === "ftyp") {
    const brand = ascii(b, 8, 12);
    if (["M4A ", "M4B ", "M4P ", "F4A "].includes(brand)) return { kind: "audio", mime: "audio/mp4", ext: "m4a" };
    return brand === "qt  " ? { kind: "video", mime: "video/quicktime", ext: "mov" } : { kind: "video", mime: "video/mp4", ext: "mp4" };
  }
  if (["moov", "mdat", "wide", "free", "skip", "pnot"].includes(box)) return { kind: "video", mime: "video/quicktime", ext: "mov" };
  // MP3: an ID3 tag, or straight into an MPEG audio frame
  if (ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg", ext: "mp3" };
  return null;
}

const TYPE_NAMES: Record<string, string> = {
  "image/jpeg": "JPG",
  "image/png": "PNG",
  "image/webp": "WebP",
  "image/gif": "GIF",
  "audio/mpeg": "MP3",
  "audio/mp4": "M4A",
  "audio/wav": "WAV",
  "audio/ogg": "OGG",
};
const names = (mimes: readonly string[]) => {
  const n = mimes.map((m) => TYPE_NAMES[m] ?? m);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} or ${n[n.length - 1]}` : n[0];
};

export const ANY_IMAGE = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
/** what the AI picture and video models take as a reference */
export const PHOTO = ["image/jpeg", "image/png", "image/webp"] as const;

/** A picture that opens in full and is a usable size. */
export async function checkImage(
  data: Buffer,
  allow: readonly string[] = ANY_IMAGE,
  limits: Pick<FileLimits, "maxPixels" | "minSide"> = FILE_LIMITS,
): Promise<FileType & { width: number; height: number }> {
  const type = sniffFile(data);
  if (!type || !allow.includes(type.mime)) throw new FileRejected(`it isn't a ${names(allow)} picture`);
  // the header first: the size is known before anything is decoded
  let width = 0;
  let height = 0;
  try {
    const meta = await sharp(data, { limitInputPixels: false }).metadata();
    width = meta.width ?? 0;
    height = meta.pageHeight ?? meta.height ?? 0;
  } catch {
    // reported below
  }
  if (!width || !height) throw new FileRejected("the picture can't be opened (it may be damaged)");
  if (width * height > limits.maxPixels)
    throw new FileRejected(`the picture is too big (${width} × ${height} pixels): use one under ${Math.round(limits.maxPixels / 1_000_000)} megapixels`);
  if (Math.min(width, height) < limits.minSide)
    throw new FileRejected(`the picture is too small (${width} × ${height} pixels): use one at least ${limits.minSide} pixels on each side`);
  // then open all of it: a file cut off part way, or with broken data, fails here
  try {
    await sharp(data, { limitInputPixels: limits.maxPixels, failOn: "truncated" }).resize(64, 64, { fit: "inside" }).raw().toBuffer();
  } catch {
    throw new FileRejected("the picture is damaged or was only partly uploaded");
  }
  return { ...type, width, height };
}

async function withTemp<T>(data: Buffer, ext: string, work: (file: string) => Promise<T>): Promise<T> {
  const file = path.join(os.tmpdir(), `check-${nanoid(10)}.${ext}`);
  await fs.promises.writeFile(file, data);
  try {
    return await work(file);
  } finally {
    await fs.promises.rm(file, { force: true });
  }
}

let warned = false;
const missingTool = (e: unknown) => {
  if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") return false;
  if (!warned) console.warn("[file-check] ffprobe/ffmpeg isn't installed: video and music uploads are checked by their first bytes only");
  warned = true;
  return true;
};

interface Probe {
  streams?: { codec_type?: string; width?: number; height?: number }[];
  format?: { duration?: string };
}
/** what ffprobe sees in the file; null when ffprobe isn't installed */
async function probe(file: string, what: string): Promise<Probe | null> {
  try {
    const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", file], {
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
    });
    return JSON.parse(stdout) as Probe;
  } catch (e) {
    if (missingTool(e)) return null;
    throw new FileRejected(`the ${what} can't be opened (it may be damaged)`);
  }
}

/** the start of the stream really decodes (a file that only looks right fails here) */
async function decodes(file: string, stream: "v" | "a"): Promise<boolean> {
  const take = stream === "v" ? ["-frames:v", "1"] : ["-t", "3"];
  try {
    await run(FFMPEG, ["-v", "error", "-xerror", "-i", file, "-map", `0:${stream}:0`, ...take, "-f", "null", "-"], { timeout: 30_000, maxBuffer: 1024 * 1024 });
    return true;
  } catch (e) {
    return missingTool(e);
  }
}

const seconds = (p: Probe) => {
  const s = Number(p.format?.duration);
  return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) / 1000 : null;
};
const minutes = (s: number) => `${Math.round(s / 60)} minutes`;

/** A video clip (MP4, WebM or MOV) with a picture that plays, of a usable size and length. `seconds` is null when the file doesn't say (some screen recordings). */
export async function checkVideo(
  data: Buffer,
  limits: Pick<FileLimits, "minSide" | "maxVideoSide" | "videoSeconds"> = FILE_LIMITS,
): Promise<FileType & { seconds: number | null; width: number; height: number }> {
  const type = sniffFile(data);
  if (!type || type.kind !== "video") throw new FileRejected("it isn't an MP4, WebM or MOV video clip");
  return withTemp(data, type.ext, async (file) => {
    const p = await probe(file, "video");
    if (!p) return { ...type, seconds: null, width: 0, height: 0 };
    const v = p.streams?.find((s) => s.codec_type === "video");
    if (!v) throw new FileRejected("it has no picture");
    const width = v.width ?? 0;
    const height = v.height ?? 0;
    if (Math.min(width, height) < limits.minSide) throw new FileRejected(`the video is too small (${width} × ${height} pixels)`);
    if (Math.max(width, height) > limits.maxVideoSide) throw new FileRejected(`the video is too large (${width} × ${height} pixels): export it at 1080p`);
    const s = seconds(p);
    if (s && s > limits.videoSeconds) throw new FileRejected(`the video is longer than ${minutes(limits.videoSeconds)}`);
    if (!(await decodes(file, "v"))) throw new FileRejected("the video is damaged or was only partly uploaded");
    return { ...type, seconds: s, width, height };
  });
}

export const MUSIC = ["audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg"] as const;

/** A music or sound file with sound that plays, at least a second long and not too long. */
export async function checkAudio(
  data: Buffer,
  limits: Pick<FileLimits, "audioSeconds"> = FILE_LIMITS,
): Promise<FileType & { seconds: number | null }> {
  let type = sniffFile(data);
  // an .m4a is often labelled as a plain MP4 inside
  if (type?.mime === "video/mp4") type = { kind: "audio", mime: "audio/mp4", ext: "m4a" };
  if (!type || !(MUSIC as readonly string[]).includes(type.mime)) throw new FileRejected(`it isn't an ${names(MUSIC)} file`);
  const t = type;
  return withTemp(data, t.ext, async (file) => {
    const p = await probe(file, "sound file");
    if (!p) return { ...t, seconds: null };
    if (!p.streams?.some((s) => s.codec_type === "audio")) throw new FileRejected("it has no sound");
    const s = seconds(p);
    if (!s || s < 1) throw new FileRejected("it's shorter than a second, or its length can't be read");
    if (s > limits.audioSeconds) throw new FileRejected(`it's longer than ${minutes(limits.audioSeconds)}`);
    if (!(await decodes(file, "a"))) throw new FileRejected("the sound file is damaged or was only partly uploaded");
    return { ...t, seconds: s };
  });
}

/** the size a zip entry says it unpacks to (JSZip keeps it from the zip's own directory) */
const unpackedSize = (f: JSZip.JSZipObject) => (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;

/**
 * A slide deck or document to read slides from (.pptx, .pdf, .md, .txt): it must really be that kind of file, and a
 * .pptx mustn't unpack to more than the limit. Pictures are checked with checkImage when they are kept.
 */
export async function checkDocument(name: string, data: Buffer, limits: Pick<FileLimits, "deckUnpacked" | "deckEntries"> = FILE_LIMITS): Promise<void> {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".pptx") {
    if (ascii(data, 0, 4) !== "PK\x03\x04") throw new FileRejected("it isn't a PowerPoint (.pptx) file");
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(data);
    } catch {
      throw new FileRejected("the PowerPoint file can't be opened (it may be damaged)");
    }
    const entries = Object.values(zip.files).filter((f) => !f.dir);
    if (entries.length > limits.deckEntries) throw new FileRejected("the PowerPoint file has too many parts inside");
    const total = entries.reduce((n, f) => n + unpackedSize(f), 0);
    if (total > limits.deckUnpacked) throw new FileRejected(`the PowerPoint file unpacks to more than ${Math.round(limits.deckUnpacked / 1024 / 1024)} MB`);
    if (!zip.file("ppt/presentation.xml")) throw new FileRejected("it isn't a PowerPoint (.pptx) file");
    return;
  }
  if (ext === ".pdf") {
    if (!data.subarray(0, 1024).toString("latin1").includes("%PDF-")) throw new FileRejected("it isn't a PDF file");
    return;
  }
  if (ext === ".md" || ext === ".markdown" || ext === ".txt") {
    const head = data.subarray(0, 1024 * 1024);
    let text = "";
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(0, safeCut(head)));
    } catch {
      throw new FileRejected("it isn't a text file (save it as UTF-8 text)");
    }
    if (text.includes("\u0000")) throw new FileRejected("it isn't a text file");
  }
}

/** where to cut a buffer so a UTF-8 character isn't split at the end */
function safeCut(b: Buffer): number {
  let end = b.length;
  // step back over at most 3 continuation bytes and the start byte of a character that's cut off
  for (let i = 1; i <= 4 && end - i >= 0; i++) {
    const c = b[end - i];
    if ((c & 0xc0) === 0x80) continue;
    if (c >= 0xc0) {
      const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : 2;
      if (i < need) end -= i;
    }
    break;
  }
  return end;
}
