// Phase 1 · shots and takes (AgentDesign/13): "a user can make 4 variations of a text→video and a frames→video shot
// from chat or buttons, choose one, and see cost before and after". The generator and kie.ai's file host are stubbed
// (no paid calls); the language model is pointed at a closed port, so the Prompt Expander's rule fallback runs.
// The database parts use a throwaway database (skipped when PostgreSQL isn't reachable).
import { ADMIN_URL, TEST_DATA_DIR, TEST_DB, assertTestDatabase } from "./fixtures/test-db-env"; // first: before anything loads lib/db
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { cameraWords, compileShot, textSpaceFor, type ShotSpec, type StyleBible } from "@agents/services/compiler";
import { kieRoute } from "@agents/generators/kie";
import { cacheKey } from "@agents/gateway/cache";
import { SHOT_INTENT, toolsFor } from "@agents/director/harness";
import { estimateMediaCredits, mediaCapabilities } from "@backend/lib/media-models";
import { project as fixture } from "./fixtures/project";

const backendRequire = createRequire(path.resolve("package.json"));
type PgClient = { connect(): Promise<unknown>; query(sql: string): Promise<unknown>; end(): Promise<void> };
const { Client } = backendRequire("pg") as { Client: new (o: { connectionString: string; connectionTimeoutMillis?: number }) => PgClient };
const sharp = backendRequire("sharp") as (o: { create: { width: number; height: number; channels: 3; background: string } }) => { png(): { toBuffer(): Promise<Buffer> } };

const BIBLE: StyleBible = { look: "warm documentary realism", palette: ["amber", "teal"], lighting: "golden hour", lens: "35mm", grade: "soft film", era: "", avoid: [] };
const SPEC: ShotSpec = {
  subject: "a lighthouse keeper",
  action: "climbs the spiral stairs",
  setting: "an old stone lighthouse at dusk",
  composition: "medium shot",
  camera: "slow push in",
  cameraSpec: { move: "dolly-in", framing: "medium", speed: "slow" },
  lighting: "",
  mood: "calm",
  cast: [],
  avoid: [],
};

// ───────────── pure parts: compiler, routes, prices, gating ─────────────

test("compiler: the camera is worded in each model family's vocabulary", () => {
  assert.equal(cameraWords({ move: "dolly-in", framing: "close-up", angle: "low", speed: "slow" }, "veo", "video"), "slow dolly in, close up shot, low angle");
  assert.equal(cameraWords({ move: "dolly-in", speed: "slow" }, "kling", "video"), "slow camera moves forward toward the subject");
  assert.equal(cameraWords({ move: "orbit", framing: "wide" }, "gemini-image", "image"), "wide shot", "a still gets the framing only");
  const veo = compileShot({ spec: SPEC, bible: BIBLE, cast: [], kind: "video", model: "veo-3.1" }).prompt;
  assert.match(veo, /Camera: Slow dolly in, medium shot\./);
  assert.match(veo, /Style: warm documentary realism/);
});

test("compiler: frames mode describes only the motion and keeps the frame; edit keeps everything else", () => {
  const frames = compileShot({ spec: SPEC, bible: BIBLE, cast: [], kind: "video", model: "kling-4.0", mode: "frames" }).prompt;
  assert.match(frames, /^Animate the given first frame\./);
  assert.match(frames, /Action: climbs the spiral stairs\./);
  assert.doesNotMatch(frames, /lighthouse keeper|Style:/, "the subject and style come from the frame, not the words");
  const edit = compileShot({ spec: { ...SPEC, action: "make the sky stormy" }, bible: BIBLE, cast: [], kind: "image", model: "nano-banana-2.1", mode: "edit" }).prompt;
  assert.match(edit, /^Edit the given image\. Make the sky stormy\. Keep everything else exactly the same/);
});

