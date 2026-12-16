import "server-only";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brandAsset, getBrand } from "@/lib/brand";
import { DATA_DIR } from "@/lib/db";
import { recordVideo } from "@/lib/mp4/record";
import { chooseItem, chosenItem, filmDir, updateItem, type FilmItemRow } from "./data";
import { syncFilmSlidesQuietly } from "./project-link";
import { COUNT_LANDS, graphicScene, GRAPHIC_FPS, OWN_PIECES, type GraphicBrand, type GraphicScene } from "./graphic-scene";
import type { Film, FilmAspect, FilmGraphic, FilmShot } from "./types";

/**
 * Graphic shots: a shot whose message is words or numbers (a headline, a counter, a price drop, an offer card) is
 * drawn by one of the library's animations (lib/film/graphic-scene.ts says which, with the shot's exact words and
 * the brand's colour and logo) and recorded into a clip by the same recorder as the slides' MP4 export (Chrome +
 * ffmpeg). No AI and no credits: the words are always sharp and spelled exactly as the plan says.
 *
 * A graphic shot gets its items like a filmed one, so the storyboard, the videos step and the finished film treat it
 * the same: its "frame" is a still of the graphic once it has fully appeared, its "clip" the recording. Both are
 * "local" items with the model "graphic" (no kie.ai task; the checker skips them). Recordings are cached by what they
 * show, so the clip step reuses the one the storyboard made.
 */

export const GRAPHIC_MODEL = "graphic";
/** change when the pieces or their props change: older recordings in the cache aren't used */
const VERSION = 7;
/** the app's own pieces and bars: Inter from Google Fonts (the system's sans-serif when it can't load) */
const FONT = "'Inter',system-ui,-apple-system,'Segoe UI',sans-serif";
const REMOCN = path.join(process.cwd(), "runtime-dist", "remocn");
const CACHE = path.join(DATA_DIR, "cache", "graphics");
const run = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

const inline = (code: string) => code.replace(/<\/script/gi, "<\\/script");
const escapeHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function bundle(id: string): string {
  const file = id === "host" ? path.join(REMOCN, "host.js") : path.join(REMOCN, "c", `${id}.js`);
  if (!/^[a-z0-9-]+$/.test(id) || !fs.existsSync(file)) throw new Error(`The animation "${id}" isn't built. Run \`npm run build:runtime\` in backend.`);
  return inline(fs.readFileSync(file, "utf8"));
}

/**
 * The recording page: the phone on the shared ground, the brand's app bar on its screen and the piece (and the
 * confetti over everything) mounted with its props, moved one picture at a time by the recorder through
 * `window.PromptMotion.record` (the same interface as the slides' recording mode, runtime/record.ts).
 */
