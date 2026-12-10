import "server-only";
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import type { Recorder } from "@/runtime/record";
import { checkFfmpeg, ffmpeg, type Ffmpeg } from "./ffmpeg";
import { saveClipSounds, saveVoices, soundArgs, type Voice } from "./sound";

/**
 * MP4 export, the recorder. Hidden Chromes open the video in recording mode (the preview with ?record=1, see
 * runtime/record.ts) and move it one frame at a time; each picture goes straight into ffmpeg, which compresses it.
 * At the end ffmpeg puts the picture and the voiceovers (lib/mp4/sound.ts) together into the MP4. Pictures are never
 * saved, and the MP4 is written under a temporary name and renamed only when it is complete.
 *
 * Parts in parallel: a picture is mostly waiting for Chrome to hand it over (~0.1 s), so several Chromes each record
 * a part of the video (about 2.5× faster with 3) and ffmpeg joins the parts without compressing them again. Before its
 * part, each Chrome steps through every earlier moment without taking pictures (~15 ms each), so its page is exactly
 * where one Chrome recording the whole video would be: effects on their own timers carry on across the joins.
 *
 * Needs Chrome (CHROME_PATH, or the usual install places) and ffmpeg with libx264 (FFMPEG_PATH, or `ffmpeg` on the
 * PATH). Chrome draws with the graphics chip when it can: slides with shader backgrounds are about 20× slower in
 * software. RECORD_GPU=0 turns that off (if a graphics driver draws wrongly). RECORD_WORKERS: how many Chromes
 * (default: a quarter of the processor cores, 1 to 4, fewer when memory is short: each part needs about 0.8 GB).
 */

export interface RecordOptions {
  /** the recording page, e.g. http://127.0.0.1:3001/api/projects/ID/preview?record=1 */
  url: string;
  /** the MP4 to write (its folder is created) */
  out: string;
  /** frames per second (30) */
  fps?: number;
  /** how many Chromes record parts at once (RECORD_WORKERS, or what the processor and free memory allow, 1 to 4) */
  workers?: number;
  /** stops the recording: Chrome and ffmpeg are closed and no file is left behind */
  signal?: AbortSignal;
  /** after each picture */
  onProgress?: (done: number, total: number) => void;
}

export interface RecordResult {
  file: string;
  frames: number;
  fps: number;
  /** the video's length */
  seconds: number;
  width: number;
  height: number;
  /** the voiceovers in the sound track: which slide, where it starts (s), how long (s); none: no sound track */
  voices: { slide: number; at: number; duration: number }[];
  /** the clips whose own sound is in the sound track (AI film shots' dialogue), the same way */
  clipSounds: { slide: number; at: number; duration: number }[];
  /** Chrome drew with the graphics chip (false: software, slower) */
  gpu: boolean;
  /** how many Chromes recorded parts */
  workers: number;
  /** what went wrong without stopping the recording, e.g. a clip that wasn't ready for some pictures */
  warnings: string[];
  /** how long the recording took */
  ms: number;
}

const FPS = 30;
/** visually lossless; a third faster to capture than PNG */
const JPEG_QUALITY = 95;
/** x264: 18 keeps gradients and small text clean */
const CRF = 18;
const LOAD_TIMEOUT_MS = 120_000;
/** one picture can wait up to 15 s for a clip (runtime/record.ts); anything longer means the page is stuck */
const PROTOCOL_TIMEOUT_MS = 90_000;
const MAX_WARNINGS = 20;
const MAX_WORKERS = 4;
/** a part shorter than this isn't worth another Chrome (starting one takes a few seconds) */
const MIN_PART_FRAMES = 150;
/** stepping through a moment without a picture, against recording one (measured: ~15 ms against ~110 ms) */
const STEP_COST = 0.15;
/** memory for one part, Chrome and ffmpeg together (measured: ~370 + ~400 MB) */
const PART_MEMORY_MB = 900;
/** memory left for everything else on the computer */
const KEEP_FREE_MB = 1_500;

const GPU_ARGS = process.platform === "linux" ? ["--enable-gpu", "--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist"] : ["--ignore-gpu-blocklist"];
const CHROME_PATHS = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

type RecordWindow = Window & { PromptMotion?: { record?: Recorder } };