test("compiler: a slide background keeps the part of the frame where the slide's words sit calm", () => {
  assert.match(textSpaceFor("hero"), /centre of the frame calm/);
  assert.match(textSpaceFor("title-bullets", "glass"), /low-detail background/);
  assert.match(textSpaceFor("stats", "editorial"), /left half/);
  assert.match(textSpaceFor("hero", "split"), /left half/);
  assert.match(textSpaceFor("showcase"), /top quarter/);
  assert.equal(textSpaceFor(undefined), "");
  for (const model of ["nano-banana-2.1", "veo-3.1"]) {
    const kind = model.startsWith("veo") ? "video" : "image";
    const withText = compileShot({ spec: SPEC, bible: BIBLE, cast: [], kind, model, textSpace: textSpaceFor("hero") }).prompt;
    assert.match(withText, /Composition: Keep the centre of the frame calm/);
    assert.match(withText, /No text or letters\.$/);
    // a shot that isn't behind a slide (the Shots panel) is unchanged
    assert.doesNotMatch(compileShot({ spec: SPEC, bible: BIBLE, cast: [], kind, model }).prompt, /Composition:/);
  }
});

test("kie routes: frames, last frame, quality tier and picture edits reach the right model inputs", () => {
  const veo = kieRoute("video", "veo-3.1", { firstFrameUrl: "https://f/1.png" });
  const veoIn = veo.input({ prompt: "p", firstFrameUrl: "https://f/1.png", lastFrameUrl: "https://f/2.png", quality: "quality" });
  assert.equal(veoIn.generation_type, "FIRST_AND_LAST_FRAMES_2_VIDEO");
  assert.deepEqual(veoIn.image_urls, ["https://f/1.png", "https://f/2.png"]);
  assert.equal(veoIn.model, "veo3_lite");
  assert.equal(kieRoute("video", "veo-3.1").input({ prompt: "p" }).generation_type, "TEXT_2_VIDEO");
  assert.equal(kieRoute("video", "kling-4.0", { firstFrameUrl: "u" }).model, "kling-4.0/keyframe-to-video");
  assert.equal(kieRoute("video", "kling-4.0", { firstFrameUrl: "u" }).input({ prompt: "p", firstFrameUrl: "u" }).first_frame_url, "u");
  assert.equal(kieRoute("video", "kling-4.0").model, "kling-4.0/reference-to-video", "text mode is unchanged");
  assert.deepEqual(kieRoute("image", "nano-banana-2.1").input({ prompt: "p", imageUrls: ["u"] }).image_input, ["u"]);
  assert.deepEqual(kieRoute("image", "nano-banana-2-lite").input({ prompt: "p", imageUrls: ["u"] }).image_urls, ["u"]);
});

test("cache: a frame or the quality tier changes the key; plain requests keep their old key", () => {
  const base = { prompt: "p", seed: 1, aspect: "16:9" as const };
  assert.notEqual(cacheKey("video", "veo-3.1", base), cacheKey("video", "veo-3.1", { ...base, firstFrameUrl: "u" }));
  assert.notEqual(cacheKey("video", "veo-3.1", base), cacheKey("video", "veo-3.1", { ...base, quality: "quality" }));
  assert.equal(cacheKey("video", "veo-3.1", base), cacheKey("video", "veo-3.1", { ...base, quality: "fast" }));
});

test("prices and capabilities: what a shot costs before it is made, and what each model can do", () => {
  // Kie.ai runs every Veo 3.1 tier on Lite now (veo3 / veo3_fast are off)
  assert.equal(estimateMediaCredits("video", "veo-3.1", 8, "quality"), 30);
  assert.equal(estimateMediaCredits("video", "veo-3.1", 8), 30);
  assert.equal(mediaCapabilities("video", "veo-3.1").lastFrame, true);
  assert.equal(mediaCapabilities("video", "kling-4.0").lastFrame, false);
  assert.equal(mediaCapabilities("image", "nano-banana-2.1").edit, true);
  assert.equal(mediaCapabilities("video", "unknown").frames, false);
});