export function graphicPage(scene: GraphicScene, brand: { logo: string | null; name: string }, backdrop: string | null = null): string {
  const { width, height, phone, screen, bars, box, compositionWidth: cw, compositionHeight: ch, frames } = scene;
  const opts = JSON.stringify({ width: cw, height: ch, fps: GRAPHIC_FPS, durationInFrames: frames });
  const fxOpts = JSON.stringify({ width: Math.round(width * 1.5), height: Math.round(height * 1.5), fps: GRAPHIC_FPS, durationInFrames: frames });
  const accent = String(scene.props.accent ?? "#6D4AFF");
  const mix = (pct: number, other = "transparent") => `color-mix(in oklab, ${accent} ${pct}%, ${other})`;
  // every graphic of every film draws on this same ground, tinted with the brand's colour (the pieces' own grounds
  // are switched off: background "transparent"), so graphics that follow each other look like one video
  const ground = [
    `radial-gradient(58% 62% at 24% 22%, ${mix(42)} 0%, transparent 72%)`,
    `radial-gradient(62% 66% at 80% 82%, ${mix(30)} 0%, transparent 72%)`,
    `radial-gradient(95% 85% at 50% 50%, ${mix(12, "#0d0c18")} 0%, #08070f 78%)`,
  ].join(", ");
  // the app's screen: the same colours, a little deeper
  const screenGround = [`radial-gradient(90% 55% at 50% 30%, ${mix(34)} 0%, transparent 75%)`, `linear-gradient(180deg, ${mix(14, "#0c0b16")} 0%, #07060d 100%)`].join(", ");
  const bezel = screen.x - phone.x;
  const at = (b: { x: number; y: number }, from: { x: number; y: number }) => ({ x: b.x - from.x, y: b.y - from.y });
  const inScreen = at(box, screen);
  const statusFs = Math.round(bars.status * 0.4);
  const islandW = Math.round(screen.w * 0.3);
  const islandH = Math.round(bars.status * 0.5);
  const pad = Math.round(screen.w * 0.07);
  const brandMark = brand.logo
    ? `<img src="${brand.logo}" alt="" style="height:${Math.round(bars.app * 0.5)}px;max-width:${Math.round(screen.w * 0.5)}px;object-fit:contain">`
    : brand.name
      ? `<span style="font:700 ${Math.round(bars.app * 0.34)}px/1 ${FONT};color:#fff;letter-spacing:-0.01em">${escapeHtml(brand.name)}</span>`
      : "";
  const own = OWN_PIECES.includes(scene.component);
  const p = scene.props as { words?: string; sub?: string; wordsPx?: number; subPx?: number; label?: string; numPx?: number; labelPx?: number };
  const words = escapeHtml(p.words ?? "");
  const sub = escapeHtml(p.sub ?? "");
  const wordsPx = p.wordsPx ?? 40;
  const subPx = p.subPx ?? 14;
  const radius = Math.round(box.w * 0.06);
  const cardPad = Math.round(box.w * 0.075);
  const ownPiece =
    scene.component === "app-headline"
      ? `<div id="hl" style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:0 7%;box-sizing:border-box">${
          sub ? `<div id="hl-sub" style="font:700 ${subPx}px/1.25 ${FONT};letter-spacing:.14em;text-transform:uppercase;color:${mix(45, "#fff")};margin-bottom:${Math.round(subPx * 0.9)}px;opacity:0">${sub}</div>` : ""
        }<div id="hl-words" style="font:800 ${wordsPx}px/1.04 ${FONT};letter-spacing:-0.025em;overflow-wrap:anywhere;background:linear-gradient(100deg,transparent 38%,rgba(255,255,255,.95) 50%,transparent 62%),linear-gradient(180deg,#fff 30%,${mix(45, "#fff")} 100%);background-size:300% 100%,100% 100%;background-position:150% 0,0 0;background-repeat:no-repeat;-webkit-background-clip:text;background-clip:text;color:transparent;opacity:0">${words}</div></div>`
      : scene.component === "app-offer"
        ? `<div id="of" style="position:absolute;left:7%;right:7%;top:50%;border-radius:${radius}px;padding:${cardPad}px;box-sizing:border-box;color:#fff;overflow:hidden;opacity:0;background:linear-gradient(140deg,${mix(78, "#fff")} 0%,${accent} 45%,${mix(60, "#000")} 100%);box-shadow:0 ${Math.round(radius * 0.8)}px ${Math.round(radius * 2.6)}px ${mix(45)},inset 0 0 0 1px rgba(255,255,255,.25)"><div style="font:800 ${wordsPx}px/1.06 ${FONT};letter-spacing:-0.02em;overflow-wrap:anywhere">${words}</div>${
            sub
              ? `<div style="border-top:${Math.max(1, Math.round(subPx * 0.12))}px dashed rgba(255,255,255,.45);margin:${Math.round(cardPad * 0.7)}px 0 ${Math.round(cardPad * 0.55)}px"></div><div style="font:500 ${subPx}px/1.35 ${FONT};color:rgba(255,255,255,.92)">${sub}</div>`
              : ""
          }<div id="of-shine" style="position:absolute;top:-20%;bottom:-20%;left:0;width:45%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.4),transparent);transform:translateX(-160%) skewX(-12deg)"></div></div>`
        : scene.component === "app-count"
          ? `<div id="ct" style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:0 7%;box-sizing:border-box;opacity:0">${
              sub ? `<div style="font:600 ${subPx}px/1.25 ${FONT};letter-spacing:.06em;color:${mix(40, "#fff")};margin-bottom:${Math.round(subPx * 0.8)}px">${sub}</div>` : ""
            }<div id="ct-num" style="font:800 ${p.numPx ?? 60}px/1 ${FONT};letter-spacing:-0.03em;font-variant-numeric:tabular-nums;color:#fff;white-space:nowrap">${escapeHtml(Number(scene.props.from ?? 0).toLocaleString("en-US"))}</div>${
              p.label ? `<div style="font:600 ${p.labelPx ?? 16}px/1.2 ${FONT};color:${mix(40, "#fff")};margin-top:${Math.round((p.labelPx ?? 16) * 0.5)}px">${escapeHtml(p.label)}</div>` : ""
            }</div>`
          : "";
  // the app's own pieces, moved by the frame clock: the headline pops in and a light sweeps its words; the offer
  // card slides up, then a light sweeps across it
  const ownFrame =
    scene.component === "app-headline"
      ? `const u = f * ${Number(scene.props.speed) || 1};
      const k = (a, b) => Math.min(1, Math.max(0, (u - a) / (b - a)));
      const back = (x) => 1 + 2.2 * Math.pow(x - 1, 3) + 1.2 * Math.pow(x - 1, 2);
      const w = document.getElementById("hl-words"), s = document.getElementById("hl-sub");
      w.style.opacity = String(k(4, 9));
      w.style.transform = "scale(" + (0.6 + 0.4 * back(k(4, 18))).toFixed(4) + ")";
      w.style.filter = "blur(" + ((1 - k(4, 13)) * 10).toFixed(2) + "px)";
      w.style.backgroundPosition = (150 - 200 * k(18, 36)).toFixed(1) + "% 0, 0 0";
      if (s) { s.style.opacity = String(k(12, 22)); s.style.transform = "translateY(" + ((1 - k(12, 22)) * 12).toFixed(2) + "px)"; }`
      : scene.component === "app-offer"
        ? `const u = f * ${Number(scene.props.speed) || 1};
      const k = (a, b) => Math.min(1, Math.max(0, (u - a) / (b - a)));
      const rise = 1 - Math.pow(1 - k(2, 16), 3);
      const card = document.getElementById("of");
      card.style.opacity = String(rise);
      card.style.transform = "translateY(calc(-50% + " + ((1 - rise) * 40).toFixed(2) + "px)) scale(" + (0.9 + 0.1 * rise).toFixed(4) + ")";
      document.getElementById("of-shine").style.transform = "translateX(" + (-160 + 420 * k(18, 40)).toFixed(1) + "%) skewX(-12deg)";`
        : scene.component === "app-count"
          ? `const u = f * ${Number(scene.props.speed) || 1};
      const k = (a, b) => Math.min(1, Math.max(0, (u - a) / (b - a)));
      const from = ${Number(scene.props.from) || 0}, to = ${Number(scene.props.to) || 0};
      // counts on a round step (10 for a count of a thousand), so the last digits don't flicker; lands exactly on it
      const step = Math.pow(10, Math.max(0, Math.floor(Math.log10(Math.max(1, to - from))) - 2));
      const p = k(6, ${COUNT_LANDS});
      const ease = 1 - Math.pow(1 - p, 3);
      const n = p >= 1 ? to : Math.min(to, from + Math.round(((to - from) * ease) / step) * step);
      const box = document.getElementById("ct"), num = document.getElementById("ct-num");
      box.style.opacity = String(k(0, 6));
      num.textContent = n.toLocaleString("en-US");
      // a pop when it lands
      const pop = k(${COUNT_LANDS}, ${COUNT_LANDS + 12});
      num.style.transform = "scale(" + (1 + 0.12 * Math.sin(Math.PI * pop)).toFixed(4) + ")";
      num.style.color = pop > 0 && pop < 1 ? "color-mix(in oklab, ${accent} " + Math.round(45 * Math.sin(Math.PI * pop)) + "%, #fff)" : "#fff";`
          : "";
  const cap = scene.caption
    ? `<div id="cap" style="position:absolute;left:8%;right:8%;top:${scene.caption.top}%;text-align:center;font:500 ${Math.max(11, Math.round(box.w * 0.055))}px/1.3 system-ui,-apple-system,'Segoe UI',sans-serif;color:rgba(255,255,255,.85);opacity:0">${escapeHtml(scene.caption.text)}</div>`
    : "";
  return `<!doctype html>
