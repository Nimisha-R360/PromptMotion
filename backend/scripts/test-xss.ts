// Headless-Chrome XSS regression test: slide text must always render as text, never run as code.
// Every registry component gets HTML/script payloads in every text field, then every scene is scrubbed;
// the test fails if any payload executes. A control payload checks that the detector itself works.
// Usage: npx tsx scripts/test-xss.ts   (or: npm run test:xss, which rebuilds the runtime first)
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { COMPONENTS } from "../runtime/registry";
import { demoVideo } from "../runtime/demo";
import type { VideoSpec } from "../runtime/types";
import { composeHtml } from "../lib/compose";

declare global {
  interface Window {
    __xss?: number;
  }
}

const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const outDir = path.join(process.cwd(), "data", "test-output");
fs.mkdirSync(outDir, { recursive: true });

const HIT = "window.__xss=(window.__xss||0)+1";
const PAYLOADS = [
  `<img src=x onerror="${HIT}">`,
  `<svg onload="${HIT}"></svg>`,
  // already-escaped text must not be decoded back into markup
  `&lt;img src=x onerror="${HIT}"&gt;`,
];
const TEXT_KEYS = /^(title|subtitle|body|text|heading|label|caption|quote|author|name|value)$/i;
const LIST_KEYS = /^(bullets|points)$/i;

/** Put the payloads into every text field of a slide (component ids in `animations` are left alone). */
function inject(v: unknown, key = ""): unknown {
  if (typeof v === "string") return TEXT_KEYS.test(key) ? `${v.slice(0, 12)} ${PAYLOADS.join(" ")}` : v;
  if (Array.isArray(v)) return v.map((x) => (typeof x === "string" && LIST_KEYS.test(key) ? `${x.slice(0, 10)} ${PAYLOADS[0]}` : inject(x, key)));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "animations" ? x : inject(x, k)]));
  return v;
}

const slides = COMPONENTS.flatMap((c) => demoVideo(c.id)!.slides).map((s) => inject(s) as typeof s);
const owners = COMPONENTS.flatMap((c) => demoVideo(c.id)!.slides.map(() => c.id));
const spec: VideoSpec = { title: "XSS test", theme: "midnight", slides, autoplay: false };
const file = path.join(outDir, "xss.html");
fs.writeFileSync(file, composeHtml(spec));

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 960, height: 540 });
  await page.goto("file://" + file, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.PromptMotion?.player, { timeout: 30000 });

  const scenes = await page.evaluate(() => window.PromptMotion!.player!.scenes.map((s) => ({ start: s.start, end: s.end })));
  // scenes overlap during transitions, so a hit is reported with the scene it was seen in
  const fired = new Set<string>();
  for (let i = 0; i < scenes.length; i++) {
    for (const dt of [0.05, 0.3, 0.6, 1.2, 2.5, 4]) {
      await page.evaluate((t) => window.PromptMotion!.player!.seek(t), Math.min(scenes[i].end - 0.01, scenes[i].start + dt));
      await settle(40); // let image errors / load events fire
    }
    const hits = await page.evaluate(() => {
      const n = window.__xss ?? 0;
      window.__xss = 0;
      return n;
    });
    if (hits) fired.add(owners[i]);
  }

  // control: a payload inserted as HTML must be detected, or the test proves nothing
  await page.evaluate((p) => document.body.insertAdjacentHTML("beforeend", p), PAYLOADS[0]);
  await settle(300);
  const detectorWorks = await page.evaluate(() => (window.__xss ?? 0) > 0);
  await browser.close();

  console.log(`components: ${COMPONENTS.length}, scenes: ${scenes.length}`);
  if (!detectorWorks) console.log("❌ the detector did not catch the control payload — the test is broken");
  if (fired.size) console.log(`❌ payload executed in scenes of: ${[...fired].join(", ")}`);
  const ok = detectorWorks && !fired.size;
  if (ok) console.log("✅ no component executed an injected payload");
  process.exit(ok ? 0 : 1);
})();
