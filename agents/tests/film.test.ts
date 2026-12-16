// AI films: the shot list, the prompts, what each step costs, the kie.ai requests and the final edit — everything
// worked out before a model is called or ffmpeg runs (no credits spent here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBrief, checkMoments, checkVerdict, cleanText, clipPrompt, frameChains, framePrompt, imagePrompt, latinOnly, lookPrompt, needsOtherVoice, normalizePlan, planSeconds, previousInPlace } from "@backend/lib/film/plan";
import { failedOnKie, imageRequest, videoRequest, voiceRequest } from "@backend/lib/film/requests";
import { assColor, captionLines, captionsSrt, clipVolume, filterGraph, overlayAss, textOn, timeline } from "@backend/lib/film/timeline";
import { filmMusic } from "@backend/lib/brand-types";
import { aspectsOf, CLIP_CHECKS, clipSeconds, DEFAULT_FILM_SETTINGS, estimateCredits, FRAME_CHECKS, hasProblem, pictureIsRight, stagesOf, type FilmSettings } from "@backend/lib/film/types";

const raw = {
  characters: [
    { name: "Leo", kind: "character", look: "a tall white rabbit in a black suit and red tie" },
    { name: "Leo", kind: "character", look: "same name again" },
    { name: "AquaPure bottle", kind: "product", look: "a slim teal smart bottle with a glowing ring" },
    { name: "", kind: "person", look: "no name: dropped" },
    { name: "Mia", kind: "alien", look: "unknown kind becomes a character" },
  ],
  shots: [
    { title: "Opening", action: "Leo looks out at a rocket launch.", camera: "wide, slow push-in", narration: "Some dreams come at a cost.", seconds: 6, cast: ["Leo", "nobody"] },
    { title: "", action: "Leo fills the AquaPure bottle, it glows.", camera: "", narration: "", seconds: 99, cast: ["aquapure-bottle", "Leo"] },
    { title: "no action: dropped", action: "  ", seconds: 5, cast: [] },
  ],
};

test("shot list: ids are unique and kept, cast names map to ids, lengths are in range", () => {
  const plan = normalizePlan(raw);
  assert.deepEqual(
    plan.characters.map((c) => [c.id, c.name, c.kind]),
    [
      ["leo", "Leo", "character"],
      ["leo-2", "Leo", "character"],
      ["aquapure-bottle", "AquaPure bottle", "product"],
      ["mia", "Mia", "character"],
    ],
  );
  assert.equal(plan.shots.length, 2);
  assert.deepEqual(plan.shots[0].cast, ["leo"], "unknown names are dropped; of two Leos the first is meant");
  assert.deepEqual(plan.shots[1].cast, ["aquapure-bottle", "leo"], "by id or by name");
  assert.equal(plan.shots[1].seconds, 10, "clamped to the longest shot");
  assert.equal(plan.shots[1].title, "Leo fills the AquaPure bottle", "a missing title comes from the action");
  assert.equal(planSeconds(plan), 16);
  // saving it again changes nothing (pictures and clips are tied to these ids)
  assert.deepEqual(normalizePlan(plan), plan);
  // an edited shot list keeps its ids, even long ones with a suffix
  const long = normalizePlan({ characters: [{ id: "character-new-mabc12-3-2", name: "Zed", kind: "person", look: "x" }], shots: [{ id: "shot-new-mabc12-4", action: "Zed waves.", cast: ["character-new-mabc12-3-2"], seconds: 5 }] });
  assert.equal(long.characters[0].id, "character-new-mabc12-3-2");
  assert.deepEqual(long.shots[0].cast, ["character-new-mabc12-3-2"]);
});

