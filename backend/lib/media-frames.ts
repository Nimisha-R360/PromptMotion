import "server-only";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nanoid } from "nanoid";
import sharp from "sharp";

/**
 * Pictures for the vision critic and the endplay's continuity check: images scaled down to what a vision model needs
 * (≤ 1024 px JPEG, small and cheap in tokens), and a few frames of a video clip (needs ffmpeg on the server:
 * FFMPEG_PATH, else `ffmpeg` on the PATH).
 */

export interface Frame {
  data: Buffer;
  mime: "image/jpeg";
}

const MAX_SIDE = 1024;

/** An image as a small JPEG for a vision model. */
export async function visionImage(data: Buffer): Promise<Frame> {
  const out = await sharp(data, { limitInputPixels: 60_000_000, animated: false })
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82 })
    .toBuffer();
  return { data: out, mime: "image/jpeg" };
}

const FFMPEG = () => process.env.FFMPEG_PATH?.trim() || "ffmpeg";

let probe: Promise<boolean> | null = null;
/** Whether ffmpeg can be run here (checked once per process). */
export function canExtractFrames(): Promise<boolean> {
  probe ??= new Promise<boolean>((resolve) => {
    const p = spawn(FFMPEG(), ["-hide_banner", "-version"], { stdio: "ignore" });
    p.on("error", () => resolve(false));
    p.on("exit", (code) => resolve(code === 0));
  });
  return probe;
}

function frameAt(file: string, seconds: number, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = ["-hide_banner", "-loglevel", "error", "-ss", seconds.toFixed(2), "-i", file, "-frames:v", "1", "-vf", `scale='min(${MAX_SIDE},iw)':-2`, "-f", "image2", "-c:v", "mjpeg", "-q:v", "4", "pipe:1"];
    const p = spawn(FFMPEG(), args, { stdio: ["ignore", "pipe", "pipe"], signal, timeout: 30_000 });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (b: Buffer) => out.push(b));
    p.stderr.on("data", (b: Buffer) => (err += b.toString()).length > 2000 && (err = err.slice(-2000)));
    p.on("error", reject);
    p.on("close", (code) => {
      const data = Buffer.concat(out);
      if (code === 0 && data.length) resolve(data);
      else reject(new Error(`ffmpeg couldn't read a frame at ${seconds.toFixed(1)}s: ${err.trim().slice(0, 300) || `exit ${code}`}`));
    });
  });
}

/**
 * `count` frames spread over a clip (start, middle, end …), as small JPEGs. Throws when ffmpeg is missing or the clip
 * can't be read: callers decide whether that blocks (content safety) or is skipped (quality checks).
 */
export async function videoFrames(data: Buffer, seconds: number | undefined, count = 3, signal?: AbortSignal): Promise<Frame[]> {
  if (!(await canExtractFrames())) throw new Error("ffmpeg is not installed on the server (set FFMPEG_PATH or add ffmpeg to the PATH)");
  const file = path.join(os.tmpdir(), `pm-frames-${nanoid(10)}`);
  await fs.promises.writeFile(file, data);
  try {
    const len = seconds && seconds > 0 ? seconds : 4;
    const n = Math.max(1, Math.min(6, count));
    // never exactly 0 or the end: the first / last frame is often black or a fade
    const times = Array.from({ length: n }, (_, i) => (n === 1 ? len / 2 : 0.15 * len + ((0.7 * len) / (n - 1)) * i));
    const frames: Frame[] = [];
    for (const t of times) frames.push({ data: await frameAt(file, t, signal), mime: "image/jpeg" });
    return frames;
  } finally {
    await fs.promises.rm(file, { force: true });
  }
}
