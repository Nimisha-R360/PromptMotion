// Renders the BLUNT splat with three.js + Spark in headless Chrome, frame by frame,
// then encodes the frames to MP4 with ffmpeg.
// Usage: node render.mjs [frames]   (default: 150 = 5s at 30fps)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const FPS = 30;
const FRAMES = Number(process.argv[2] ?? 150);
const W = 1280, H = 636; // source crop is 1376x684 (~2.01:1); even height for H.264

// PLY made with `--no-normalize`, so the photo's camera is exactly at the origin.
// From BLUNT's log: focal 963px on a 684px-tall image. Dog measured at ~1.67 units away.
const cfg = {
  ply: "/work/dog_splat.ply",
  backdrop: "/work/dog.png",
  fovY: (2 * Math.atan(342 / 963) * 180) / Math.PI,
  start: [0, 0, 0],
  lookAt: [0, 0, -1.67], // three.js looks down -z
  push: 0.25,  // move in ~15% of the way to the dog
  drift: 0.03, // drift right, from 0 at the first frame
};

const MIME = { ".html": "text/html", ".js": "text/javascript", ".ply": "application/octet-stream", ".wasm": "application/wasm", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "Content-Type": MIME[path.extname(p)] ?? "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  // Use the Intel iGPU through ANGLE/Vulkan (software SwiftShader takes ~10-60s per frame).
  args: ["--use-angle=vulkan", "--enable-features=Vulkan", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({ viewport: { width: W, height: H } });
page.on("console", (m) => console.log("[page]", m.text()));
page.on("pageerror", (e) => console.error("[page error]", e.message));

const url = `http://127.0.0.1:${port}/render.html?w=${W}&h=${H}&cfg=${encodeURIComponent(JSON.stringify(cfg))}`;
await page.goto(url);
await Promise.race([
  page.waitForFunction(() => window.ready === true, null, { timeout: 300_000 }),
  new Promise((_, rej) => page.once("pageerror", rej)),
]);

const framesDir = path.join(ROOT, "frames");
fs.rmSync(framesDir, { recursive: true, force: true });
fs.mkdirSync(framesDir);

const t0 = Date.now();
for (let i = 0; i < FRAMES; i++) {
  const t = FRAMES === 1 ? 0 : i / (FRAMES - 1);
  const dataUrl = await page.evaluate((t) => window.renderFrame(t), t);
  fs.writeFileSync(path.join(framesDir, `f${String(i).padStart(4, "0")}.png`), Buffer.from(dataUrl.split(",")[1], "base64"));
  if (i % 10 === 0) console.log(`frame ${i + 1}/${FRAMES}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
await browser.close();
server.close();

if (FRAMES > 1) {
  const out = path.join(ROOT, "dog_blunt_demo.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", path.join(framesDir, "f%04d.png"),
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart", out], { stdio: "inherit" });
  console.log("wrote", out);
}