test("prompts: one style for all, references numbered, no text, nobody talks", () => {
  const plan = normalizePlan(raw);
  const shot = plan.shots[1];
  const frame = framePrompt("cartoon3d", "9:16", shot, plan.characters, ["aquapure-bottle"]);
  assert.match(frame, /^A single vertical \(9:16\) film frame: the first moment of this shot/);
  assert.match(frame, /AquaPure bottle \(reference image 1\): a slim teal smart bottle/);
  assert.match(frame, /Leo: a tall white rabbit/, "a cast member without a picture is described in words");
  assert.match(frame, /Keep every character, product and place exactly as in its reference image/);
  assert.match(frame, /Pixar/);
  assert.match(frame, /No text, captions, labels, logos or watermarks/);
  assert.doesNotMatch(framePrompt("realistic", "16:9", shot, plan.characters, []), /reference image/);

  const clip = clipPrompt("realistic", shot, plan.characters);
  assert.match(clip, /Nobody speaks and lips don't move/);
  assert.match(clip, /photorealistic/);

  assert.match(lookPrompt("product", plan.characters[2], true), /^Product shot of AquaPure bottle: .*Use the attached photo as the exact reference/);
  assert.match(lookPrompt("cartoon3d", plan.characters[0], false), /^Full-body portrait of Leo/);
});

test("cost: estimates per step from the price list", () => {
  const s = (p: Partial<FilmSettings>): FilmSettings => ({ ...DEFAULT_FILM_SETTINGS, ...p });
  assert.equal(estimateCredits("look", s({})), 4);
  assert.equal(estimateCredits("frame", s({ imageModel: "nano-banana-2" })), 8);
  // Veo makes 4, 6 or 8 s clips at one price; Kling and Gemini Omni charge per second
  assert.deepEqual([3, 5, 6, 7, 10].map((x) => clipSeconds("veo3_lite", x)), [4, 6, 6, 8, 8]);
  assert.equal(estimateCredits("clip", s({}), { seconds: 7, narration: "" }), 30, "Veo 3.1 Lite: 30 credits a 720p clip (a real test charge)");
  assert.equal(estimateCredits("clip", s({ videoModel: "veo3_fast" }), { seconds: 4, narration: "" }), 60);
  assert.equal(estimateCredits("clip", s({ videoModel: "kling-4-flash" }), { seconds: 5, narration: "" }), 85);
  assert.equal(estimateCredits("clip", s({ videoModel: "gemini-omni-1-2" }), { seconds: 6, narration: "" }), 54);
  assert.equal(estimateCredits("voice", s({}), { seconds: 6, narration: "x".repeat(500) }), 0, "the app's own voice is free");
  assert.equal(estimateCredits("voice", s({ voiceEngine: "elevenlabs" }), { seconds: 6, narration: "x".repeat(500) }), 5.6);
});

test("kie.ai requests match each model's documented input", () => {
  assert.deepEqual(imageRequest("nano-banana-2-lite", "p", ["u1"], "16:9"), { model: "nano-banana-2-lite", input: { prompt: "p", image_urls: ["u1"], aspect_ratio: "16:9" } });
  assert.deepEqual(imageRequest("nano-banana-2-1", "p", [], "9:16").input, { prompt: "p", image_input: [], aspect_ratio: "9:16", resolution: "1K", output_format: "jpg" });
  assert.deepEqual(videoRequest("veo3_lite", "p", "f", 5, "16:9"), {
    model: "veo-3-1",
    input: { prompt: "p", model: "veo3_lite", image_urls: ["f"], generation_type: "FIRST_AND_LAST_FRAMES_2_VIDEO", aspect_ratio: "16:9", resolution: "720p", duration: 6 },
  });
  assert.equal(videoRequest("kling-4-flash", "p", "f", 5, "9:16").model, "kling-4.0/flash-keyframe-to-video");
  assert.equal(videoRequest("gemini-omni-1-2", "p", "f", 20, "9:16").input.duration, 15, "Omni makes at most 15 s");
  assert.deepEqual(voiceRequest("Hello", "Sarah"), { model: "elevenlabs/text-to-speech-v4", input: { text: "Hello", voice: "Sarah", stability: 0.5, similarity_boost: 0.75 } });
});

test("final edit: a shot is held on its last picture while the narration finishes", () => {
  const shots = [
    { clip: 8, voice: 5, narration: "Short line.", clipVolume: 0 },
    { clip: 4, voice: 6, narration: "A longer line, read slowly. Then another sentence.", clipVolume: 0.25 },
    { clip: 6, voice: 0, narration: "", clipVolume: 0 },
  ];
  const { entries, total } = timeline(shots);
  assert.deepEqual(
    entries.map((e) => [e.start, e.duration, Math.round(e.hold * 10) / 10, Math.round(e.voiceAt * 10) / 10]),
    [
      [0, 8, 0, 0.3],
      [8, 6.7, 2.7, 8.3],
      [14.7, 6, 0, 15],
    ],
  );
  assert.equal(Math.round(total * 10) / 10, 20.7);

  const srt = captionsSrt(shots, entries);
  assert.match(srt, /^1\n00:00:00,300 --> 00:00:05,300\nShort line\.\n/);
  assert.match(srt, /\n2\n00:00:08,300 --> /);
  assert.equal((srt.match(/-->/g) ?? []).length, 3, "the second voice has two sentences: two captions");

  const g = filterGraph({ shots, entries, total, aspect: "16:9", captions: "captions.srt" });
  assert.ok(g.audio);
  assert.match(g.filter, /\[1:v\]scale=1280:720:.*tpad=stop_mode=clone:stop_duration=2\.700\[v1\]/);
  assert.doesNotMatch(g.filter, /\[0:v\][^;]*tpad/);
  assert.match(g.filter, /\[v0\]\[v1\]\[v2\]concat=n=3:v=1:a=0\[vc\]/);
  assert.match(g.filter, /subtitles=captions\.srt:force_style='[^']*FontSize=15/);
  // voices are inputs 3 and 4 (after the 3 clips), placed at 0.3 s and 8.3 s; clip 1's own sound joins quietly
  assert.match(g.filter, /\[3:a\][^;]*adelay=300:all=1\[a0\]/);
  assert.match(g.filter, /\[4:a\][^;]*adelay=8300:all=1\[a1\]/);
  assert.match(g.filter, /\[1:a\]atrim=0:4\.000,[^;]*volume=0\.25,adelay=8000:all=1\[c1\]/);
  assert.match(g.filter, /\[a0\]\[a1\]\[c1\]amix=inputs=3:normalize=0,apad,atrim=0:20\.700,/);

  const silent = filterGraph({ shots: [{ clip: 6, voice: 0, narration: "", clipVolume: 0 }], entries: [{ start: 0, duration: 6, hold: 0, stretch: 1, voiceAt: 0.3 }], total: 6, aspect: "9:16", captions: null });
  assert.equal(silent.audio, false);
  assert.match(silent.filter, /scale=720:1280/);
  assert.doesNotMatch(silent.filter, /subtitles|\[aout\]/);
});