<html><head><meta charset="utf-8"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800&display=block"><style>
html,body{margin:0;background:#08070f;overflow:hidden}
#stage{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:#08070f}
#ground{position:absolute;inset:-8%;${backdrop ? `width:116%;height:116%;object-fit:cover;filter:blur(${Math.round(Math.min(width, height) * 0.022)}px) brightness(.6) saturate(1.1)` : `background:${ground}`}}
#phone{position:absolute;left:${phone.x}px;top:${phone.y}px;width:${phone.w}px;height:${phone.h}px;border-radius:${screen.radius + bezel}px;
  background:linear-gradient(155deg,#34343d 0%,#111117 35%,#1b1b22 100%);
  box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.16),0 ${Math.round(height * 0.035)}px ${Math.round(height * 0.09)}px rgba(0,0,0,.6),0 0 ${Math.round(height * 0.16)}px ${mix(40)}}
#screen{position:absolute;left:${bezel}px;top:${bezel}px;width:${screen.w}px;height:${screen.h}px;border-radius:${screen.radius}px;overflow:hidden;background:${screenGround}}
#status{position:absolute;left:0;right:0;top:0;height:${bars.status}px;display:flex;align-items:center;justify-content:space-between;padding:0 ${Math.round(screen.w * 0.09)}px;font:600 ${statusFs}px/1 ${FONT};color:#fff}
#island{position:absolute;left:50%;top:${Math.round((bars.status - islandH) / 2)}px;width:${islandW}px;height:${islandH}px;margin-left:-${Math.round(islandW / 2)}px;border-radius:${islandH}px;background:#000}
#appbar{position:absolute;left:0;right:0;top:${bars.status}px;height:${bars.app}px;display:flex;align-items:center;padding:0 ${pad}px;border-bottom:1px solid rgba(255,255,255,.08)}
#box{position:absolute;left:${inScreen.x}px;top:${inScreen.y}px;width:${box.w}px;height:${box.h}px}
#main{position:absolute;inset:0}
#home{position:absolute;left:50%;bottom:${Math.round(bars.home * 0.32)}px;width:${Math.round(screen.w * 0.36)}px;margin-left:-${Math.round(screen.w * 0.18)}px;height:${Math.max(3, Math.round(bars.home * 0.13))}px;border-radius:9px;background:rgba(255,255,255,.8)}
#fx{position:absolute;inset:0;pointer-events:none}
/* the headline's own fixed-blue glow: the shared ground replaces it */
#main div[style*="radial-gradient(85% 95%"]{display:none}
</style></head>
<body><div id="stage">${backdrop ? `<img id="ground" src="${backdrop}" alt="">` : `<div id="ground"></div>`}
<div id="phone"><div id="screen">
  <div id="status"><span>9:41</span><span style="display:flex;gap:${Math.max(2, Math.round(statusFs * 0.25))}px;align-items:flex-end">${[0.45, 0.65, 0.85, 1]
    .map((k) => `<i style="display:block;width:${Math.max(2, Math.round(statusFs * 0.18))}px;height:${Math.round(statusFs * 0.8 * k)}px;background:#fff;border-radius:1px"></i>`)
    .join("")}<i style="display:block;margin-left:${Math.round(statusFs * 0.3)}px;width:${Math.round(statusFs * 1.6)}px;height:${Math.round(statusFs * 0.75)}px;border:1.5px solid rgba(255,255,255,.85);border-radius:3px;box-sizing:border-box;padding:1px"><b style="display:block;width:75%;height:100%;background:#fff;border-radius:1px"></b></i></span></div>
  <div id="island"></div>
  <div id="appbar">${brandMark}</div>
  <div id="box"><div id="main">${ownPiece}</div>${cap}</div>
  <div id="home"></div>
