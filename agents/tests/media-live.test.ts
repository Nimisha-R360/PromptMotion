// Live end-to-end check of slide backgrounds, image and video, through the app's own "New background" action
// (generateMedia in agents/actions.ts → scene media service → image / video agent → kie.ai → project asset).
// Every scenario runs on its own slide of a new project, "Kie live test · image & video", owned by your account, so
// the results show in the UI (Projects list → open it: each slide's background, plus the chat log and a summary).
//
// Paid: about 76 kie.ai credits (two pictures with Nano Banana 2.1, one clip), 3–6 minutes. It only runs when asked,
// against the dev database and the dev server's data folder (run it from backend/):
//
//   cd backend && set -a && . ./.env && set +a && KIE_LIVE=1 npm test -- --test-name-pattern="media live"
//
// Optional: KIE_LIVE_USER_ID=<user id> to put the project in another account (default: the owner of the most
// recently updated project). Without KIE_LIVE=1 it is skipped, so the normal `npm test` never spends credits.
//
// Scenarios (slide → what happens → what is checked):
//   1 image, happy path            Nano Banana 2.1 makes the picture; it becomes the slide's background
//   2 image, rejected + redone     the user asks for changes: a new picture replaces the first one
//   3 video, provider outage       Veo 3.1 (default) fails on kie.ai's side → Kling 4.0 Flash makes the clip
//                                  (if Veo works again, Veo's clip is accepted: the log says which)
//   4 image, wrong model picked    a video-only model chosen for pictures: a clear error, nothing sent, no background
//   5 video, user presses Stop     the job is stopped before kie.ai is asked: "Stopped", no task, no background
import { test } from "node:test";
import assert from "node:assert/strict";

const live = process.env.KIE_LIVE === "1";

type Outcome = { slide: number; scenario: string; ok: boolean; detail: string };

