import "server-only";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import puppeteer, { type Browser } from "puppeteer-core";
import { exec, one } from "@/lib/db";
import { checkFfmpeg, ffmpeg, type Ffmpeg } from "@/lib/mp4/ffmpeg";
import { buildFolder } from "./build";
import { DesignError } from "./designs";
import { STUDIO3D_DIR } from "./media";
import type { VideoJob } from "./scene-types";

/**
 * 3D Studio · the walkthrough video, made on the server: a hidden Chrome opens the design's build in recording mode
 * (?record=<seconds>), moves it one frame at a time, and each picture goes into ffmpeg. One at a time: it is heavy.
 */

const FPS = 30;
export const VIDEO_SECONDS = [10, 20, 30, 60];
export const VIDEO_HEIGHTS = [720, 1080];
const CHROMES = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"];

interface Running {
  designId: string;
  progress: number;
  stop: AbortController;
}
declare global {
  var __pmStudio3dVideo: Running | null | undefined;
}

interface Row {
  status: VideoJob["status"];
  error: string | null;
  file: string | null;
  seconds: number;
  height: number;
  created_at: string;
}

export async function videoJob(userId: string, designId: string): Promise<VideoJob | null> {
  const r = await one<Row>(`SELECT v.* FROM studio3d_videos v JOIN studio3d_designs d ON d.id = v.design_id WHERE v.design_id = $1 AND d.user_id = $2`, [designId, userId]);
  if (!r) return null;
  const now = globalThis.__pmStudio3dVideo;
  const alive = now?.designId === designId;
  const lost = r.status === "running" && !alive;
  return {
    status: lost ? "failed" : r.status,
    progress: alive ? now.progress : 0,
    error: lost ? "The server restarted while it was being made. Start it again." : r.error,
    url: r.status === "done" ? `/api/3d/designs/${designId}/video/file?v=${Date.parse(r.created_at)}` : null,
    seconds: r.seconds,
    height: r.height,
    createdAt: r.created_at,
  };
}

export async function videoFile(userId: string, designId: string): Promise<{ file: string; title: string } | null> {
  const r = await one<{ file: string; title: string }>(`SELECT v.file, d.title FROM studio3d_videos v JOIN studio3d_designs d ON d.id = v.design_id WHERE v.design_id = $1 AND d.user_id = $2 AND v.status = 'done'`, [designId, userId]);
  return r && { file: path.join(STUDIO3D_DIR, r.file), title: r.title };
}

export async function startVideo(userId: string, designId: string, seconds: number, height: number) {
  if (!VIDEO_SECONDS.includes(seconds) || !VIDEO_HEIGHTS.includes(height)) throw new DesignError(400, "invalid_body", "Choose one of the lengths and sizes offered.");
  if (globalThis.__pmStudio3dVideo) throw new DesignError(409, "busy", "Another walkthrough video is being made. Try again when it's done.");
  const run: Running = { designId, progress: 0, stop: new AbortController() };
  globalThis.__pmStudio3dVideo = run;
  try {
    await checkFfmpeg().catch((e: Error) => {
      throw new DesignError(503, "no_ffmpeg", e.message);
    });
    const build = await buildFolder(userId, designId);
    await exec(
      `INSERT INTO studio3d_videos (design_id, status, seconds, height) VALUES ($1, 'running', $2, $3)
       ON CONFLICT (design_id) DO UPDATE SET status = 'running', error = NULL, file = NULL, seconds = excluded.seconds, height = excluded.height, created_at = now()`,
      [designId, seconds, height],
    );
    const file = path.join("videos", `${designId}.mp4`);
    void record(build, path.join(STUDIO3D_DIR, file), seconds, height, run)
      .then(() => exec(`UPDATE studio3d_videos SET status = 'done', file = $2 WHERE design_id = $1`, [designId, file]))
      .catch(async (e: Error) => {
        const why = run.stop.signal.aborted ? "Stopped." : e.message;
        if (!run.stop.signal.aborted) console.error("[studio3d] walkthrough video failed:", e);
        await exec(`UPDATE studio3d_videos SET status = 'failed', error = $2 WHERE design_id = $1`, [designId, why.slice(0, 400)]);
      })
      .catch((e) => console.error("[studio3d] couldn't save the video's state:", e))
      .finally(() => (globalThis.__pmStudio3dVideo = null));
  } catch (e) {
    globalThis.__pmStudio3dVideo = null;
    throw e;
  }
}

