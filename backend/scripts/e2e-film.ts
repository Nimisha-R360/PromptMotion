/**
 * End-to-end test of an AI video, made the way the team makes one: the director writes the plan from a request (the
 * app's text model, about 5 cents), then every step runs (looks, storyboard pictures, video clips, narration) and the
 * final video is put together with its words on screen, end screen and music. Then the result is checked.
 *
 * Free by default: what kie.ai would make is made on this computer as a practice stand-in (lib/film/practice.ts).
 * --real makes everything with the real kie.ai models, and runs the checker on it; it needs --max-credits N and stops
 * before making anything when the plan's estimate is more than that.
 *
 * It uses its own brand kit (a made-up brand, with app screens, a logo and a music track made here), so the team's
 * kit isn't touched, and deletes the test video and that kit at the end (--keep keeps the video in the app to look
 * at). The finished MP4 is copied to DATA_DIR/e2e/ either way.
 *
 *   npm run e2e:film                                   free run with the default request
 *   npm run e2e:film -- --brief "15 second reel …"     another request
 *   npm run e2e:film -- --real --max-credits 60        real kie.ai models, at most 60 credits
 *   npm run e2e:film -- --keep                         keep the test video in the app
 *
 * Exit code 0 when every check passes, 1 when one fails, 2 when it couldn't run.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { TEST_BRAND } from "@agents/evals/director";
import { DATA_DIR, exec, one, query } from "@/lib/db";
import { addBrandAsset, getBrand, removeBrandAsset, updateBrand } from "@/lib/brand";
import { checkAudio, checkImage } from "@/lib/file-check";
import { chatTurn } from "@/lib/film/chat";
import { checksRunning, chosenItem, createFilm, deleteFilm, getFilm } from "@/lib/film/data";
import { exportFilm } from "@/lib/film/export";
import { startStep } from "@/lib/film/generate";
import { standInPicture } from "@/lib/film/practice";
import { END_CARD_SECONDS } from "@/lib/film/timeline";
import { estimateCredits, isScreenShot, type Film, type FilmItemKind } from "@/lib/film/types";

const run = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

const args = process.argv.slice(2);
const has = (name: string) => args.includes(name);
const value = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const REAL = has("--real");
const MAX_CREDITS = Number(value("--max-credits") ?? 0);
const KEEP = has("--keep");
const BRIEF =
  value("--brief") ??
  "20 second ad for our rewards app: members earn points on every card purchase and redeem them for gift vouchers. One short real-life scene, then our app screens, then the offer: 2X points on gift vouchers till 31 December. End with 'Download now'.";

// the test's own brand kit (lib/brand.ts reads BRAND_KIT_KEY) and, unless --real, the practice stand-ins
process.env.BRAND_KIT_KEY = "brand.kit.e2e";
if (!REAL) process.env.FILM_PRACTICE = "1";

const BRAND = TEST_BRAND;
const SCREENS = [
  ["Home", "Home screen: points balance 12,450 at the top and recent card purchases, each showing the points it earned"],
  ["Redeem", "Redeem screen: a grid of gift vouchers from shopping, food and travel brands, each with its points cost"],
  ["Voucher", "Voucher screen: the chosen voucher with a big Redeem button and the points it costs"],
] as const;

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` (${detail})` : ""}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** the test brand: its words, a logo, three app screens and a music track, all made here (and checked like uploads) */
async function setUpBrand() {
  await updateBrand(BRAND);
  const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><circle cx="200" cy="200" r="190" fill="#FFC233"/><text x="200" y="235" font-family="sans-serif" font-size="110" font-weight="bold" fill="#5B2EFF" text-anchor="middle">P+</text></svg>`;
  const logo = await sharp(Buffer.from(logoSvg)).png().toBuffer();
  await addBrandAsset("logo", logo, { ...(await checkImage(logo)), note: "" });
  for (const [title, note] of SCREENS) {
    const png = await sharp(await standInPicture("9:16", `${BRAND.name} · ${title}`, note)).png().toBuffer();
    await addBrandAsset("screen", png, { ...(await checkImage(png)), note });
  }
  const tmp = path.join(DATA_DIR, "e2e", "track.mp3");
  await fs.promises.mkdir(path.dirname(tmp), { recursive: true });
  // a simple two-note tune, 30 seconds
  await run(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=30", "-f", "lavfi", "-i", "sine=frequency=495:duration=30", "-filter_complex", "amix=inputs=2,volume=2", "-c:a", "libmp3lame", tmp]);
  const mp3 = await fs.promises.readFile(tmp);
  const track = await checkAudio(mp3);
  await addBrandAsset("music", mp3, { mime: track.mime, ext: track.ext, note: "Test track", seconds: track.seconds });
  await fs.promises.rm(tmp, { force: true });
}

async function removeTestBrand() {
  const kit = await getBrand();
  for (const id of [kit.logo, ...kit.screens.map((s) => s.id), ...kit.music.map((m) => m.id)]) if (id) await removeBrandAsset(id);
  await exec(`DELETE FROM app_settings WHERE key = $1`, [process.env.BRAND_KIT_KEY]);
}

/** wait until nothing of `kind` is being made or checked */
async function settle(filmId: string, kind: FilmItemKind): Promise<Film> {
  const limit = Date.now() + (REAL ? 20 : 3) * 60_000;
  for (;;) {
    const film = (await getFilm(filmId))!;
    const busy = film.items.some((i) => i.kind === kind && i.status === "running") || (await checksRunning(filmId)).length > 0;
    if (!busy) return film;
    if (Date.now() > limit) throw new Error(`${kind} items were still running after ${REAL ? 20 : 3} minutes`);
    await sleep(REAL ? 10_000 : 1_000);
  }
}

async function probe(file: string) {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", file]);
  return JSON.parse(stdout) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };
}

/** the average colour of the top-left corner of the frame at `at` seconds */
async function cornerColour(file: string, at: number): Promise<[number, number, number]> {
  const { stdout } = await run(FFMPEG, ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"], { encoding: "buffer", maxBuffer: 50 * 1024 * 1024 });
  const { channels } = await sharp(stdout).extract({ left: 0, top: 0, width: 40, height: 40 }).stats();
  return [channels[0].mean, channels[1].mean, channels[2].mean].map(Math.round) as [number, number, number];
}

/** how loud a stretch of the video's sound is, in dB (-91 = silence) */
async function loudness(file: string, at: number, seconds: number): Promise<number> {
  const { stderr } = await run(FFMPEG, ["-v", "info", "-ss", String(at), "-t", String(seconds), "-i", file, "-af", "volumedetect", "-vn", "-f", "null", "-"]);
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)?.[1] ?? -91);
}

void (async () => {
  const started = new Date();
  let filmId: string | null = null;
  let code = 0;
  console.log(`End-to-end video test: ${REAL ? `REAL kie.ai models, at most ${MAX_CREDITS} credits` : "practice stand-ins (no kie.ai credits)"}`);
  if (REAL && !(MAX_CREDITS > 0)) {
    console.error("--real spends kie.ai credits: add --max-credits N (the most it may spend).");
    process.exit(2);
  }
  try {
    const owner = await one<{ id: string }>(`SELECT id FROM users ORDER BY created_at LIMIT 1`);
    if (!owner) throw new Error("There's no user to own the test video: sign in to the app once first.");
    await removeTestBrand(); // left over from a run that was stopped
    step("Test brand kit (its own, not the team's)");
    await setUpBrand();
    const kit = await getBrand();
    check("brand kit set up", !!kit.logo && kit.screens.length === SCREENS.length && kit.music.length === 1, `${kit.screens.length} screens, logo, ${kit.music.length} track`);

    step(`The director writes the plan: "${BRIEF}"`);
    // started the way the app starts one from the home page (client/src/lib/films-api.ts startAi)
    const created = await createFilm({ title: "[E2E test] New film", brief: "", style: "cartoon3d", aspect: "16:9", settings: { targetSeconds: 15 }, userId: owner.id });
    filmId = created.id;
    let film = (await chatTurn(filmId, BRIEF))!;
    const plan = film.plan;
    if (!plan) {
      check("the director wrote a plan", false, `it asked instead: ${film.chat.at(-1)?.text.slice(0, 200)}`);
      throw new Error("no plan");
    }
    // shots that get a picture and a video: filmed ones (kie.ai, or stand-ins) and graphics (made here, free)
    const filmed = plan.shots.filter((s) => !isScreenShot(s));
    const graphics = plan.shots.filter((s) => s.graphic);
    const narrated = plan.shots.filter((s) => s.narration.trim());
    const estimate =
      plan.characters.length * estimateCredits("look", film.settings) +
      plan.shots.reduce((t, s) => t + estimateCredits("frame", film.settings, s) + estimateCredits("clip", film.settings, s), 0) +
      (film.settings.voiceEngine === "local" ? 0 : narrated.reduce((t, s) => t + estimateCredits("voice", film.settings, s), 0));
    console.log(`  ${plan.shots.length} shots (${plan.shots.length - filmed.length} app screens, ${graphics.length} graphics), ${plan.characters.length} looks, ${narrated.length} narrated, about ${estimate} credits for real`);
    check("the director wrote a plan", true, `${plan.shots.length} shots`);
    check("it names the brand", JSON.stringify(plan).includes(BRAND.name));
    check("it has an end screen", !!plan.endCard?.trim(), plan.endCard ?? "");
    check("it uses the real app screens", plan.shots.length - filmed.length > 0, `${plan.shots.length - filmed.length} of ${plan.shots.length}`);
    check("most shots have words on screen", plan.shots.filter((s) => s.onScreen?.trim() || s.graphic).length >= Math.ceil(plan.shots.length / 2));
    check("the offer is a graphic shot", graphics.length > 0, graphics.map((s) => `${s.graphic!.kind}: ${[s.graphic!.from, s.graphic!.to, s.graphic!.words].filter(Boolean).join(" ")}`).join(" | ") || "none");
    if (REAL && estimate > MAX_CREDITS) {
      check("the plan fits --max-credits", false, `about ${estimate} credits, limit ${MAX_CREDITS}: nothing was made`);
      throw new Error("over the credit limit");
    }

    const steps: [FilmItemKind, string, string[]][] = [
      ["look", "Looks", plan.characters.map((c) => c.id)],
      ["frame", "Storyboard pictures", filmed.map((s) => s.id)],
      ["clip", "Video clips", filmed.map((s) => s.id)],
      ["voice", `Narration (${film.settings.voiceEngine === "local" ? "the app's own voice" : REAL ? "ElevenLabs" : "ElevenLabs stand-in"})`, narrated.map((s) => s.id)],
    ];
    for (const [kind, label, targets] of steps) {
      step(label);
      if (!targets.length) {
        console.log("  nothing to make");
        continue;
      }
      const t = Date.now();
      const res = await startStep(filmId, kind, targets, owner.id);
      film = await settle(filmId, kind);
      const made: string[] = [];
      for (const id of targets) {
        const row = await chosenItem(filmId, kind, id);
        if (row?.status === "done" && row.file && fs.existsSync(row.file)) made.push(id);
      }
      const failed = film.items.filter((i) => i.kind === kind && i.status === "failed").map((i) => `${i.target}: ${i.error}`);
      check(`${label}: all made`, made.length === targets.length, `${made.length}/${targets.length} in ${Math.round((Date.now() - t) / 1000)} s${res.skipped.length ? `; skipped ${res.skipped.map((s) => s.why).join(", ")}` : ""}${failed.length ? `; ${failed.join("; ").slice(0, 300)}` : ""}`);
      if ((kind === "frame" || kind === "clip") && graphics.length) {
        const id = filmId;
        const rows = await Promise.all(graphics.map((s) => chosenItem(id, kind, s.id)));
        check(`${label}: graphics made here for free`, rows.every((r) => r?.model === "graphic" && r.source === "local" && Number(r.credits) === 0), `${rows.filter((r) => r?.model === "graphic").length}/${graphics.length}`);
      }
      if (REAL && (kind === "frame" || kind === "clip")) {
        const problems = film.items.filter((i) => i.kind === kind && i.chosen && i.check?.status === "failed").length;
        console.log(`  the checker found problems in ${problems} of ${made.length}`);
      }
    }

    step("Final video");
    const t = Date.now();
    const out = await exportFilm(filmId);
    console.log(`  ${out.seconds} s, ${(out.bytes / 1024 / 1024).toFixed(1)} MB in ${Math.round((Date.now() - t) / 1000)} s${out.warnings.length ? `; warnings: ${out.warnings.join("; ")}` : ""}`);
    check("every shot is in it", out.missing.length === 0, out.missing.length ? `missing: ${out.missing.join(", ")}` : `${out.shots} shots`);
    const p = await probe(out.file);
    const video = p.streams.find((s) => s.codec_type === "video");
    check("picture at 1280 × 720", video?.width === 1280 && video?.height === 720, `${video?.width} × ${video?.height}`);
    check("it has sound", p.streams.some((s) => s.codec_type === "audio"));
    const seconds = Number(p.format.duration);
    const planned = plan.shots.reduce((t2, s) => t2 + s.seconds, 0) + (plan.endCard ? END_CARD_SECONDS : 0);
    check("its length fits the plan", Math.abs(seconds - out.seconds) < 0.6 && seconds >= planned * 0.9, `${seconds.toFixed(1)} s; plan ${planned} s`);
    const words = await fs.promises.readFile(path.join(path.dirname(out.file), "words.ass"), "utf8").catch(() => "");
    const onScreen = plan.shots.map((s) => s.onScreen?.trim()).filter((w): w is string => !!w);
    check("the words on screen are in it", onScreen.every((w) => words.includes(w)), `${onScreen.filter((w) => words.includes(w)).length}/${onScreen.length}`);
    if (plan.endCard) {
      check("the end screen's line is in it", words.includes(plan.endCard.trim()), plan.endCard);
      const corner = await cornerColour(out.file, seconds - END_CARD_SECONDS + 1);
      const target = [0x5b, 0x2e, 0xff];
      check("the end screen is in the brand colour", corner.every((c, i) => Math.abs(c - target[i]) < 45), `corner rgb(${corner.join(", ")}), brand rgb(${target.join(", ")})`);
      check("the music plays under the end screen", (await loudness(out.file, seconds - END_CARD_SECONDS + 0.5, 1)) > -60);
    }
    const saved = path.join(DATA_DIR, "e2e", `film-${started.toISOString().replace(/[:.]/g, "-")}.mp4`);
    await fs.promises.mkdir(path.dirname(saved), { recursive: true });
    await fs.promises.copyFile(out.file, saved);
    console.log(`\n  The video: ${saved}`);
  } catch (e) {
    if (!checks.some((c) => !c.ok)) check("the test ran to the end", false, (e as Error).message);
  } finally {
    const llm = await one<{ usd: string }>(`SELECT coalesce(sum(cost_usd), 0)::text AS usd FROM llm_usage WHERE created_at >= $1`, [started]).catch(() => null);
    const kie = filmId ? await query<{ credits: string }>(`SELECT coalesce(sum(credits), 0)::text AS credits FROM film_items WHERE film_id = $1 AND source = 'kie'`, [filmId]).catch(() => []) : [];
    if (filmId && !KEEP) await deleteFilm(filmId).catch(() => undefined);
    await removeTestBrand().catch(() => undefined);
    const failed = checks.filter((c) => !c.ok);
    code = failed.length ? 1 : 0;
    console.log(`\n${failed.length ? `FAILED: ${failed.length} of ${checks.length} checks` : `PASSED: all ${checks.length} checks`}`);
    console.log(`Cost: text AI $${Number(llm?.usd ?? 0).toFixed(3)} (all of the app's use while it ran) · kie.ai ${Number(kie[0]?.credits ?? 0)} credits`);
    console.log(KEEP && filmId ? `The test video was kept in the app: "[E2E test] …" (id ${filmId}).` : "The test video and the test brand kit were deleted.");
    process.exit(code);
  }
})();