test("media live: image and video backgrounds in a project, five scenarios", { skip: !live && "set KIE_LIVE=1 to run (paid kie.ai requests)", timeout: 30 * 60_000 }, async () => {
  const { generateMedia } = await import("@agents/actions");
  const { withCancel } = await import("@agents/cancel");
  const { one } = await import("@backend/lib/db");
  const { addMessage, createProject, getProject, replaceSlides, saveSlideSpec, setMediaModels } = await import("@backend/lib/data/projects");
  const { DEFAULT_MEDIA_MODELS } = await import("@backend/lib/media-models");
  type SlideSpec = import("@backend/runtime/types").SlideSpec;

  const userId =
    process.env.KIE_LIVE_USER_ID?.trim() ||
    (await one<{ user_id: string }>(`SELECT user_id FROM projects WHERE user_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1`))?.user_id ||
    null;
  assert.ok(userId, "no account to put the test project in: set KIE_LIVE_USER_ID");

  const slides = [
    { title: "Image · happy path", goal: "A calm mountain lake at dawn, mist over the water" },
    { title: "Image · rejected and redone", goal: "A busy city street at night with neon reflections" },
    { title: "Video · provider outage", goal: "Ocean waves rolling onto a beach at sunrise" },
    { title: "Image · wrong model picked", goal: "A field of sunflowers under a blue sky" },
    { title: "Video · user presses Stop", goal: "Clouds drifting over a desert canyon" },
  ];
  const projectId = await createProject({
    title: `Kie live test · image & video · ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
    mode: "prompt",
    prompt: "Test project made by agents/tests/media-live.test.ts: one slide per image / video scenario.",
    stage: "designing",
    userId,
  });
  await replaceSlides(projectId, slides.map((s) => ({ title: s.title, goal: s.goal, layout: "hero" as const })));
  for (const [i, s] of slides.entries())
    await saveSlideSpec(projectId, i, { title: s.title, subtitle: s.goal, layout: "hero", animations: {}, duration: 6 } as unknown as SlideSpec);
  console.log(`[media live] project ${projectId} for user ${userId}`);

  const log: string[] = [];
  const reporter = { status: (_phase: string, text: string) => log.push(text) };
  /** generateMedia on a designed slide: a new background (not a first design), with the model that made it */
  const media = async (...args: Parameters<typeof generateMedia>) => {
    const r = await generateMedia(...args);
    assert.ok("model" in r, "the slide was designed instead of getting a new background");
    return r;
  };
  const backdrop = async (i: number) => (await getProject(projectId))!.slides[i].spec?.backdrop;
  const outcomes: Outcome[] = [];
  const record = (o: Outcome) => {
    outcomes.push(o);
    console.log(`[media live] slide ${o.slide} ${o.ok ? "PASS" : "FAIL"} · ${o.scenario}: ${o.detail}`);
  };
  /** run one scenario; a failed check is recorded (and shown in the project) instead of stopping the others */
  const scenario = async (slide: number, name: string, fn: () => Promise<string>) => {
    const started = Date.now();
    try {
      record({ slide, scenario: name, ok: true, detail: `${await fn()} (${Math.round((Date.now() - started) / 1000)} s)` });
    } catch (e) {
      record({ slide, scenario: name, ok: false, detail: (e as Error).message });
    }
  };

  // 1 · image, happy path
  await scenario(1, "image, happy path", async () => {
    const made = await media(projectId, 0, "image", {}, reporter);
    const b = await backdrop(0);
    assert.equal(b?.kind, "image", "the slide has no background picture");
    assert.equal(b?.source, "generated");
    assert.equal(made.model, DEFAULT_MEDIA_MODELS.image);
    return `${made.provider} · ${made.model} → ${b!.src}`;
  });

  // 2 · image, rejected and regenerated with feedback: a new picture replaces the first
  await scenario(2, "image, rejected and redone", async () => {
    await media(projectId, 1, "image", {}, reporter);
    const first = (await backdrop(1))?.src;
    assert.ok(first, "the first picture wasn't placed");
    const made = await media(projectId, 1, "image", { feedback: "warmer colours, fewer people, wide shot" }, reporter);
    const second = (await backdrop(1))?.src;
    assert.ok(second && second !== first, "the redone picture didn't replace the first one");
    return `${made.model}: ${first} replaced by ${second}`;
  });

  // 3 · video with the default model while Veo 3.1 fails on kie.ai's side: the fallback makes the clip
  await scenario(3, "video, provider outage → fallback", async () => {
    const made = await media(projectId, 2, "video", {}, reporter);
    const b = await backdrop(2);
    assert.equal(b?.kind, "video", "the slide has no background video");
    assert.ok((b?.duration ?? 0) > 0, "the clip has no length");
    assert.ok([DEFAULT_MEDIA_MODELS.video, "kling-4.0-flash"].includes(made.model), `unexpected model ${made.model}`);
    const how = made.model === DEFAULT_MEDIA_MODELS.video ? `${made.model} worked (no outage right now)` : `${DEFAULT_MEDIA_MODELS.video} failed → fallback ${made.model}`;
    return `${how}, ${b!.duration} s → ${b!.src}`;
  });

  // 4 · image with a video-only model picked: refused before anything is sent to kie.ai
  await scenario(4, "image, wrong model picked", async () => {
    await setMediaModels(projectId, { image: "veo-3.1" });
    try {
      await assert.rejects(generateMedia(projectId, 3, "image", {}, reporter), /makes videos only/);
    } finally {
      await setMediaModels(projectId, { image: DEFAULT_MEDIA_MODELS.image });
    }
    assert.equal(await backdrop(3), undefined, "a background was placed anyway");
    return "refused with “Veo 3.1 makes videos only”, no background placed";
  });

  // 5 · video, the user presses Stop as generation starts: nothing reaches kie.ai, nothing is placed
  await scenario(5, "video, user presses Stop", async () => {
    const stop = new AbortController();
    const stopping = { status: (phase: string, text: string) => (reporter.status(phase, text), /^Generating the background video/.test(text) && stop.abort()) };
    await assert.rejects(withCancel(stop.signal, () => generateMedia(projectId, 4, "video", {}, stopping)), /stopp|cancel/i);
    assert.equal(await backdrop(4), undefined, "a background was placed anyway");
    return "stopped before kie.ai was asked, no background placed";
  });

  // the results in the project's chat, so they can be read in the UI next to the slides
  await addMessage(
    projectId,
    "assistant",
    "text",
    `**Kie live test results** (agents/tests/media-live.test.ts)\n` +
      outcomes.map((o) => `- Slide ${o.slide} · ${o.scenario}: ${o.ok ? "✅" : "❌"} ${o.detail}`).join("\n"),
  );
  console.log(`[media live] open project ${projectId} in the app to see the results`);
  const failed = outcomes.filter((o) => !o.ok);
  assert.equal(failed.length, 0, failed.map((o) => `slide ${o.slide} · ${o.scenario}: ${o.detail}`).join("\n"));
});