test("captions: long sentences are split at a comma or in half", () => {
  assert.deepEqual(captionLines("Hi there. Bye!"), ["Hi there.", "Bye!"]);
  const lines = captionLines("Every morning the city wakes up thirsty, and AquaPure is there to remind you to drink before the meeting starts again.");
  assert.ok(lines.length >= 2 && lines.every((l) => l.length <= 70), JSON.stringify(lines));
});

// ───────────── continuity and talking characters ─────────────

const cats = normalizePlan({
  characters: [
    { id: "mango", name: "Mango", kind: "character", look: "a chubby orange tabby kitten", voice: "a playful little boy, about 6 years old" },
    { id: "snowy", name: "Snowy", kind: "character", look: "a fluffy white kitten with a red collar", voice: "a sweet little girl, about 5 years old" },
    { id: "kitchen", name: "Kitchen", kind: "place", look: "a cozy sunny kitchen, wooden floor, striped rug", voice: "should be dropped" },
    { id: "garden", name: "Garden", kind: "place", look: "a small garden" },
  ],
  shots: [
    { id: "fight", action: "Both kittens grab the cookie.", place: "kitchen", cast: ["mango"], seconds: 8, dialogue: [{ speaker: "Mango", line: "No, it's mine!" }, { speaker: "snowy", line: "No, it's mine!" }, { speaker: "Kitchen", line: "places don't talk" }] },
    { id: "blame", action: "Snowy points at Mango.", cast: ["snowy", "mango", "kitchen"], continuity: "The cookie is still whole on the rug.", seconds: 8, dialogue: [{ speaker: "snowy", line: "You ate this cookie yesterday!" }] },
    { id: "share", action: "They share the cookie.", place: "kitchen", cast: ["mango", "snowy"], seconds: 8 },
    { id: "outside", action: "They nap in the sun.", place: "garden", cast: ["mango", "snowy"], seconds: 6 },
  ],
});