test("gating: the shot tools are offered when the user talks about shots, never for slide requests", () => {
  const p = fixture();
  const all = ["generate_shot", "generate_image", "regenerate_shot", "choose_take", "edit_image", "generate_media", "design_slide", "answer_question", "ask_user"].map((name) => ({ name }));
  const offered = (msg: string, shots = { count: 0, withTakes: 0, pictures: 0 }) => toolsFor(p, msg, all, shots).map((t) => t.name);
  assert.ok(SHOT_INTENT.test("make 4 variations of a shot of a lighthouse"));
  assert.ok(offered("make 4 variations of a shot of a lighthouse").includes("generate_shot"));
  assert.ok(offered("animate shot 2 from its first frame").includes("generate_shot"));
  assert.ok(!offered("redesign slide 2 with a bolder title").includes("generate_shot"));
  assert.ok(!offered("make 4 variations of a shot").includes("choose_take"), "no shots yet: nothing to choose");
  assert.ok(offered("use take 3 of shot 1", { count: 1, withTakes: 1, pictures: 0 }).includes("choose_take"));
  assert.ok(offered("edit take 2 of shot 1: make the sky stormy", { count: 1, withTakes: 1, pictures: 1 }).includes("edit_image"));
});

test("HITL: 4 Veo variations from chat always ask first (a confirm card with the cost)", async () => {
  const { mayAutoRun } = await import("@backend/lib/confirm");
  assert.equal(mayAutoRun(estimateMediaCredits("video", "veo-3.1")! * 4, true), false);
  assert.equal(mayAutoRun(estimateMediaCredits("image", "nano-banana-2.1")! * 4, true), true, "4 pictures for 16 credits, asked for now: no card");
});

// ───────────── the service and the job, end to end ─────────────

let dbOk = false;
let db: typeof import("@backend/lib/db");
let queue: typeof import("@backend/lib/job-queue");
let shots: typeof import("@agents/services/video/shots");
let projects: typeof import("@backend/lib/data/projects");
let userId = "";
let png: Buffer;
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(64)]);

/** the stubbed generator: what it was asked, and a switch to make chosen takes fail */
const calls: { kind: string; seed?: number; prompt: string; firstFrameUrl?: string; imageUrls?: string[]; model?: string }[] = [];
let failNext: ((n: number) => Error | null) | null = null;
let uploads = 0;

before(async () => {
  const admin = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    await admin.end();
    dbOk = true;
  } catch (e) {
    console.warn(`[shots] PostgreSQL not reachable (${(e as Error).message}): skipping the database tests`);
    await admin.end().catch(() => {});
    return;
  }
  db = await import("@backend/lib/db");
  assertTestDatabase(db.pool as never);
  await db.ready();
  queue = await import("@backend/lib/job-queue");
  shots = await import("@agents/services/video/shots");
  projects = await import("@backend/lib/data/projects");
  const users = await import("@backend/lib/users");
  userId = (await users.signUp("Shot maker", "shots@example.test", "correct horse battery")).user.id;
  png = await sharp({ create: { width: 64, height: 36, channels: 3, background: "#336699" } }).png().toBuffer();
  let n = 0;
  shots._setShotRunners({
    take: async (kind, job) => {
      const i = n++;
      calls.push({ kind, seed: job.seed, prompt: job.prompt, firstFrameUrl: job.firstFrameUrl, imageUrls: job.imageUrls, model: job.model });
      const err = failNext?.(i);
      if (err) throw err;
      return { kind, data: kind === "video" ? MP4 : png, mime: kind === "video" ? "video/mp4" : "image/png", provider: "Kie.ai", model: job.model ?? "", elapsedMs: 5, seed: job.seed, credits: kind === "video" ? 55 : 4, review: { checks: job.checks, safe: true } };
    },
    upload: async () => (uploads++, `https://files.example/${uploads}.png`),
  });
});