export function stopVideo(designId: string): boolean {
  const now = globalThis.__pmStudio3dVideo;
  if (now?.designId !== designId) return false;
  now.stop.abort();
  return true;
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm" };

/** The build on an address only this computer can open, while the recording runs. */
async function serve(build: { files: { to: string; from: string }[]; game: string }): Promise<http.Server> {
  const files = new Map(build.files.map((f) => [`/${f.to}`, f.from]));
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const p = url === "/" ? "/index.html" : url;
    if (p === "/game.json") return void res.writeHead(200, { "content-type": "application/json" }).end(build.game);
    const from = files.get(p);
    if (!from) return void res.writeHead(404).end();
    const size = fs.statSync(from).size;
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end) return void res.writeHead(416, { "content-range": `bytes */${size}` }).end();
    res.writeHead(range ? 206 : 200, { "content-type": TYPES[path.extname(from).toLowerCase()] ?? "application/octet-stream", "content-length": end - start + 1, "accept-ranges": "bytes", ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
    fs.createReadStream(from, { start, end }).on("error", () => res.destroy()).pipe(res);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return server;
}

type RecordWindow = Window & { studio3d?: { ready: Promise<void>; frame: (t: number) => Promise<void> } };

/** whether this browser draws 3D on a graphics chip */
async function onChip(browser: Browser): Promise<boolean> {
  const [page] = await browser.pages();
  const name = await page.evaluate(() => {
    const g = document.createElement("canvas").getContext("webgl2");
    const info = g?.getExtension("WEBGL_debug_renderer_info");
    return g ? String(g.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : "";
  });
  return !!name && !/swiftshader|llvmpipe/i.test(name);
}

async function record(build: Awaited<ReturnType<typeof buildFolder>>, out: string, seconds: number, height: number, run: Running) {
  const { signal } = run.stop;
  const width = Math.round((height * 16) / 9);
  const part = `${out}.part`;
  const chrome = process.env.CHROME_PATH || CHROMES.find((p) => fs.existsSync(p));
  if (!chrome) throw new Error("Chrome isn't installed on the server. Install Google Chrome, or set CHROME_PATH.");
  await fs.promises.mkdir(path.dirname(out), { recursive: true });
  const server = await serve(build);
  let browser: Browser | null = null;
  let enc: Ffmpeg | null = null;
  const halt = () => {
    enc?.kill();
    void browser?.close().catch(() => {});
  };
  signal.addEventListener("abort", halt, { once: true });
  try {
    signal.throwIfAborted();
    // Vulkan reaches graphics chips that EGL doesn't in a hidden browser; without a chip it is drawn in software, slowly
    const linux = process.env.RECORD_GPU !== "0" && process.platform === "linux";
    const ways = linux ? [["--enable-gpu", "--use-angle=vulkan", "--enable-features=Vulkan"], ["--enable-gpu", "--use-gl=angle", "--use-angle=gl-egl"]] : [[]];
    for (const [i, gpu] of ways.entries()) {
      browser = await puppeteer.launch({
        executablePath: chrome,
        headless: true,
        protocolTimeout: 180_000,
        defaultViewport: { width, height, deviceScaleFactor: 1 },
        args: [...gpu, "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader", "--force-color-profile=srgb", "--autoplay-policy=no-user-gesture-required"],
      });
      if (i === ways.length - 1 || (await onChip(browser))) break;
      await browser.close();
    }
    if (!browser) throw new Error("Chrome didn't start.");
    signal.throwIfAborted();
    const [page] = await browser.pages();
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // the page can only load the build itself: nothing it does reaches the app or the internet
    await page.setRequestInterception(true);
    page.on("request", (r) => void (/^(blob|data):/.test(r.url()) || r.url().startsWith(`${origin}/`) ? r.continue() : r.abort("blockedbyclient")).catch(() => {}));
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push((e as Error).message));
    await page.goto(`${origin}/?record=${seconds}`, { waitUntil: "load", timeout: 60_000 });
    await page.waitForFunction(() => !!(window as RecordWindow).studio3d, { timeout: 60_000 }).catch(() => {
      throw new Error(`The scene didn't open for recording${errors[0] ? `: ${errors[0]}` : "."}`);
    });
    await page.evaluate(() => (window as RecordWindow).studio3d!.ready);
    enc = ffmpeg([
      ...["-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(FPS), "-i", "pipe:0"],
      ...["-vf", `scale=${width}:${height}:out_color_matrix=bt709:out_range=tv,format=yuv420p`],
      ...["-c:v", "libx264", "-preset", "medium", "-crf", "19", "-threads", "4"],
      ...["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"],
      ...["-movflags", "+faststart", "-f", "mp4", part],
    ]);
    const cdp = await page.createCDPSession();
    const frames = seconds * FPS;
    for (let f = 0; f < frames; f++) {
      signal.throwIfAborted();
      await page.evaluate((t) => (window as RecordWindow).studio3d!.frame(t), f / FPS);
      const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 93, optimizeForSpeed: true });
      await enc.write(Buffer.from(shot.data, "base64"));
      run.progress = (f + 1) / frames;
    }
    await enc.finish();
    await fs.promises.rename(part, out);
  } finally {
    signal.removeEventListener("abort", halt);
    enc?.kill();
    await browser?.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    await fs.promises.rm(part, { force: true });
  }
}