test("plan: places, spoken lines and continuity are kept and checked", () => {
  assert.equal(cats.characters[2].voice, "", "places have no voice");
  const [fight, blame, , outside] = cats.shots;
  assert.equal(fight.place, "kitchen");
  assert.deepEqual(fight.dialogue, [
    { speaker: "mango", line: "No, it's mine!" },
    { speaker: "snowy", line: "No, it's mine!" },
  ]);
  assert.deepEqual(fight.cast, ["mango", "snowy"], "whoever speaks is in the shot");
  assert.equal(blame.place, "kitchen", "a place named in the cast becomes the shot's place");
  assert.deepEqual(blame.cast, ["snowy", "mango"]);
  assert.equal(blame.continuity, "The cookie is still whole on the rug.");
  assert.equal(outside.place, "garden");
  assert.deepEqual(normalizePlan(cats), cats, "saving it again changes nothing");
  // one place in the film: a shot without one is set there
  const one = normalizePlan({ characters: [{ name: "Office", kind: "place", look: "x" }], shots: [{ action: "Someone works." }] });
  assert.equal(one.shots[0].place, "office");
});

test("continuity: a shot continues from the shot before it in the same place; frames are made in that order", () => {
  assert.equal(previousInPlace(cats, "fight"), null);
  assert.equal(previousInPlace(cats, "blame")?.id, "fight");
  assert.equal(previousInPlace(cats, "outside"), null, "a new place starts fresh");
  assert.deepEqual(frameChains(cats, ["fight", "blame", "share", "outside"]), [["fight", "blame", "share"], ["outside"]]);
  assert.deepEqual(frameChains(cats, ["fight", "share"]), [["fight"], ["share"]], "a shot not being made breaks the chain");

  const frame = framePrompt("cartoon3d", "16:9", cats.shots[1], cats.characters, ["snowy", "mango", "kitchen"], true);
  assert.match(frame, /Place: Kitchen \(reference image 3\): a cozy sunny kitchen/);
  assert.match(frame, /Continuity: The cookie is still whole on the rug\./);
  assert.match(frame, /follows the previous shot \(reference image 4\)/);
  assert.doesNotMatch(framePrompt("cartoon3d", "16:9", cats.shots[0], cats.characters, []), /previous shot|reference image/);
});