export async function recordVideo(o: RecordOptions): Promise<RecordResult> {
  const started = Date.now();
  const fps = o.fps ?? FPS;
  o.signal?.throwIfAborted();
  await checkFfmpeg();

  const warnings = new Warnings();
  const part = `${o.out}.part`;
  const browsers: Browser[] = [];
  const encoders: Ffmpeg[] = [];
  const temp = [part];
  let voices: Promise<Voice[]> = Promise.resolve([]);
  let clipSounds: Promise<Voice[]> = Promise.resolve([]);
  // Stops everything at once, for a Stop or the first failure: ffmpeg and Chrome are closed, so whatever each part was
  // waiting for fails, and the unfinished files are removed right away (on Ctrl+C the process may exit before the
  // cleanup at the end runs)
  const halt = new AbortController();
  halt.signal.addEventListener("abort", () => {
    for (const e of encoders) e.kill();
    for (const f of temp) rmSync(f, { force: true });
    for (const b of browsers) void b.close().catch(() => {});
  });
  const stop = () => halt.abort(o.signal?.reason);
  o.signal?.addEventListener("abort", stop, { once: true });
  const launch = async () => {
    halt.signal.throwIfAborted();
    const b = await launchChrome();
    browsers.push(b);
    if (halt.signal.aborted) void b.close().catch(() => {});
    halt.signal.throwIfAborted();
    return b;
  };

  try {
    // the first Chrome finds out how long the video is; the others start once it's clear how many parts are worth it
    const first = await launch();
    const gpu = await drawsWithGpu(first);
    if (!gpu) warnings.add("Chrome is drawing without the graphics chip, so slides with shader backgrounds record slowly.");
    const page0 = await openRecording(first, o.url, warnings);
    const info = await page0.evaluate(() => {
      const r = (window as RecordWindow).PromptMotion!.record!;
      return { total: r.total, width: r.width, height: r.height, voices: r.voices, clips: r.clips ?? [] };
    });
    const frames = Math.max(1, Math.round(info.total * fps));
    const seconds = frames / fps;
    // the voiceovers are saved and checked while the recording runs
    voices = saveVoices(info.voices, o.out, o.url, { warn: (l) => warnings.add(l), file: (f) => temp.push(f), run: (f) => encoders.push(f) });
    // … and so are the clips' own sounds
    clipSounds = saveClipSounds(info.clips, o.out, o.url, { warn: (l) => warnings.add(l), file: (f) => temp.push(f), run: (f) => encoders.push(f) });
    const parts = splitFrames(frames, Math.min(o.workers ?? defaultWorkers(), Math.floor(frames / MIN_PART_FRAMES)));
    const pages = [page0, ...(await Promise.all(parts.slice(1).map(async () => openRecording(await launch(), o.url, warnings))))];
    for (const p of pages) if (p.viewport()?.width !== info.width || p.viewport()?.height !== info.height) await p.setViewport({ width: info.width, height: info.height, deviceScaleFactor: 1 });

    await fs.mkdir(path.dirname(o.out), { recursive: true });
    const files = parts.map((_, i) => `${o.out}.part${i + 1}`);
    temp.push(...files);
    let done = 0;
    const recordPart = async (i: number) => {
      const page = pages[i];
      const [from, to] = parts[i];
      const frame = (t: number) => page.evaluate((t) => (window as RecordWindow).PromptMotion!.record!.frame(t), t);
      let f = 0;
      try {
        // to where the part starts, without pictures (the same steps as recording from the beginning)
        for (; f < from; f++) {
          halt.signal.throwIfAborted();
          await frame(f / fps);
        }
        halt.signal.throwIfAborted();
        const enc = encodeJpegs(files[i], fps, info.width, info.height);
        encoders.push(enc);
        const cdp = await page.createCDPSession();
        for (; f < to; f++) {
          halt.signal.throwIfAborted();
          for (const what of await frame(f / fps)) warnings.late(what, f / fps);
          const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: JPEG_QUALITY, optimizeForSpeed: true, captureBeyondViewport: false });
          await enc.write(Buffer.from(shot.data, "base64"));
          o.onProgress?.(++done, frames);
        }
        await enc.finish();
      } catch (e) {
        // the first failure says what happened; the parts it stops just stop
        throw halt.signal.aborted ? e : explain(e, f / fps);
      }
    };
    // every part runs to its end or stops; the first failure stops the others
    const results = await Promise.allSettled(
      parts.map((_, i) =>
        recordPart(i).catch((e) => {
          halt.abort(e);
          throw e;
        }),
      ),
    );
    halt.signal.throwIfAborted();
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;

    // picture (the parts, one after the other, as they are) + sound → the MP4
    let video = ["-i", files[0]];
    if (files.length > 1) {
      const list = `${o.out}.parts.txt`;
      temp.push(list);
      await fs.writeFile(list, files.map((f) => `file '${path.resolve(f).replace(/'/g, "'\\''")}'`).join("\n"));
      video = ["-f", "concat", "-safe", "0", "-i", list];
    }
    const sound = soundArgs([...(await voices), ...(await clipSounds)], seconds);
    halt.signal.throwIfAborted();
    const join = ffmpeg([...video, ...sound.inputs, "-map", "0:v", "-c:v", "copy", ...sound.output, "-movflags", "+faststart", "-f", "mp4", part]);
    encoders.push(join);
    await join.finish();
    await fs.rename(part, o.out);
    const inTrack = (await voices).map(({ slide, at, duration }) => ({ slide, at, duration }));
    const clipTrack = (await clipSounds).map(({ slide, at, duration }) => ({ slide, at, duration }));
    return { file: o.out, frames, fps, seconds, width: info.width, height: info.height, voices: inTrack, clipSounds: clipTrack, gpu, workers: parts.length, warnings: warnings.list(), ms: Date.now() - started };
  } catch (e) {
    if (!halt.signal.aborted) halt.abort(e);
    o.signal?.throwIfAborted();
    throw e;
  } finally {
    o.signal?.removeEventListener("abort", stop);
    for (const e of encoders) e.kill();
    // (saving the voiceovers may still be going after a failure: its files are removed too)
    await voices;
    await clipSounds;
    await Promise.all([...browsers.map(closeChrome), ...temp.filter((f) => f !== o.out).map((f) => fs.rm(f, { force: true }).catch(() => {}))]);
  }
}