after(async () => {
  if (!dbOk) return;
  await db.pool.end().catch(() => {});
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.end();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
});

const newProject = () => projects.createProject({ title: "Lighthouse", mode: "prompt", prompt: "a short film about a lighthouse", stage: "designing", userId });

test("text→video: 4 variations, cost before and after, choose one, approve", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await newProject();
  calls.length = 0;
  const shot = await shots.createShot(id, { kind: "video", mode: "text", prompt: "a lighthouse keeper climbs the stairs at dusk" });
  assert.equal(shot.status, "draft");
  assert.equal(shot.specSource, "rule", "no model: the rule-based expansion");
  assert.match(shot.compiledPrompt ?? "", /lighthouse keeper/);
  // before: the estimate the button and the confirm card show
  assert.equal(shots.estimateShot(shot, 4), 120);

  const { jobId, estimate } = await shots.startShotGeneration(id, shot.id, { variations: 4, userId });
  assert.equal(estimate, 120);
  assert.equal((await shots.shotOf(id, shot.id)).status, "queued");
  const job = await queue.runNextJob();
  assert.equal(job?.id, jobId);
  assert.equal(job?.status, "done");

  const done = await shots.shotOf(id, shot.id);
  assert.equal(done.takes.length, 4);
  assert.equal(new Set(calls.map((c) => c.seed)).size, 4, "every variation has its own seed");
  // after: what each take really cost (55, as the provider reported), not the list price
  assert.deepEqual(done.takes.map((x) => x.credits), [55, 55, 55, 55]);
  assert.equal(done.spent, 220);
  assert.equal(job?.spentCredits, 220);
  assert.equal(done.status, "review");
  assert.equal(done.chosenTakeId, done.takes[0].id, "the first take is chosen until the user picks");

  const chosen = await shots.chooseShotTake(id, shot.id, done.takes[2].id);
  assert.equal(chosen.chosenTakeId, done.takes[2].id);
  const approved = await shots.approveShotTake(id, shot.id, done.takes[2].id, userId);
  assert.equal(approved.status, "approved");
  const msgs = (await projects.getProject(id))!.messages;
  assert.ok(msgs.some((m) => /Shot 1: 4 clips ready .*220 credits/.test(m.content)), "the chat says what it cost");
});

test("frames→video: a picture take becomes the first frame (uploaded once per job), 4 variations", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await newProject();
  // a picture first
  const pic = await shots.createShot(id, { kind: "image", mode: "text", prompt: "an old stone lighthouse at dusk" });
  await shots.startShotGeneration(id, pic.id, { variations: 1, userId });
  await queue.runNextJob();
  const frame = (await shots.shotOf(id, pic.id)).takes[0];
  assert.ok(frame);

  calls.length = 0;
  uploads = 0;
  const shot = await shots.createShot(id, { kind: "video", mode: "frames", prompt: "the beam starts turning, slow push in", firstFrame: frame.ref });
  assert.match(shot.compiledPrompt ?? "", /^Animate the given first frame\./);
  await shots.startShotGeneration(id, shot.id, { variations: 4, userId });
  assert.equal((await queue.runNextJob())?.status, "done");
  assert.equal(uploads, 1, "the frame went to the file host once, not once per take");
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c.firstFrameUrl === "https://files.example/1.png"));
  assert.equal((await shots.shotOf(id, shot.id)).takes.length, 4);
});