test("clips: the place stays, products stay the same, characters say their lines in their voices", () => {
  const talk = clipPrompt("cartoon3d", cats.shots[0], cats.characters);
  assert.match(talk, /It stays this same place from start to end: one continuous shot, no cuts/);
  assert.match(talk, /Mango, in the voice of a playful little boy, about 6 years old \(a real young child's voice, not an adult's\), says: "No, it's mine!" Then Snowy/);
  assert.match(talk, /lips moving in sync/);
  assert.doesNotMatch(talk, /Nobody speaks/);
  assert.match(clipPrompt("cartoon3d", cats.shots[2], cats.characters), /Nobody speaks and lips don't move: no dialogue\./);

  const ad = normalizePlan({
    characters: [{ id: "bottle", name: "AquaPure bottle", kind: "product", look: "a slim grey bottle" }],
    shots: [{ action: "She unscrews the cap, then drinks.", cast: ["bottle"], narration: "Drink more water." }],
  });
  const clip = clipPrompt("realistic", ad.shots[0], ad.characters);
  assert.match(clip, /The AquaPure bottle keeps exactly the same shape, size, colours and material from start to end\./);
  assert.match(clip, /every step is shown, nothing appears or changes by itself/);
  assert.match(clip, /no dialogue \(a narrator is added later\)\./);
});

test("sound: talking shots keep the video's own sound at full volume", () => {
  assert.equal(clipVolume({ dialogue: true, narration: false, clipSound: false, hasAudio: true }), 1);
  assert.equal(clipVolume({ dialogue: true, narration: false, clipSound: true, hasAudio: false }), 0, "no sound track to keep");
  assert.equal(clipVolume({ dialogue: false, narration: true, clipSound: true, hasAudio: true }), 0.25, "quiet under the narrator");
  assert.equal(clipVolume({ dialogue: false, narration: false, clipSound: true, hasAudio: true }), 1);
  assert.equal(clipVolume({ dialogue: false, narration: true, clipSound: false, hasAudio: true }), 0);
});

test("pictures: only the plan and pictures steps; their own sizes; a video is never asked for a size it can't make", () => {
  assert.deepEqual([...stagesOf("image")], ["plan", "frames"]);
  assert.deepEqual([...stagesOf("film")], ["plan", "looks", "frames", "clips", "final"]);
  assert.deepEqual(aspectsOf("image"), ["1:1", "4:5", "9:16", "16:9"]);
  assert.deepEqual(aspectsOf("film"), ["16:9", "9:16"]);
  assert.equal(imageRequest("nano-banana-2-1", "p", [], "4:5").input.aspect_ratio, "4:5");
  assert.equal(videoRequest("veo3_lite", "p", "f", 8, "1:1").input.aspect_ratio, "16:9");
  assert.equal(videoRequest("kling-4", "p", "f", 8, "4:5").input.aspect_ratio, "9:16");
});

test("pictures: the prompt has the size, the team's photos as references, and only the words asked for", () => {
  const plan = normalizePlan({
    characters: [
      { id: "bottle", name: "AquaPure bottle", kind: "product", look: "a slim teal bottle with a white cap" },
      { id: "desk", name: "Office desk", kind: "place", look: "a sunny white desk by a window" },
    ],
    shots: [
      { id: "post", title: "Desk post", action: 'The bottle stands next to a laptop, with the headline "Stay fresh all day" in bold white letters across the top.', camera: "close-up at eye level", cast: ["bottle"], place: "desk" },
      { id: "plain", title: "Plain", action: "The bottle on a beach towel.", camera: "", cast: ["bottle"], place: "" },
    ],
  }, "image");
  const withWords = imagePrompt("product", "1:1", plan.shots[0], plan.characters, ["bottle"]);
  assert.match(withWords, /^A single square \(1:1\) picture\./);
  assert.match(withWords, /AquaPure bottle \(reference image 1\): a slim teal bottle/);
  assert.match(withWords, /Place: Office desk: a sunny white desk/, "the place has no photo: no reference number");
  assert.match(withWords, /Keep every person, product and place exactly as in its reference image/);
  assert.match(withWords, /only text in the picture is the words in quotes above, spelled exactly/);
  assert.doesNotMatch(withWords, /film frame|first moment/);
  assert.equal(normalizePlan({ characters: plan.characters, shots: plan.shots }, "image").shots[1].place, "", "a picture without a place isn't put in the only one");
  assert.equal(normalizePlan({ characters: plan.characters, shots: plan.shots.map((x) => ({ ...x, place: "" })) }).shots[1].place, "desk", "a film's shot is");
  const plain = imagePrompt("product", "4:5", normalizePlan(plan, "image").shots[1], plan.characters, []);
  assert.match(plain, /^A single portrait \(4:5\) picture\./);
  assert.doesNotMatch(plain, /Office desk/);
  assert.match(plain, /No text, captions, labels, logos or watermarks/);
  assert.doesNotMatch(plain, /reference image/);
});

test("checker: the shot it reads has what happens, who, where and what carries over", () => {
  const brief = checkBrief(cats, cats.shots[1]);
  assert.match(brief, /^Shot 2 of 4/);
  assert.match(brief, /What happens: /);
  assert.match(brief, /Place: Kitchen: a cozy sunny kitchen/);
  assert.match(brief, /In the shot: Snowy \(character\): .*; Mango \(character\): /);
  assert.match(brief, /Continuity from the shot before: The cookie is still whole on the rug\./);
  assert.match(checkBrief(cats, cats.shots[0]), /Spoken on screen: Mango, in the voice of a playful little boy/);
  const empty = normalizePlan({ characters: [], shots: [{ action: "Rain falls on a window." }] });
  assert.match(checkBrief(empty, empty.shots[0]), /Nobody is named in the shot\./);
  assert.doesNotMatch(checkBrief(empty, empty.shots[0]), /Place:|Continuity|Spoken/);
});

test("checker: a clip is looked at four times a second, four moments to a picture, always inside the clip", () => {
  const four = checkMoments(4);
  assert.deepEqual(four, [
    [0.1, 0.35, 0.6, 0.85],
    [1.1, 1.35, 1.6, 1.85],
    [2.1, 2.35, 2.6, 2.85],
    [3.1, 3.35, 3.6, 3.85],
  ]);
  assert.equal(checkMoments(8).length, 8, "one picture a second");
  assert.deepEqual(checkMoments(8).at(-1), [7.1, 7.35, 7.6, 7.85]);
  assert.deepEqual(checkMoments(null), four, "unknown length: as 4 seconds");
  const long = checkMoments(30);
  assert.equal(long.length, 12, "a long clip: 12 pictures spread evenly");
  assert.equal(long[0][0], 0.1);
  assert.equal(long.at(-1)!.at(-1), 29.85);
  const all = long.flat();
  assert.ok(all.every((t, i) => i === 0 || t > all[i - 1]), "in time order");
  assert.ok(checkMoments(0.6).flat().every((t) => t > 0 && t <= 0.45), "a very short clip: every moment inside it");
});

test("checker: its answer becomes the problems found, in order, with what the corrected version must show", () => {
  const ok = { ok: true, reason: "" };
  const pass = Object.fromEntries([...CLIP_CHECKS.map((id) => [id, ok]), ["fix", "ignored when everything passed"]]);
  assert.deepEqual(checkVerdict(pass, CLIP_CHECKS), { status: "passed", issues: [], fix: null });

  const v = checkVerdict(
    {
      people: ok,
      things: { ok: false, reason: " A wallet lies next to the card machine. " },
      positions: ok,
      no_text: { ok: false, reason: "" },
      action_once: { ok: false, reason: "at 3 s the card goes back into the machine" },
      fix: " The counter holds only the card machine. ",
    },
    CLIP_CHECKS,
  );
  assert.equal(v.status, "failed");
  assert.deepEqual(v.issues, [
    { check: "things", note: "A wallet lies next to the card machine." },
    { check: "no_text", note: "Failed the text check." },
    { check: "action_once", note: "at 3 s the card goes back into the machine" },
  ]);
  assert.equal(v.fix, "The counter holds only the card machine.");
  // a check that wasn't asked, or wasn't answered, is not a problem; a failure without a fix still fails
  const frame = checkVerdict({ action_once: { ok: false, reason: "x" }, people: { ok: false, reason: "An extra arm at the left edge." } }, FRAME_CHECKS);
  assert.deepEqual(frame, { status: "failed", issues: [{ check: "people", note: "An extra arm at the left edge." }], fix: null });
});

test("checker: a problem counts until the person ignores it", () => {
  const check = { status: "failed" as const, issues: [{ check: "people" as const, note: "x" }], fix: null, note: null, ignored: false };
  assert.equal(hasProblem({ check }), true);
  assert.equal(hasProblem({ check: { ...check, ignored: true } }), false);
  assert.equal(hasProblem({ check: { ...check, status: "passed" } }), false);
  assert.equal(hasProblem({ check: null }), false);
  assert.equal(hasProblem(undefined), false);
  // fixing a video keeps its storyboard picture only when the picture is right: passed, or its warning ignored
  assert.equal(pictureIsRight({ check: { ...check, status: "passed", issues: [] } }), true);
  assert.equal(pictureIsRight({ check: { ...check, ignored: true } }), true);
  assert.equal(pictureIsRight({ check }), false, "an open problem: the picture is made again too");
  assert.equal(pictureIsRight({ check: { ...check, status: "skipped" } }), false, "not checked: the picture is made again too");
  assert.equal(pictureIsRight({ check: null }), false);
});

test("plan: a description that is too long ends at its last whole sentence, never mid-word", () => {
  const long = "She presses a few keys. She pulls the card out once. No wallet is visible anywhere. The screen stays dark grey. Then";
  assert.equal(cleanText(long, 100), "She presses a few keys. She pulls the card out once. No wallet is visible anywhere.");
  assert.equal(cleanText("  short   text ", 100), "short text", "short text is only tidied");
  // no sentence end in the second half: cut at the last whole word
  assert.equal(cleanText("one two three four five six seven", 16), "one two three");
  assert.equal(cleanText(42, 10), "");
  const plan = normalizePlan({ characters: [], shots: [{ id: "s1", action: `${"A hand taps the keypad. ".repeat(40)}Th`, seconds: 8 }] });
  assert.ok(plan.shots[0].action.length <= 800);
  assert.ok(plan.shots[0].action.endsWith("keypad."));
});

test("plan: on-screen words, app screens, the end screen, small print and the language are kept", () => {
  const plan = normalizePlan({
    characters: [{ id: "maya", name: "Maya", kind: "person", look: "a woman" }, { id: "cafe", name: "Cafe", kind: "place", look: "a cafe" }],
    shots: [
      { id: "s1", action: "Maya taps her card.", cast: ["maya"], place: "cafe", onScreen: "  Earn points   on every purchase ", seconds: 6 },
      { id: "s2", action: "The rewards home screen.", cast: ["maya"], place: "cafe", dialogue: [{ speaker: "maya", line: "Hi" }], continuity: "x", screen: "scr_1234", onScreen: "Step 2: Pick a reward", seconds: 4 },
      { id: "s3", action: "Maya smiles.", cast: ["maya"], place: "cafe", screen: "bad id!", seconds: 6 },
    ],
    endCard: "Download now",
    note: "T&C apply",
    language: "Hindi",
  });
  assert.equal(plan.shots[0].onScreen, "Earn points on every purchase");
  assert.equal(plan.shots[0].screen, undefined, "a filmed shot has no screen");
  // a shot showing an app screen: nobody is in it, it's nowhere, nobody speaks
  assert.deepEqual([plan.shots[1].screen, plan.shots[1].cast, plan.shots[1].place, plan.shots[1].dialogue, plan.shots[1].continuity], ["scr_1234", [], "", [], ""]);
  assert.equal(plan.shots[2].screen, undefined, "an id that can't be an asset's is dropped");
  assert.deepEqual([plan.endCard, plan.note, plan.language], ["Download now", "T&C apply", "Hindi"]);
  // English is the default (not stored); pictures write their own words, so they keep none of these
  assert.equal(normalizePlan({ shots: [{ action: "x" }], language: "English" }).language, undefined);
  const pictures = normalizePlan({ shots: [{ action: "x", onScreen: "Sale", screen: "scr_1234" }], endCard: "Buy" }, "image");
  assert.deepEqual([pictures.shots[0].onScreen, pictures.shots[0].screen, pictures.endCard], [undefined, undefined, undefined]);
  // the app screen is free; the shot after it continues from the filmed shot before it
  assert.equal(estimateCredits("frame", DEFAULT_FILM_SETTINGS, plan.shots[1]), 0);
  assert.equal(estimateCredits("clip", DEFAULT_FILM_SETTINGS, plan.shots[1]), 0);
  assert.equal(previousInPlace(plan, "s3")?.id, "s1");
  assert.deepEqual(frameChains(plan, ["s1", "s3"]), [["s1", "s3"]]);
});

test("narration: the app's English voice can't read other languages", () => {
  assert.equal(latinOnly("Earn 20% extra cashback, this weekend!"), true);
  assert.equal(latinOnly("Café crème — naïve"), true);
  assert.equal(latinOnly("हर खरीदारी पर reward points"), false);
  const shot = { id: "s1", title: "t", action: "a", camera: "", narration: "Earn points", dialogue: [], place: "", continuity: "", seconds: 6, cast: [] };
  assert.equal(needsOtherVoice({ characters: [], shots: [shot] }), false);
  assert.equal(needsOtherVoice({ characters: [], shots: [shot], language: "Hindi" }), true, "Hindi written in Latin letters still needs a Hindi voice");
  assert.equal(needsOtherVoice({ characters: [], shots: [{ ...shot, narration: "पॉइंट्स कमाएं" }] }), true);
});

test("final edit: words over the video, an app screen as a still, the end screen and music", () => {
  const shots = [
    { clip: 6, voice: 3, narration: "Tap your card. Earn points.", clipVolume: 0, onScreen: "Earn {points} \\ fast" },
    { clip: 5, voice: 0, narration: "", clipVolume: 0, still: true, onScreen: "" },
  ];
  const { entries, total } = timeline(shots);
  const ass = overlayAss({ aspect: "16:9", shots, entries, total: total + 3, captions: true, note: "T&C apply", endCard: { start: total, seconds: 3, line: "Download now", name: "Rewardly", logo: false, color: "#1A73E8" }, color: "#1A73E8" })!;
  assert.match(ass, /PlayResX: 1280\nPlayResY: 720/);
  // the words are written as given (no styling can be slipped in), in the brand colour's box, at the shot's time
  assert.match(ass, /Dialogue: 0,0:00:00\.30,0:00:05\.80,Headline,,0,0,0,,\{\\fad\(250,250\)\}Earn points \/ fast/);
  assert.match(ass, /Caption,,0,0,0,,Tap your card\./);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:11\.00,Note,,0,0,0,,T&C apply/);
  assert.match(ass, /EndTitle,.*Rewardly/, "no logo: the brand's name is written large");
  assert.match(ass, /EndLine,.*Download now/);
  assert.match(ass, /Style: Headline,DejaVu Sans,50,&H00FFFFFF,&H00FFFFFF,&H10E8731A/, "white words on the blue box");
  assert.equal(overlayAss({ aspect: "16:9", shots: [{ clip: 4, voice: 0, narration: "", clipVolume: 0 }], entries: timeline([{ clip: 4, voice: 0, narration: "", clipVolume: 0 }]).entries, total: 4, captions: true, note: "", endCard: null, color: null }), null);
  assert.equal(assColor("#1A73E8"), "&H00E8731A");
  assert.equal(textOn("#FFD400"), "#111111", "dark words on yellow");
  assert.equal(textOn("#1A73E8"), "#FFFFFF");

  const g = filterGraph({ shots, entries, total: total + 3, aspect: "16:9", captions: "words.ass", styled: true, endCard: { seconds: 3, color: "#1A73E8", logo: 3 }, music: { input: 4, volume: 0.12 } });
  assert.match(g.filter, /\[1:v\]split=2\[sb1\]\[sf1\]/, "the screenshot is shown whole over a blurred copy");
  assert.match(g.filter, /gblur=sigma=24/);
  assert.match(g.filter, /color=c=0x1A73E8:s=1280x720:r=30:d=3\.000/);
  assert.match(g.filter, /\[3:v\]scale=640:216:force_original_aspect_ratio=decrease/);
  assert.match(g.filter, /\[v0\]\[v1\]\[vend\]concat=n=3/);
  assert.match(g.filter, /subtitles=words\.ass,fade/, "a styled file keeps its own styles");
  assert.match(g.filter, /\[4:a\]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:14\.000,asetpts=PTS-STARTPTS,volume=0\.12/);
  assert.equal(g.audio, true);
  assert.doesNotMatch(g.filter, /\[1:a\]/, "a still has no sound of its own");
});