/** RECORD_WORKERS, or as many as the processor and the free memory allow (a computer that runs out of memory stalls) */
function defaultWorkers() {
  const set = Number(process.env.RECORD_WORKERS);
  if (set >= 1) return Math.min(MAX_WORKERS, Math.floor(set));
  const byCores = Math.floor(os.availableParallelism() / 4);
  const byMemory = Math.floor((os.freemem() / 1024 / 1024 - KEEP_FREE_MB) / PART_MEMORY_MB);
  return Math.max(1, Math.min(MAX_WORKERS, byCores, byMemory));
}

/**
 * [from, to) frames for each part, so that all finish together: a later part first steps through more moments, so it
 * records fewer. Part i starting at s_i ends at T when s_i × STEP_COST + (s_(i+1) − s_i) = T.
 */
export function splitFrames(frames: number, workers: number): [number, number][] {
  const n = Math.max(1, Math.min(workers, frames));
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (1 - STEP_COST) ** i;
  const T = frames / sum;
  const parts: [number, number][] = [];
  let start = 0;
  for (let i = 0; i < n; i++) {
    const end = i === n - 1 ? frames : Math.min(frames - (n - 1 - i), Math.max(start + 1, Math.round(start * (1 - STEP_COST) + T)));
    parts.push([start, end]);
    start = end;
  }
  return parts;
}

/** Chrome's own words for what went wrong → what happened, and where in the video */
function explain(e: unknown, t: number): Error {
  const msg = e instanceof Error ? e.message : String(e);
  if (/target closed|session closed|connection closed|disconnected/i.test(msg))
    return new Error(`Chrome closed unexpectedly while recording (at ${clock(t)} in the video). It may have run out of memory: try again, or record with one Chrome (RECORD_WORKERS=1).`);
  if (/timed out/i.test(msg))
    return new Error(`The video stopped responding while recording (at ${clock(t)} in the video). The computer may be short of memory: close other programs and try again, or record with one Chrome (RECORD_WORKERS=1).`);
  return e instanceof Error ? e : new Error(msg);
}

// ── Chrome ──

async function chromePath() {
  const set = process.env.CHROME_PATH;
  for (const p of set ? [set] : CHROME_PATHS) if (await exists(p)) return p;
  throw new Error(set ? `CHROME_PATH points to ${set}, which doesn't exist.` : "Chrome isn't installed. Install Google Chrome, or set CHROME_PATH to a Chrome or Chromium program.");
}