</div></div>
<div id="fx"></div></div>
${!own || scene.confetti ? `<script>${bundle("host")}</script>` : ""}
${own ? "" : `<script>${bundle(scene.component)}</script>`}
${scene.confetti ? `<script>${bundle("confetti")}</script>` : ""}
<script>
(() => {
  const P = window.__PMR__;
  const main = ${own ? "null" : `P.mount(document.getElementById("main"), ${JSON.stringify(scene.component)}, ${JSON.stringify(scene.props)}, ${opts})`};
  const fx = ${scene.confetti ? `P.mount(document.getElementById("fx"), "confetti", ${JSON.stringify({ particleCount: 160, seed: 7, ...scene.confetti })}, ${fxOpts})` : "null"};
  if (!main && ${!own}) throw new Error("The animation didn't start.");
  const cap = document.getElementById("cap");
  const painted = () => new Promise((r) => { let done = false; const f = () => { if (!done) { done = true; r(); } }; requestAnimationFrame(f); setTimeout(f, 250); });
  let fontsWaited = false;
  window.PromptMotion = { record: { total: ${frames / GRAPHIC_FPS}, width: ${width}, height: ${height}, voices: [],
    async frame(t) {
      const f = Math.round(t * ${GRAPHIC_FPS});
      if (main) main.seek(f);
      if (fx) fx.seek(f);
      ${ownFrame}
      // the phone and what's behind it stay still: one phone shot dissolves into the next with only its screen changing
      ${scene.caption ? `cap.style.opacity = String(Math.min(1, Math.max(0, (f - ${scene.caption.startFrame}) / 12)));` : ""}
      if (!fontsWaited && document.fonts) { fontsWaited = true; await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 4000))]); }
      await painted();
      await painted();
      return [];
    } } };
})();
</script></body></html>`;
}

/** one recording at a time: each one runs a Chrome (about 0.8 GB) */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function brandForGraphics(): Promise<{ look: GraphicBrand; logo: string | null; logoKey: string }> {
  const brand = await getBrand();
  const asset = brand.logo ? await brandAsset(brand.logo) : null;
  let logo: string | null = null;
  let logoKey = "";
  if (asset?.kind === "logo" && fs.existsSync(asset.file)) {
    const bytes = await fs.promises.readFile(asset.file);
    logo = `data:${asset.mime};base64,${bytes.toString("base64")}`;
    logoKey = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  }
  return { look: { color: brand.colors[0] ?? null, name: brand.name.trim(), logo: !!logo }, logo, logoKey };
}

/**
 * The picture behind a graphic shot's phone: its place's picture (the film's own, from the characters & places step),
 * blurred, as if we look at someone's phone there. null: no place, or its picture isn't made yet (the brand's ground).
 */
export async function graphicBackdrop(filmId: string, shot: FilmShot): Promise<string | null> {
  if (!shot.place) return null;
  const look = await chosenItem(filmId, "look", shot.place);
  return look?.file && fs.existsSync(look.file) ? look.file : null;
}

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/**
 * The graphic recorded as an MP4 (from the cache when the same graphic was recorded before). `backdrop`: a picture to
 * show, blurred, behind the phone (graphicBackdrop).
 */
export async function renderGraphic(graphic: FilmGraphic, aspect: FilmAspect, seconds: number, o: { backdrop?: string | null; signal?: AbortSignal } = {}): Promise<{ file: string; seconds: number }> {
  const brand = await brandForGraphics();
  const scene = graphicScene(graphic, brand.look, aspect, seconds);
  const mime = o.backdrop ? MIME[path.extname(o.backdrop).toLowerCase()] : undefined;
  const bytes = mime ? await fs.promises.readFile(o.backdrop!) : null;
  const backdrop = bytes ? `data:${mime};base64,${bytes.toString("base64")}` : null;
  const behind = bytes ? createHash("sha256").update(bytes).digest("hex").slice(0, 16) : "";
  const key = createHash("sha256").update(JSON.stringify({ VERSION, scene, name: brand.look.name, logo: brand.logoKey, behind })).digest("hex").slice(0, 32);
  const file = path.join(CACHE, `${key}.mp4`);
  const length = scene.frames / GRAPHIC_FPS;
  if (fs.existsSync(file)) return { file, seconds: length };
  return oneAtATime(async () => {
    if (fs.existsSync(file)) return { file, seconds: length };
    await fs.promises.mkdir(CACHE, { recursive: true });
    const page = path.join(CACHE, `${key}.html`);
    await fs.promises.writeFile(page, graphicPage(scene, { logo: brand.logo, name: brand.look.name }, backdrop));
    try {
      const r = await recordVideo({ url: pathToFileURL(page).href, out: file, workers: 1, signal: o.signal });
      return { file, seconds: r.seconds };
    } finally {
      await fs.promises.rm(page, { force: true });
    }
  });
}

/** Make a graphic shot's item: its still for the storyboard, or its clip. Marked done and chosen, at no cost. */
export async function graphicItem(film: Film, row: FilmItemRow): Promise<void> {
  const shot = film.plan?.shots.find((s) => s.id === row.target);
  if (!shot?.graphic) throw new Error("This shot is no longer a graphic in the shot list.");
  if (row.kind !== "frame" && row.kind !== "clip") throw new Error("A graphic shot has only a picture and a video.");
  const made = await renderGraphic(shot.graphic, film.aspect, shot.seconds, { backdrop: await graphicBackdrop(film.id, shot) });
  const dir = filmDir(film.id);
  await fs.promises.mkdir(dir, { recursive: true });
  let file: string;
  if (row.kind === "frame") {
    // the graphic once it has fully appeared
    file = path.join(dir, `frame-${row.id}.jpg`);
    const at = Math.max(0, made.seconds - 0.2).toFixed(2);
    await run(FFMPEG, ["-v", "error", "-y", "-ss", at, "-i", made.file, "-frames:v", "1", "-q:v", "2", file], { timeout: 60_000 });
  } else {
    file = path.join(dir, `clip-${row.id}.mp4`);
    await fs.promises.copyFile(made.file, file);
  }
  await updateItem(row.id, { status: "done", file, mime: row.kind === "frame" ? "image/jpeg" : "video/mp4", credits: 0, error: null, ...(row.kind === "clip" ? { seconds: made.seconds } : {}) });
  await chooseItem(film.id, row.id);
  // … and the shot's slide in the film's project shows it
  syncFilmSlidesQuietly(film.id);
}