test("music: the brand kit's first track unless the video picks another, or none", () => {
  const kit = { music: [{ id: "trk_aaaa", name: "Upbeat", seconds: 60 }, { id: "trk_bbbb", name: "Calm", seconds: 90 }] };
  assert.equal(filmMusic(kit, "auto")?.name, "Upbeat");
  assert.equal(filmMusic(kit, "trk_bbbb")?.name, "Calm");
  assert.equal(filmMusic(kit, "none"), null);
  assert.equal(filmMusic(kit, "trk_gone"), null);
  assert.equal(filmMusic({ music: [] }, "auto"), null);
});

test("a model failing on kie.ai's side says so, that nothing was charged, and what to do", () => {
  const veo = failedOnKie({ kind: "clip", model: "veo3_lite" }, "Internal Error, Please try again later.", 0);
  assert.match(veo, /^Veo 3\.1 Lite failed on kie\.ai's side/);
  assert.match(veo, /nothing was charged/);
  assert.match(veo, /pick another video model/);
  assert.doesNotMatch(failedOnKie({ kind: "frame", model: "nano-banana-2" }, "Internal Error, Please try again later.", 0), /video model/);
  assert.doesNotMatch(failedOnKie({ kind: "clip", model: "veo3_lite" }, "Internal Error", 30), /nothing was charged/);
  // any other reason is passed on as it is
  assert.equal(failedOnKie({ kind: "clip", model: "veo3_lite" }, "Audio generation failed.", 0), "The model couldn't make it: Audio generation failed.");
});