async function launchChrome() {
  return puppeteer.launch({
    executablePath: await chromePath(),
    headless: true,
    protocolTimeout: PROTOCOL_TIMEOUT_MS,
    defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
    args: [
      ...(process.env.RECORD_GPU === "0" ? ["--disable-gpu"] : GPU_ARGS),
      // software drawing when there's no usable graphics chip (Chrome stops doing that by itself soon)
      "--enable-unsafe-swiftshader",
      // clips are decoded in software: with the graphics chip on, hardware decoding failed now and then (a clip went
      // blank); software decoding is fast enough for these clips
      "--disable-accelerated-video-decode",
      // the same colours on every machine
      "--force-color-profile=srgb",
    ],
  });
}

async function closeChrome(browser: Browser) {
  await Promise.race([browser.close().catch(() => {}), new Promise((r) => setTimeout(r, 5_000))]);
  browser.process()?.kill("SIGKILL");
}

/** WebGL on the graphics chip, not in software (checked on the blank first page) */
async function drawsWithGpu(browser: Browser) {
  const [page] = await browser.pages();
  const renderer = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const name = gl ? String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : "";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  });
  return !!renderer && !/swiftshader|llvmpipe|softpipe|software/i.test(renderer);
}

/** the recording page in the window's only tab (Chrome doesn't draw tabs in the background) */
async function openRecording(browser: Browser, url: string, warnings: Warnings): Promise<Page> {
  const [page] = await browser.pages();
  page.on("pageerror", (e) => warnings.add(`The video had a script error: ${(e as Error).message}`));
  page.on("console", (m) => {
    if ((m.type() === "warn" || m.type() === "error") && m.text().startsWith("[prompt-motion]")) warnings.add(m.text());
  });
  // recording only reads: nothing in the page can save or send anything
  await page.setRequestInterception(true);
  page.on("request", (r) => void (r.method() === "GET" || r.method() === "HEAD" ? r.continue() : r.abort("blockedbyclient")).catch(() => {}));

  const res = await page.goto(url, { waitUntil: "load", timeout: LOAD_TIMEOUT_MS });
  if (!res?.ok()) {
    const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `The video didn't open (${res?.status() ?? "no answer"} from ${url}).`);
  }
  await page.waitForFunction(() => !!(window as RecordWindow).PromptMotion?.record, { timeout: LOAD_TIMEOUT_MS }).catch(() => {
    throw new Error("The video opened but didn't start recording mode (a script error in the page?).");
  });
  await page.bringToFront();
  // the frame clock starts now, right after loading in every Chrome (effects that began while the page loaded are
  // then at the same point in each part)
  await page.evaluate(() => (window as RecordWindow).PromptMotion!.record!.frame(0));
  return page;
}

// ── ffmpeg ──

/** ffmpeg reading JPEG pictures on its input and writing them as H.264 (a part of the video, without sound) */
function encodeJpegs(file: string, fps: number, width: number, height: number) {
  return ffmpeg([
    ...["-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(fps), "-i", "pipe:0"],
    // JPEG colours (BT.601, full range) → standard HD video colours (BT.709, TV range), labelled so players agree
    ...["-vf", `scale=${width}:${height}:out_color_matrix=bt709:out_range=tv,format=yuv420p`],
    ...["-c:v", "libx264", "-preset", "medium", "-crf", String(CRF), "-r", String(fps)],
    // a part gets ~5 pictures a second: 4 threads and a shorter look-ahead still make ~20, in 400 MB instead of 1 GB
    ...["-threads", "4", "-x264-params", "rc-lookahead=20"],
    ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"],
    ...["-f", "mp4", file],
  ]);
}

// ── helpers ──

const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );

const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

/** warnings without repeats; a clip that's late for many pictures is one line */
class Warnings {
  private readonly lines = new Set<string>();
  private readonly lateAt = new Map<string, { first: number; count: number }>();
  add(line: string) {
    if (this.lines.size < MAX_WARNINGS) this.lines.add(line.slice(0, 300));
  }
  late(what: string, t: number) {
    const l = this.lateAt.get(what);
    // parts record at the same time: keep the earliest
    if (l) Object.assign(l, { first: Math.min(l.first, t), count: l.count + 1 });
    else this.lateAt.set(what, { first: t, count: 1 });
  }
  list() {
    const late = [...this.lateAt].map(([what, l]) => `${what} wasn't ready in time for ${l.count} picture${l.count > 1 ? "s" : ""} (first at ${clock(l.first)}).`);
    return [...this.lines, ...late].slice(0, MAX_WARNINGS);
  }
}
