import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { chooseItem, chosenItem, filmDir, updateItem, type FilmItemRow } from "./data";
import { clipSeconds, type Film, type FilmAspect } from "./types";

/**
 * Practice mode, for the end-to-end test (scripts/e2e-film.ts): every picture, video and voice that would be made on
 * kie.ai is made on this computer instead, as a stand-in, so the whole flow runs without spending credits:
 *  - a picture: the film's shape, a coloured background with what it should show written on it;
 *  - a video: its shot's first picture held for as long as the model's clip would be, with a silent sound track;
 *  - a voice: a soft tone as long as reading the narration would take.
 * Stand-ins are saved as "local" items (no cost, no kie.ai task) and the checker skips them. Only FILM_PRACTICE=1 in
 * the process running the test switches it on; the server never sets it.
 */
export const practiceMode = () => process.env.FILM_PRACTICE === "1";
export const PRACTICE_MODEL = "practice";

const run = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

const SIZE: Record<FilmAspect, [number, number]> = { "16:9": [1280, 720], "9:16": [720, 1280], "1:1": [1024, 1024], "4:5": [1024, 1280] };

const escape = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** words in lines of about `width` characters, at most `lines` lines */
function wrap(text: string, width: number, lines: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && (line + " " + word).length > width) {
      out.push(line);
      line = word;
      if (out.length === lines) break;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line && out.length < lines) out.push(line);
  return out;
}

/** a stand-in picture: a title and what it should show, on a colour picked from its name */
export async function standInPicture(aspect: FilmAspect, title: string, body: string): Promise<Buffer> {
  const [w, h] = SIZE[aspect];
  let hue = 0;
  for (const c of title) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  const size = Math.round(Math.min(w, h) / 22);
  const lines = wrap(body, Math.floor(w / (size * 0.55)), 8);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <rect width="100%" height="100%" fill="hsl(${hue},45%,35%)"/>
  <text x="50%" y="${Math.round(h * 0.18)}" font-family="sans-serif" font-size="${size * 1.4}" font-weight="bold" fill="#fff" text-anchor="middle">${escape(title)}</text>
  ${lines.map((l, i) => `<text x="50%" y="${Math.round(h * 0.3 + i * size * 1.5)}" font-family="sans-serif" font-size="${size}" fill="#eee" text-anchor="middle">${escape(l)}</text>`).join("\n  ")}
  <text x="50%" y="${h - size}" font-family="sans-serif" font-size="${Math.round(size * 0.8)}" fill="#ffffffaa" text-anchor="middle">PRACTICE STAND-IN: not made by AI</text>
</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

/** about how long reading `text` aloud takes */
export const readingSeconds = (text: string) => Math.max(1.5, Math.round((text.trim().split(/\s+/).length / 2.6 + 0.4) * 10) / 10);

/** Make an item's stand-in and mark it done (instead of a kie.ai task). */
export async function practiceItem(film: Film, row: FilmItemRow): Promise<void> {
  const plan = film.plan!;
  const dir = filmDir(film.id);
  await fs.promises.mkdir(dir, { recursive: true });
  const done = async (file: string, mime: string, seconds?: number) => {
    await updateItem(row.id, { status: "done", file, mime, credits: 0, error: null, ...(seconds ? { seconds } : {}) });
    await chooseItem(film.id, row.id);
  };
  if (row.kind === "look") {
    const c = plan.characters.find((x) => x.id === row.target);
    const file = path.join(dir, `look-${row.id}.jpg`);
    await fs.promises.writeFile(file, await standInPicture(film.aspect, `${c?.kind ?? "look"}: ${c?.name ?? row.target}`, c?.look ?? ""));
    return done(file, "image/jpeg");
  }
  const n = plan.shots.findIndex((s) => s.id === row.target);
  const shot = plan.shots[n];
  if (!shot) throw new Error("This shot is no longer in the shot list.");
  if (row.kind === "frame") {
    const file = path.join(dir, `frame-${row.id}.jpg`);
    await fs.promises.writeFile(file, await standInPicture(film.aspect, `Shot ${n + 1}`, shot.action));
    return done(file, "image/jpeg");
  }
  if (row.kind === "clip") {
    const frame = await chosenItem(film.id, "frame", shot.id);
    if (!frame?.file) throw new Error("Make and choose this shot's first frame first.");
    const seconds = clipSeconds(film.settings.videoModel, shot.seconds);
    const file = path.join(dir, `clip-${row.id}.mp4`);
    await run(
      FFMPEG,
      ["-v", "error", "-y", "-loop", "1", "-framerate", "24", "-t", String(seconds), "-i", frame.file, "-f", "lavfi", "-t", String(seconds), "-i", "anullsrc=r=44100:cl=stereo",
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-shortest", file],
      { timeout: 120_000 },
    );
    return done(file, "video/mp4", seconds);
  }
  // a voice
  const seconds = readingSeconds(shot.narration);
  const file = path.join(dir, `voice-${row.id}.mp3`);
  await run(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100", "-t", String(seconds), "-af", "volume=0.05", "-c:a", "libmp3lame", file], { timeout: 60_000 });
  return done(file, "audio/mpeg", seconds);
}