test("frames: the model's capabilities are checked before anything is made", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await newProject();
  const pic = await shots.createShot(id, { kind: "image", mode: "text", prompt: "a lighthouse" });
  await shots.startShotGeneration(id, pic.id, { variations: 1, userId });
  await queue.runNextJob();
  const ref = (await shots.shotOf(id, pic.id)).takes[0].ref;
  await assert.rejects(shots.createShot(id, { kind: "video", mode: "frames", prompt: "x", firstFrame: ref, lastFrame: ref, model: "kling-4.0" }), /can't take a last frame/);
  await assert.rejects(shots.createShot(id, { kind: "video", mode: "frames", prompt: "x", firstFrame: "asset:nope1234" }), /isn't one of this project's pictures/);
  await assert.rejects(shots.createShot(id, { kind: "image", mode: "edit", prompt: "x", firstFrame: ref, model: "kling-4.0" }), /can't edit pictures/);
});

test("a busy provider: the job is retried and only the missing takes are made (and paid for) again", async (t) => {
  if (!dbOk) return t.skip("no database");
  const { GenerationError } = await import("@agents/generate");
  const id = await newProject();
  const shot = await shots.createShot(id, { kind: "video", mode: "text", prompt: "waves crash on the rocks" });
  calls.length = 0;
  let first = true;
  failNext = (i) => (first && i % 4 === 3 ? ((first = false), new GenerationError("Kie.ai is rate-limiting requests right now.", true)) : null);
  await shots.startShotGeneration(id, shot.id, { variations: 4, userId });
  assert.equal((await queue.runNextJob())?.status, "queued", "requeued for a retry");
  assert.equal((await shots.shotOf(id, shot.id)).takes.length, 3, "the three finished takes are kept");
  const again = await queue.runNextJob();
  failNext = null;
  assert.equal(again?.status, "done");
  assert.equal(calls.length, 5, "4 takes + 1 retry, not 8");
  const done = await shots.shotOf(id, shot.id);
  assert.equal(done.takes.length, 4);
  assert.equal(again?.spentCredits, 220);
});

test("a take the critic rejects: the others are kept and its cost still counts", async (t) => {
  if (!dbOk) return t.skip("no database");
  const { TakeRejectedError } = await import("@agents/subagents");
  const id = await newProject();
  const shot = await shots.createShot(id, { kind: "video", mode: "text", prompt: "a storm over the sea" });
  let seen = 0;
  failNext = () => (seen++ === 1 ? new TakeRejectedError("video", 3, "garbled text in the picture", 165) : null);
  await shots.startShotGeneration(id, shot.id, { variations: 4, userId });
  const job = await queue.runNextJob();
  failNext = null;
  assert.equal(job?.status, "done");
  const done = await shots.shotOf(id, shot.id);
  assert.equal(done.takes.length, 3);
  assert.equal(done.spent, 3 * 55 + 165, "rejected attempts are paid for too");
});

test("regenerate with feedback: old takes kept, new ones added; a second start while running is refused", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await newProject();
  const shot = await shots.createShot(id, { kind: "image", mode: "text", prompt: "a red bicycle", exact: true });
  await shots.startShotGeneration(id, shot.id, { variations: 2, userId });
  await queue.runNextJob();
  await shots.regenerateShot(id, shot.id, "make it blue", { variations: 2, userId });
  await assert.rejects(shots.startShotGeneration(id, shot.id, { variations: 1, userId }), /already generating/);
  await queue.runNextJob();
  const done = await shots.shotOf(id, shot.id);
  assert.equal(done.takes.length, 4);
  assert.match(done.rawPrompt, /a red bicycle\. make it blue/, "an exact prompt gets the feedback appended");
  assert.match(done.compiledPrompt ?? "", /make it blue/);
});

test("the same click twice queues one generation", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await newProject();
  const shot = await shots.createShot(id, { kind: "image", mode: "text", prompt: "a teapot" });
  const a = await shots.startShotGeneration(id, shot.id, { variations: 1, userId, requestKey: "click-123456" });
  const b = await shots.startShotGeneration(id, shot.id, { variations: 1, userId, requestKey: "click-123456" }).catch((e) => e as Error);
  assert.ok(b instanceof Error || b.jobId === a.jobId);
  await queue.runNextJob();
});
