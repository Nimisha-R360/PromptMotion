// AI films: the shot list, the prompts, what each step costs, the kie.ai requests and the final edit — everything
// worked out before a model is called or ffmpeg runs (no credits spent here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { editPrompt, colourClash, withoutColours, SHARED_THINGS, SILENT_SHOT_SOUND, withoutSounds, withLook, headcountVerdict, spotBox, propThings, propsText, propsVerdict, backgroundPeople, checkBrief, checkMoments, checkVerdict, firstInPlace, framingBox, keepLayoutMatch, MIN_FRAMING, solidMoments, withSolidLook, cleanText, clipPrompt, frameChains, framePrompt, imagePrompt, latinOnly, lookPrompt, needsOtherVoice, normalizePlan, planSeconds, previousInPlace, readyVerdict, shotKey, speechSeconds, storyVerdict } from "@backend/lib/film/plan";
import { failedOnKie, imageRequest, videoRequest, voiceRequest } from "@backend/lib/film/requests";
import { changedPicture, changedVideo, redoList } from "@agents/film";
import { assColor, captionLines, captionsSrt, clipVolume, filterGraph, overlayAss, textOn, timeline } from "@backend/lib/film/timeline";
import { filmMusic } from "@backend/lib/brand-types";
import { aspectsOf, CLIP_CHECKS, clipSeconds, DEFAULT_FILM_SETTINGS, estimateCredits, FRAME_CHECKS, hasProblem, notReady, pictureIsRight, stagesOf, type FilmSettings } from "@backend/lib/film/types";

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
  assert.match(clip, /Nobody talks: everyone keeps their mouth closed/);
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

test("final edit: a shot waits for its narration (its clip a little slower, then held on its last picture)", () => {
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
      [8, 6.7, 0.7, 8.3],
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
  assert.match(g.filter, /\[1:v\]scale=1280:720:.*setpts=1\.5\*\(PTS-STARTPTS\).*tpad=stop_mode=clone:stop_duration=0\.700\[v1\]/);
  assert.doesNotMatch(g.filter, /\[0:v\][^;]*tpad/);
  assert.match(g.filter, /\[v0\]\[v1\]\[v2\]concat=n=3:v=1:a=0\[vc\]/);
  assert.match(g.filter, /subtitles=captions\.srt:force_style='[^']*FontSize=15/);
  // voices are inputs 3 and 4 (after the 3 clips), placed at 0.3 s and 8.3 s; clip 1's own sound joins quietly, slowed
  // with its picture and faded in and out
  assert.match(g.filter, /\[3:a\][^;]*adelay=300:all=1\[a0\]/);
  assert.match(g.filter, /\[4:a\][^;]*adelay=8300:all=1\[a1\]/);
  assert.match(g.filter, /\[1:a\]atrim=0:4\.000,asetpts=PTS-STARTPTS,atempo=0\.667,afade=t=in:d=0\.25,afade=t=out:st=5\.500:d=0\.5,[^;]*volume=0\.25,adelay=8000:all=1\[c1\]/);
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

test("plan: no voice-over where people talk on screen; the narrator's words are said by whoever speaks last", () => {
  const talk = normalizePlan({
    characters: [
      { name: "Meera", kind: "person", look: "HR manager" },
      { name: "Nisha", kind: "person", look: "employee" },
    ],
    shots: [
      { action: "Nisha speaks; Meera answers.", cast: ["Meera", "Nisha"], narration: "Under POSH, every complaint is heard.", dialogue: [{ speaker: "Nisha", line: "Something happened." }, { speaker: "Meera", line: "Thank you for telling me." }] },
      { action: "Nisha breathes out.", cast: ["Nisha"], narration: "Speak up." },
    ],
  });
  const [spoken, quiet] = talk.shots;
  assert.equal(spoken.narration, "", "no voice-over over moving lips");
  assert.deepEqual(spoken.dialogue.at(-1), { speaker: "meera", line: "Under POSH, every complaint is heard." });
  assert.equal(spoken.dialogue.length, 3);
  assert.equal(quiet.narration, "Speak up.", "a shot where nobody talks keeps its narrator");
  assert.deepEqual(normalizePlan(talk), talk, "saving it again changes nothing");
});

test("continuity: a shot continues from the shot before it in the same place; frames are made in that order", () => {
  assert.equal(previousInPlace(cats, "fight"), null);
  assert.equal(previousInPlace(cats, "blame")?.id, "fight");
  assert.equal(previousInPlace(cats, "outside"), null, "a new place starts fresh");
  assert.deepEqual(frameChains(cats, ["fight", "blame", "share", "outside"]), [["fight", "blame", "share"], ["outside"]]);
  assert.deepEqual(frameChains(cats, ["fight", "share"]), [["fight"], ["share"]], "a shot not being made breaks the chain");

  const frame = framePrompt("cartoon3d", "16:9", cats.shots[1], cats.characters, ["snowy", "mango", "kitchen"], { previous: true });
  assert.match(frame, /Place: Kitchen \(reference image 3\): a cozy sunny kitchen/);
  assert.match(frame, /Continuity: The cookie is still whole on the rug\./);
  assert.match(frame, /follows the previous shot \(reference image 4\)/);
  assert.doesNotMatch(frame, /first shot of this scene/);
  assert.doesNotMatch(framePrompt("cartoon3d", "16:9", cats.shots[0], cats.characters, []), /previous shot|reference image/);
});

test("layout: a place's floor plan is kept in every picture, and later shots copy the scene's first picture", () => {
  const office = normalizePlan({
    characters: [
      { id: "maya", name: "Maya", kind: "person", look: "a barista in a green apron", layout: "ignored for people" },
      { id: "cafe", name: "Cafe", kind: "place", look: "a bright cafe", layout: "A long counter runs along the back wall. Maya works behind it at the till." },
    ],
    shots: [
      { id: "s1", place: "cafe", cast: ["maya"], action: "Maya smiles at the till." },
      { id: "s2", place: "cafe", cast: ["maya"], action: "Maya pours milk." },
      { id: "s3", place: "cafe", cast: ["maya"], action: "Maya hands over a cup." },
    ],
  });
  assert.equal(office.characters[1].layout, "A long counter runs along the back wall. Maya works behind it at the till.");
  assert.equal("layout" in office.characters[0], false, "only places have a layout");
  assert.equal(normalizePlan({ characters: [{ name: "Cafe", kind: "place", look: "x" }], shots: [] }).characters[0].layout, undefined, "older plans: none");

  // the scene's first shot: every later shot there copies how the place is laid out from it
  assert.equal(firstInPlace(office, "s1"), null);
  assert.equal(firstInPlace(office, "s2")?.id, "s1");
  assert.equal(firstInPlace(office, "s3")?.id, "s1");
  assert.equal(firstInPlace(cats, "outside"), null, "a new place starts fresh");

  const third = framePrompt("realistic", "16:9", office.shots[2], office.characters, ["maya", "cafe"], { first: true, previous: true });
  assert.match(third, /Layout of Cafe, the same in every shot here: A long counter runs along the back wall\. Maya works behind it at the till\./);
  assert.match(third, /Reference image 3 is the first shot of this scene: the room is laid out exactly as there/);
  assert.match(third, /follows the previous shot \(reference image 4\)/);
  assert.match(imagePrompt("realistic", "16:9", office.shots[0], office.characters, []), /Layout of Cafe/);
  assert.doesNotMatch(framePrompt("cartoon3d", "16:9", cats.shots[1], cats.characters, []), /Layout of/, "no layout written: no line");
});

/** the few calls of sharp (the backend's image package) the framing test uses */
interface SharpImage {
  composite(layers: { input: Buffer; left: number; top: number }[]): SharpImage;
  png(): SharpImage;
  toBuffer(): Promise<Buffer>;
  toFile(file: string): Promise<unknown>;
  metadata(): Promise<{ width?: number; height?: number }>;
  stats(): Promise<{ channels: { mean: number }[] }>;
}
type Sharp = (input: string | { create: { width: number; height: number; channels: 3; background: string } }) => SharpImage;

test("same room in every shot: the floor plan follows the place's picture, later shots are cut out of the scene's first picture", async () => {
  const office = normalizePlan({
    characters: [
      { id: "priya", name: "Priya", kind: "person", look: "a woman in a cream blouse" },
      { id: "kabir", name: "Kabir", kind: "person", look: "a man in a white shirt" },
      { id: "arjun", name: "Arjun", kind: "person", look: "a man in a navy blazer" },
      { id: "office", name: "Open office", kind: "place", look: "a bright open office", layout: "One long shared desk. Priya sits at its near left end; Kabir at the far right.", layoutFrom: "look-1" },
    ],
    shots: [
      { id: "s1", place: "office", cast: ["priya", "kabir", "arjun"], action: "Everyone works.", camera: "Wide establishing shot." },
      { id: "s2", place: "office", cast: ["arjun", "priya"], action: "Arjun sits down.", camera: "Medium shot.", continuity: "Kabir works at his desk." },
      { id: "s3", place: "office", cast: ["kabir", "priya"], action: "Kabir walks to Priya.", camera: "Medium two-shot." },
    ],
  });
  // which picture of the place the floor plan describes is kept (places only)
  assert.equal(office.characters[3].layoutFrom, "look-1");
  assert.equal(normalizePlan({ characters: [{ name: "P", kind: "person", look: "x", layoutFrom: "a" }], shots: [] }).characters[0].layoutFrom, undefined);
  // … and stays when the director leaves the floor plan as it was; a changed one is matched to the picture again
  const same = normalizePlan({ characters: [{ id: "office", name: "Open office", kind: "place", look: "x", layout: office.characters[3].layout }], shots: [] });
  const changed = normalizePlan({ characters: [{ id: "office", name: "Open office", kind: "place", look: "x", layout: "Two rows of desks." }], shots: [] });
  keepLayoutMatch(office, same);
  keepLayoutMatch(office, changed);
  assert.equal(same.characters[0].layoutFrom, "look-1");
  assert.equal(changed.characters[0].layoutFrom, undefined);

  // the box the vision model chose, made safe: inside the picture, not too small, nearly whole = whole
  assert.deepEqual(framingBox({ fits: true, left: 0.1, top: 0.3, size: 0.5 }), { left: 0.1, top: 0.3, size: 0.5 });
  assert.deepEqual(framingBox({ fits: true, left: 0.9, top: -1, size: 0.6 }), { left: 0.4, top: 0, size: 0.6 }, "kept inside the picture");
  assert.equal(framingBox({ fits: true, left: 0, top: 0, size: 0.1 })?.size, MIN_FRAMING, "never smaller than the least that can be redrawn");
  assert.deepEqual(framingBox({ fits: true, left: 0.02, top: 0.01, size: 0.97 }), { left: 0, top: 0, size: 1 });
  assert.equal(framingBox({ fits: false, left: 0, top: 0, size: 1 }), null, "another side of the room: made from references");
  assert.equal(framingBox({ fits: true, left: 0, top: 0, size: "big" }), null);

  // the prompt: the cut-out view is the picture to redraw; the place's own picture isn't sent with it
  const cut = framePrompt("realistic", "16:9", office.shots[2], office.characters, ["kabir", "priya"], { base: true, previous: true });
  assert.match(cut, /Reference image 3 is this shot's view, cut from the first shot of this scene: make exactly this view/);
  assert.match(cut, /Change only the people/);
  assert.match(cut, /If the written layout and this picture differ, the picture is right\./);
  assert.match(cut, /previous shot \(reference image 4\).*The room and furniture are as in reference image 3\./);
  assert.match(cut, /Place: Open office: a bright open office/, "no reference number for the place");
  assert.doesNotMatch(cut, /is the first shot of this scene: the room is laid out/);
  assert.doesNotMatch(framePrompt("realistic", "16:9", office.shots[1], office.characters, ["arjun"], { base: true }), /previous shot/);

  // the checker knows the floor plan, and colleagues at their own desks aren't extra people
  assert.deepEqual(backgroundPeople(office, office.shots[1]).map((c) => c.name), ["Kabir"]);
  const brief = checkBrief(office, office.shots[1]);
  assert.match(brief, /Layout of Open office \(who sits or stands where\): One long shared desk\./);
  assert.match(brief, /May also be seen in the background, at their own spot from the layout \(not extra people\): Kabir\./);
  assert.doesNotMatch(checkBrief(office, office.shots[0]), /May also be seen/, "everyone is in the shot");

  // cutting the view out: the part of the picture, enlarged back to its size
  const os = await import("node:os");
  const path = await import("node:path");
  const fs = await import("node:fs");
  const { createRequire } = await import("node:module");
  // sharp is the backend's package (the tests run from backend/)
  const sharp = createRequire(path.resolve("package.json"))("sharp") as Sharp;
  const { cutOut } = await import("@backend/lib/film/framing");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-framing-"));
  try {
    const left = await sharp({ create: { width: 160, height: 90, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const src = path.join(dir, "first.png");
    // red on the left half, blue on the right half
    await sharp({ create: { width: 320, height: 180, channels: 3, background: "#0000ff" } }).composite([{ input: left, left: 0, top: 0 }, { input: left, left: 0, top: 90 }]).png().toFile(src);
    const out = path.join(dir, "cut.jpg");
    await cutOut(src, { left: 0.5, top: 0.25, size: 0.5 }, out);
    const meta = await sharp(out).metadata();
    assert.deepEqual([meta.width, meta.height], [320, 180], "the first picture's size");
    const { channels } = await sharp(out).stats();
    assert.ok(channels[2].mean > 200 && channels[0].mean < 40, "only the blue right half");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("clips: the place stays, products stay the same, characters say their lines in their voices", () => {
  const talk = clipPrompt("cartoon3d", cats.shots[0], cats.characters);
  assert.match(talk, /It stays this same place from start to end: one continuous shot, no cuts/);
  assert.match(talk, /Mango, in the voice of a playful little boy, about 6 years old \(a real young child's voice, not an adult's\), says: "No, it's mine!" Then Snowy/);
  assert.match(talk, /lips moving in sync/);
  // the lines are spoken in the plan's language (without one, the video model picks a language itself)
  assert.match(talk, /spoken aloud on screen in English in this order/);
  assert.match(clipPrompt("cartoon3d", cats.shots[0], cats.characters, "Hindi"), /spoken aloud on screen in Hindi in this order/);
  assert.doesNotMatch(talk, /Nobody talks/);
  const quiet = clipPrompt("cartoon3d", cats.shots[2], cats.characters);
  assert.match(quiet, /Nobody talks: everyone keeps their mouth closed from start to end/);
  // Google's audio filter blocks most silent shots: soft piano passed where room sounds and birdsong were blocked
  assert.ok(quiet.includes(`${SILENT_SHOT_SOUND} Nobody talks`));
  assert.doesNotMatch(quiet, /room tone|background sound/i);
  assert.ok(!talk.includes(SILENT_SHOT_SOUND));

  const ad = normalizePlan({
    characters: [{ id: "bottle", name: "AquaPure bottle", kind: "product", look: "a slim grey bottle" }],
    shots: [{ action: "She unscrews the cap, then drinks.", cast: ["bottle"], narration: "Drink more water." }],
  });
  const clip = clipPrompt("realistic", ad.shots[0], ad.characters);
  assert.match(clip, /The AquaPure bottle keeps exactly the same shape, size, colours and material from start to end\./);
  assert.match(clip, /every step is shown, nothing appears or changes by itself/);
  // the narrator isn't mentioned to the video model (it can't show it); mouths stay closed
  assert.doesNotMatch(clip, /narrator/);
  assert.match(clip, /keeps their mouth closed/);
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

test("checker: the physics look sees a clip one frame every half second, full size, always inside the clip", () => {
  assert.deepEqual(solidMoments(4), [0.1, 0.6, 1.1, 1.6, 2.1, 2.6, 3.1, 3.6]);
  const eight = solidMoments(8);
  assert.equal(eight.length, 16);
  assert.ok(eight.includes(5.6), "the moment the man in the office turned see-through");
  assert.equal(eight.at(-1), 7.6);
  assert.deepEqual(solidMoments(null), solidMoments(4), "unknown length: as 4 seconds");
  const long = solidMoments(30);
  assert.equal(long.length, 24, "a long clip: at most 24 frames, spread evenly");
  assert.equal(long[0], 0.1);
  assert.ok(long.at(-1)! <= 29.85 && long.at(-1)! > 29);
  assert.ok(long.every((t, i) => i === 0 || t > long[i - 1]), "in time order");
  assert.deepEqual(solidMoments(0.6), [0.1], "a very short clip: one frame inside it");
});

test("checker: a video's physics look joins the shot checks, with both fixes when both found something", () => {
  const ok = { ok: true, reason: "" };
  const shotChecks = { people: ok, things: { ok: false, reason: "a second card at 2 s" }, fix: "Only one card is on the counter." };
  const solid = { solid: { ok: false, reason: "at 5.6 s the man turns see-through" }, fix: "The man stays solid beside the desk." };
  const both = withSolidLook(shotChecks, solid);
  assert.deepEqual(both.solid, solid.solid);
  assert.equal(both.fix, "Only one card is on the counter. The man stays solid beside the desk.");
  assert.deepEqual(checkVerdict(both, CLIP_CHECKS).issues.map((i) => i.check), ["things", "solid"]);
  // a passing look adds no fix; a look that couldn't run leaves the shot checks as they were
  assert.equal(withSolidLook(shotChecks, { solid: ok, fix: "" }).fix, "Only one card is on the counter.");
  assert.equal(withSolidLook(shotChecks, null), shotChecks);
  assert.ok(CLIP_CHECKS.includes("solid") && FRAME_CHECKS.includes("solid"));
});

test("checker: a video's props look (typing with only papers) joins the shot checks and never applies to a picture", () => {
  const ok = { ok: true, reason: "" };
  const shotChecks = { people: ok, fix: "" };
  const props = { props: { ok: false, reason: "from 3 s Nisha types with only papers" }, fix: "Nisha reads the pages on her table." };
  const joined = withLook(shotChecks, "props", props);
  assert.deepEqual(checkVerdict(joined, CLIP_CHECKS), { status: "failed", issues: [{ check: "props", note: "from 3 s Nisha types with only papers" }], fix: "Nisha reads the pages on her table." });
  assert.equal(withLook(shotChecks, "props", null), shotChecks);
  assert.ok(CLIP_CHECKS.includes("props") && FRAME_CHECKS.includes("props"));
});

test("checker: the headcount look flags a person who appears twice, or a stranger, in at least two frames", () => {
  const names = ["Omar", "Nisha", "Rohan", "Meera"];
  const f = (second: number, ...who: string[]) => ({ second, people: who.map((w) => ({ who: w })) });
  // the clip that showed it: Omar at his desk and, from 2 s, a second Omar at the central table
  const doubled = headcountVerdict([f(0.1, "Omar", "Meera", "Nisha", "Rohan"), f(2.1, "Omar", "Meera", "omar", "Nisha", "Rohan"), f(3.1, "Omar", "Meera", "Omar", "Nisha", "Rohan")], names);
  assert.deepEqual(doubled.headcount, { ok: false, reason: "from 2.1 s Omar appears twice (a person too many)" });
  assert.match(doubled.fix, /^Exactly 4 people are in the room, Omar, Nisha, Rohan, Meera, each once/);
  // one misread frame isn't a problem; a stranger in two frames is
  assert.equal(headcountVerdict([f(0.1, "Omar", "Omar"), f(1.1, "Omar")], names).headcount.ok, true);
  assert.equal(headcountVerdict([f(0.1, "Omar", "unknown"), f(1.1, "Omar", "unknown")], names).headcount.reason, "from 0.1 s a person appears who isn't in the shot");
  assert.ok(CLIP_CHECKS.includes("headcount") && !FRAME_CHECKS.includes("headcount"));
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

test("final edit: a clip's own sound is read from its second input, so a dissolve can't stall ffmpeg", () => {
  const shots = [
    { clip: 6, voice: 3, narration: "A fresh start begins at Breathe Studio today.", clipVolume: 0.25, sound: 4 },
    { clip: 3, voice: 2, narration: "First class free.", clipVolume: 0, graphic: true },
  ];
  const { entries, total } = timeline(shots);
  const g = filterGraph({ shots, entries, total, aspect: "9:16", captions: null });
  assert.match(g.filter, /\[4:a\]atrim=0:6\.000,asetpts=PTS-STARTPTS,afade=t=in:d=0\.25,afade=t=out:st=5\.500:d=0\.5,/);
  assert.doesNotMatch(g.filter, /\[0:a\]/, "never from the input its picture comes from");
  assert.match(g.filter, /xfade=transition=fade/);
});

test("props: the director's list of each person's things is kept, cleaned and told to the picture, the video and the checker", () => {
  const plan = normalizePlan({
    characters: [
      { id: "office", name: "Office", kind: "place", look: "open office" },
      { id: "rohan", name: "Rohan", kind: "person", look: "pale blue shirt" },
      { id: "nisha", name: "Nisha", kind: "person", look: "navy blazer" },
      { id: "mug", name: "Mug", kind: "product", look: "white mug" },
    ],
    shots: [
      {
        id: "shot-1",
        place: "office",
        action: "Rohan types at his desk while Nisha reads.",
        cast: ["rohan", "nisha"],
        props: [
          { who: "rohan", things: "1 laptop, 1 phone in his right hand" },
          { who: "Nisha", things: "printed papers and a pen" },
          { who: "rohan", things: "a second entry is dropped" },
          { who: "mug", things: "a product isn't a person" },
          { who: "nobody", things: "unknown people are dropped" },
        ],
        seconds: 8,
      },
      { id: "shot-2", place: "office", action: "A headline.", graphic: { kind: "headline", words: "Respect boundaries" }, props: [{ who: "rohan", things: "1 laptop" }], seconds: 3 },
    ],
  });
  assert.deepEqual(plan.shots[0].props, [
    { who: "rohan", things: "1 laptop, 1 phone in his right hand" },
    { who: "nisha", things: "printed papers and a pen" },
  ]);
  assert.equal(plan.shots[1].props, undefined, "a graphic has nobody in it");
  assert.equal(normalizePlan(plan).shots[0].props?.length, 2, "a saved plan keeps its props");

  const text = propsText(plan.shots[0], plan.characters);
  assert.equal(text, "Rohan: 1 laptop, 1 phone in his right hand; Nisha: printed papers and a pen");
  assert.ok(framePrompt("realistic", "16:9", plan.shots[0], plan.characters, []).includes(`exactly these and the same number: ${text}.`));
  assert.match(clipPrompt("realistic", plan.shots[0], plan.characters), /What each person has, as in the first frame: Rohan: 1 laptop.*nothing is added, taken away or multiplied/);
  assert.ok(checkBrief(plan, plan.shots[0]).includes(text));

  // someone with things of their own listed is seen in the shot, so they're in its cast (and their picture is sent)
  const forgot = normalizePlan({
    characters: plan.characters,
    shots: [{ id: "shot-1", place: "office", action: "Nisha waves.", cast: ["rohan"], props: [{ who: "rohan", things: "1 laptop" }, { who: "nisha", things: "empty hands" }, { who: "office", things: "1 plant on the shelf" }], seconds: 4 }],
  });
  assert.deepEqual(forgot.shots[0].cast, ["rohan", "nisha"], "the place's shared things don't make it a cast member");
});

test("props: a person's things are read as a counted list", () => {
  // where a thing starts isn't part of what's counted: a phone laid on the desk is still his phone
  assert.deepEqual(propThings("1 laptop, a phone in his right hand and two pens on the desk"), [
    { thing: "laptop", count: 1 },
    { thing: "phone", count: 1, where: "in his right hand" },
    { thing: "pens", count: 2, where: "on the desk" },
  ]);
  assert.deepEqual(propThings("printed papers; 1 folder (blue and grey)"), [
    { thing: "printed papers", count: null },
    { thing: "folder (blue and grey)", count: 1 },
  ]);
  assert.deepEqual(propThings("empty hands"), []);
  assert.deepEqual(propThings("Nothing."), []);
  // "empty hands" after a thing on the table says his hands are free: it isn't a thing to find (it was reported missing)
  assert.deepEqual(propThings("1 small plain sample box on the table, empty hands"), [{ thing: "small plain sample box", count: 1, where: "on the table" }]);
  assert.deepEqual(propThings("1 mug on the desk and hands free"), [{ thing: "mug", count: 1, where: "on the desk" }]);
  assert.deepEqual(propThings("a hand towel, nothing else"), [{ thing: "hand towel", count: 1 }]);
});

test("props: the counts become a verdict, a picture against the list, a video against how it starts", () => {
  const people = [
    { name: "Rohan", things: propThings("1 laptop, 1 phone") },
    { name: "Nisha", things: propThings("printed papers, 1 folder") },
  ];
  const m = (things: [string, number][], extra = "", mimes = "") => ({ things: things.map(([thing, seen]) => ({ thing, seen })), extra, mimes });
  // a storyboard picture: a missing folder and a second phone
  const picture = propsVerdict(
    people,
    [
      { who: "Rohan", moments: [m([["laptop", 1], ["phone", 2]])] },
      { who: "nisha", moments: [m([["printed papers", 3], ["folder", 0]])] },
    ],
    [0],
  );
  assert.deepEqual(picture.props, { ok: false, reason: "Rohan has 2 × phone (planned 1); Nisha's folder is missing" });
  assert.match(picture.fix, /^Each person has exactly these things .*Rohan: 1 laptop, 1 phone; Nisha: printed papers, 1 folder\.$/);
  // uncounted things only need to be there; the right numbers pass
  assert.equal(propsVerdict(people, [{ who: "Rohan", moments: [m([["laptop", 1], ["phone", 1]])] }, { who: "Nisha", moments: [m([["printed papers", 5], ["folder", 1]])] }], [0]).props.ok, true);

  // a video: the clip that showed it, Nisha typing on papers, pens multiplying at Rohan's desk, her folder vanishing
  const seconds = [0.1, 1.1, 2.1, 3.1];
  const video = propsVerdict(
    people,
    [
      { who: "Rohan", moments: [m([["laptop", 1], ["phone", 1]]), m([["laptop", 1], ["phone", 1]], "2 pens"), m([["laptop", 1], ["phone", 1]], "3 pens"), m([["laptop", 1], ["phone", 1]], "3 pens")] },
      {
        who: "Nisha",
        moments: [m([["printed papers", 1], ["folder", 1]]), m([["printed papers", 1], ["folder", 1]], "", "types on papers with no laptop"), m([["printed papers", 1], ["folder", 0]], "", "types on papers with no laptop"), m([["printed papers", 1], ["folder", 0]])],
      },
    ],
    seconds,
  );
  assert.equal(video.props.ok, false);
  assert.match(video.props.reason, /from 1\.1 s new things appear with Rohan: 2 pens/);
  assert.match(video.props.reason, /from 2\.1 s Nisha's folder is gone/);
  assert.match(video.props.reason, /from 1\.1 s Nisha types on papers with no laptop/);
  assert.match(video.fix, /^Each person keeps exactly the things they start with/);
  // one odd moment is a misread, not a problem; a video starts from its picture, so a picture's mistake isn't counted twice
  const once = propsVerdict(people, [{ who: "Rohan", moments: [m([["laptop", 1], ["phone", 2]]), m([["laptop", 1], ["phone", 2]]), m([["laptop", 1], ["phone", 3]], "1 pen"), m([["laptop", 1], ["phone", 2]])] }], seconds);
  assert.deepEqual(once.props, { ok: true, reason: "" });
});

test("props: what starts in a box may come out (never more of it); the things nobody owns are listed and counted too", () => {
  // the R360 film: the card Vikram lifts out of the box was "new things appear with Vikram: 1 card", twice
  const box = propThings("1 small plain brown cardboard box with 1 teal card inside on the table, empty hands");
  assert.deepEqual(box, [
    { thing: "small plain brown cardboard box", count: 1, where: "on the table" },
    { thing: "teal card", count: 1, inside: "small plain brown cardboard box" },
  ]);
  assert.deepEqual(propThings("1 tray holding 4 paper cups"), [
    { thing: "tray", count: 1 },
    { thing: "paper cups", count: 4, inside: "tray" },
  ]);
  assert.deepEqual(propThings("1 phone with a cracked screen"), [{ thing: "phone with a cracked screen", count: 1 }], "only a container's contents");
  // as the director wrote it: where the box is, then what's inside
  assert.deepEqual(propThings("1 sealed plain brown cardboard box on the centre of the meeting table with 8 matte deep teal credit card samples inside"), [
    { thing: "sealed plain brown cardboard box", count: 1, where: "on the centre of the meeting table" },
    { thing: "matte deep teal credit card samples", count: 8, inside: "sealed plain brown cardboard box" },
  ]);
  // more than one thing inside: the "and" between them doesn't cut the box's contents
  const gift = [
    { thing: "matte red gift box with a gold ribbon", count: 1 },
    { thing: "pair of black wireless headphones", count: 1, inside: "matte red gift box with a gold ribbon" },
    { thing: "small white thank-you card", count: 1, inside: "matte red gift box with a gold ribbon" },
  ];
  assert.deepEqual(propThings("1 matte red gift box with a gold ribbon with 1 pair of black wireless headphones and 1 small white thank-you card inside"), gift);
  assert.deepEqual(propThings("1 matte red gift box with a gold ribbon with 1 pair of black wireless headphones, 1 small white thank-you card inside, 1 phone"), [...gift, { thing: "phone", count: 1 }]);
  assert.deepEqual(propThings("1 tray with 4 paper cups and 2 napkins on it on the table"), [
    { thing: "tray", count: 1, where: "on the table" },
    { thing: "paper cups", count: 4, inside: "tray" },
    { thing: "napkins", count: 2, inside: "tray" },
  ]);
  assert.deepEqual(propThings("1 phone with a cracked screen, 1 laptop, 1 box with 1 card inside"), [
    { thing: "phone with a cracked screen", count: 1 },
    { thing: "laptop", count: 1 },
    { thing: "box", count: 1 },
    { thing: "card", count: 1, inside: "box" },
  ], "a thing with a feature isn't a container of the next ones");

  const m = (things: [string, number][], extra = "") => ({ things: things.map(([thing, seen]) => ({ thing, seen })), extra, mimes: "" });
  const vikram = [{ name: "Vikram", things: box }];
  const seconds = [0.1, 1.1, 2.1, 3.1];
  // hidden in the box, then lifted out: right
  const lifted = propsVerdict(vikram, [{ who: "Vikram", moments: [m([["small plain brown cardboard box", 1], ["teal card", 0]]), m([["small plain brown cardboard box", 1], ["teal card", 1]]), m([["small plain brown cardboard box", 1], ["teal card", 1]]), m([["small plain brown cardboard box", 1], ["teal card", 1]])] }], seconds);
  assert.deepEqual(lifted.props, { ok: true, reason: "" });
  // a box that holds 1 card and gives out 3: wrong, in the video and in a picture
  const many = propsVerdict(vikram, [{ who: "Vikram", moments: [m([["small plain brown cardboard box", 1], ["teal card", 0]]), m([["small plain brown cardboard box", 1], ["teal card", 3]]), m([["small plain brown cardboard box", 1], ["teal card", 3]]), m([["small plain brown cardboard box", 1], ["teal card", 3]])] }], seconds);
  assert.equal(many.props.reason, "from 1.1 s Vikram has 3 × teal card (only 1 in the small plain brown cardboard box)");
  assert.match(many.fix, /Vikram: 1 small plain brown cardboard box, 1 teal card inside the small plain brown cardboard box\)\.$/);
  assert.equal(propsVerdict(vikram, [{ who: "Vikram", moments: [m([["small plain brown cardboard box", 1], ["teal card", 0]])] }], [0]).props.ok, true, "a picture: the card is in the box, out of sight");

  // the things on the meeting table: the box that turned teal in shot 3 is "missing" as a plain brown box
  const plan = normalizePlan({
    characters: [
      { name: "Vikram", kind: "person", look: "green shirt" },
      { name: "Marketing office", kind: "place", look: "long table" },
      { name: "Lobby", kind: "place", look: "sofa" },
    ],
    shots: [
      {
        action: "Vikram smiles.",
        cast: ["Vikram"],
        place: "Marketing office",
        props: [
          { who: "Marketing office", things: "1 open plain brown cardboard box on the meeting table" },
          { who: "Vikram", things: "1 white mug in his right hand" },
          { who: "Lobby", things: "1 vase" },
        ],
      },
    ],
  });
  const shot = plan.shots[0];
  assert.deepEqual(shot.props, [
    { who: "vikram", things: "1 white mug in his right hand" },
    { who: "marketing-office", things: "1 open plain brown cardboard box on the meeting table" },
  ], "the shot's own place only, after the people");
  assert.equal(propsText(shot, plan.characters), "Vikram: 1 white mug in his right hand; on the tables and shelves, nobody's own: 1 open plain brown cardboard box on the meeting table");
  assert.match(clipPrompt("realistic", shot, plan.characters), /uses only their own things and the shared ones; what is inside a box/);
  assert.match(framePrompt("realistic", "16:9", shot, plan.characters, []), /nobody's own: 1 open plain brown cardboard box on the meeting table/);
  const table = [{ name: SHARED_THINGS, things: propThings(shot.props![1].things), shared: true }];
  const none = propsVerdict(table, [{ who: SHARED_THINGS, moments: [m([["open plain brown cardboard box", 0]])] }], [0]);
  assert.equal(none.props.reason, "the open plain brown cardboard box is missing");
  assert.match(none.fix, /on the tables, nobody's own: 1 open plain brown cardboard box\.$/);
  // the box seen, but teal: the vision model says the colour it sees, the code compares it with the list
  const seenAs = (colour: string, moments = 1) => ({ who: SHARED_THINGS, moments: Array.from({ length: moments }, () => ({ things: [{ thing: "open plain brown cardboard box", seen: 1, colour }], extra: "", mimes: "" })) });
  assert.equal(propsVerdict(table, [seenAs("teal cardboard")], [0]).props.reason, "the open plain brown cardboard box is teal cardboard instead");
  assert.equal(propsVerdict(table, [seenAs("brown cardboard")], [0]).props.ok, true);
  assert.equal(propsVerdict(table, [seenAs("")], [0]).props.ok, true, "no colour said: counted as it is");
  // in a video the box turns teal after the start
  const turns = seenAs("brown cardboard", 4);
  turns.moments[2].things[0].colour = turns.moments[3].things[0].colour = "teal plastic";
  assert.equal(propsVerdict(table, [turns], [0.1, 1.1, 2.1, 3.1]).props.reason, "from 2.1 s the open plain brown cardboard box is teal plastic instead");
});

test("props: colours are compared by family, and the model counting things isn't told them", () => {
  assert.equal(colourClash("plain brown cardboard box", "teal cardboard"), true, "a material isn't a colour");
  assert.equal(colourClash("white coffee mug", "cream ceramic"), false, "neighbouring shades");
  assert.equal(colourClash("deep teal credit card", "dark green plastic"), false);
  assert.equal(colourClash("deep teal credit card", "red plastic"), true);
  assert.equal(colourClash("cardboard box", "teal"), false, "no colour listed: nothing to compare");
  assert.equal(colourClash("black marker", ""), false);
  assert.equal(withoutColours("open small plain brown cardboard box"), "open small plain cardboard box");
  assert.equal(withoutColours("deep teal credit card sample"), "credit card sample");
  assert.equal(withoutColours("black and white striped mug"), "striped mug");
  assert.equal(withoutColours("laptop"), "laptop");
  assert.equal(withoutColours("white"), "white", "never empty");
});

test("props: a person's spot becomes a close-up of the picture's shape that keeps their desk in view", () => {
  // Rohan in the shot 3 clip: head at 0.4, desk front edge at 0.95 — the close-up reaches down to his desk
  const box = spotBox({ left: 0.62, top: 0.4, right: 0.92, bottom: 0.95 })!;
  assert.ok(box.top + box.size >= 0.95 - 1e-9 && box.top <= 0.4, `holds head to desk: ${JSON.stringify(box)}`);
  assert.ok(box.left + box.size <= 1 && box.top + box.size <= 1, "inside the picture");
  // small spots are at least MIN_FRAMING; not found, nonsense or nearly all of it: the whole picture
  assert.equal(spotBox({ left: 0.5, top: 0.5, right: 0.55, bottom: 0.55 })!.size, MIN_FRAMING);
  assert.equal(spotBox({ left: 0, top: 0, right: 1, bottom: 1 }), null);
  assert.equal(spotBox({ left: 0.6, top: 0.5, right: 0.4, bottom: 0.9 }), null);
  assert.equal(spotBox({ left: "x", top: 0, right: 1, bottom: 1 }), null);
});

test("sounds: the plan never describes a sound (Google's audio filter blocks videos for it); everything else stays", () => {
  // taken out
  assert.equal(withoutSounds("Nisha sets the cup down with a soft clink."), "Nisha sets the cup down.");
  assert.equal(withoutSounds("Meera writes a note. The gentle rustle of paper fills the room."), "Meera writes a note.");
  assert.equal(withoutSounds("She smiles as birds chirp outside the window."), "She smiles.");
  assert.equal(withoutSounds("He types. Birds chirp outside. He looks up."), "He types. He looks up.");
  assert.equal(withoutSounds("A bright office. Sound: soft office room tone with a faint hum."), "A bright office.");
  assert.equal(withoutSounds("She reads. We hear a faint hum of the air conditioner."), "She reads.");
  assert.equal(withoutSounds("They sit together, amid the low murmur of the office, and smile."), "They sit together, and smile.");
  assert.equal(withoutSounds("Soft music plays as she opens the box. She smiles."), "She opens the box. She smiles.");
  assert.equal(withoutSounds("Upbeat music plays. She waves."), "She waves.");
  // stays word for word
  for (const keep of [
    "Rohan taps the card on the payment terminal, then lowers it.",
    "A quiet, bright meeting room with plain off-white walls and a wall clock.",
    "She opens the music app on her phone and smiles.",
    "Maya hums softly while she waters the plant.",
    "Wide locked shot from the front, showing the whole room.",
    "Nisha sits in silence, holding the cup with both hands.",
  ])
    assert.equal(withoutSounds(keep), keep);
  // nothing but a sound: kept (a shot is never emptied)
  assert.equal(withoutSounds("Birds chirp outside."), "Birds chirp outside.");

  // in a plan and in the video prompt
  const plan = normalizePlan({
    characters: [
      { id: "room", name: "Office", kind: "place", look: "A bright office with white desks. Ambient sound: a steady hum of air conditioning." },
      { id: "nisha", name: "Nisha", kind: "person", look: "woman about 24" },
    ],
    shots: [{ action: "Nisha sets the cup down with a soft clink, then smiles.", camera: "Medium shot to the hum of the office.", cast: ["nisha"], place: "room", narration: "Speak up." }],
  });
  assert.equal(plan.shots[0].action, "Nisha sets the cup down, then smiles.");
  assert.equal(plan.characters[0].look, "A bright office with white desks.");
  assert.equal(plan.shots[0].camera, "Medium shot.");
  const old = { ...plan.shots[0], action: "Nisha sets the cup down with a soft clink, then smiles." };
  const clip = clipPrompt("realistic", old, plan.characters);
  assert.doesNotMatch(clip, /clink|hum of|air conditioning/i);
  assert.ok(clip.includes(SILENT_SHOT_SOUND));
});

test("edit mode: a picture is changed, not drawn again; the director says what to change, else the person's words are used", () => {
  const plan = normalizePlan({
    characters: [
      { name: "Ananya", kind: "person", look: "woman, 28, peach kurta" },
      { name: "Mr. Rao", kind: "person", look: "man, 60, cream shirt" },
      { name: "Apartment", kind: "place", look: "living room, grey sofa" },
    ],
    shots: [
      {
        action: "Ananya opens the door; Mr. Rao watches from the sofa.",
        cast: ["Ananya", "Mr. Rao"],
        place: "Apartment",
        props: [
          { who: "Ananya", things: "empty hands" },
          { who: "Mr. Rao", things: "empty hands" },
        ],
      },
    ],
  });
  const shot = plan.shots[0];
  const p = editPrompt(shot, plan.characters, ["ananya", "mr-rao"], "add Mr. Rao sitting on the right seat of the grey sofa");
  // the picture to change is reference image 1; the people's pictures follow it
  assert.match(p, /^Edit reference image 1\. The change: add Mr\. Rao sitting on the right seat of the grey sofa\./);
  assert.match(p, /Keep everything else exactly as it is in reference image 1/);
  assert.match(p, /Ananya \(reference image 2\): woman, 28, peach kurta; Mr\. Rao \(reference image 3\): man, 60, cream shirt/);
  assert.match(p, /what each person has, exactly these and the same number: Ananya: empty hands; Mr\. Rao: empty hands/);
  assert.match(p, /No text, captions/);
  assert.doesNotMatch(p, /opens the door/, "not the whole shot: only the change");
  assert.match(editPrompt(shot, plan.characters, [], "make the sky blue", { words: true }), /Keep any words already in reference image 1/);

  // the director's list: a change only on a picture, trimmed; "" means draw it again
  assert.deepEqual(redoList([{ kind: "frame", target: "shot-2", change: "  Remove the man in the hallway " }, { kind: "clip", target: "shot-2", change: "x" }, { kind: "frame", target: "shot-3", change: "" }, null], ["shot-1", "shot-2", "shot-3"]), [
    { kind: "frame", target: "shot-2", change: "Remove the man in the hallway" },
    { kind: "clip", target: "shot-2" },
    { kind: "frame", target: "shot-3" },
    { kind: undefined, target: undefined },
  ]);
  // "the same door as shot 1": the editor gets shot 1's picture second, and copies only what the change names
  assert.deepEqual(redoList([{ kind: "frame", target: "shot-3", change: "Make the front door look as in shot 1", match: "shot-1" }], ["shot-1", "shot-3"]), [
    { kind: "frame", target: "shot-3", change: "Make the front door look as in shot 1", match: "shot-1" },
  ]);
  assert.deepEqual(
    redoList([{ kind: "frame", target: "shot-3", change: "x y", match: "shot-3" }, { kind: "frame", target: "shot-4", change: "x y", match: "shot-9" }, { kind: "frame", target: "shot-5", change: "", match: "shot-1" }], ["shot-1", "shot-3", "shot-4", "shot-5"]),
    [{ kind: "frame", target: "shot-3", change: "x y" }, { kind: "frame", target: "shot-4", change: "x y" }, { kind: "frame", target: "shot-5" }],
    "only another shot of the plan, and only with a change",
  );
  const copy = editPrompt(shot, plan.characters, ["ananya", "mr-rao"], "Make the front door and the shoe rack look exactly as in shot 1", { match: "shot 1" });
  assert.match(copy, /Reference image 2 is the picture of shot 1, the same place at another moment: whatever the change names .* must look exactly as it does there/);
  assert.match(copy, /Take nothing else from reference image 2/);
  assert.match(copy, /Ananya \(reference image 3\): .*Mr\. Rao \(reference image 4\)/);

  // the Change box: the picture asked about is always changed, in the director's words when it gave them
  const mine = { target: "shot-2", change: "add mr rao on the sofa" };
  const forgot: { kind: "look" | "frame" | "clip"; target: string; change?: string }[] = [{ kind: "clip", target: "shot-2" }];
  changedPicture(forgot, mine);
  assert.deepEqual(forgot, [{ kind: "frame", target: "shot-2", change: "add mr rao on the sofa" }, { kind: "clip", target: "shot-2" }]);
  const blank: { kind: "look" | "frame" | "clip"; target: string; change?: string }[] = [{ kind: "frame", target: "shot-2" }];
  changedPicture(blank, mine);
  assert.equal(blank[0].change, "add mr rao on the sofa");
  const said: { kind: "look" | "frame" | "clip"; target: string; change?: string }[] = [{ kind: "frame", target: "shot-2", change: "Add Mr. Rao on the right seat of the sofa" }];
  changedPicture(said, mine);
  assert.equal(said[0].change, "Add Mr. Rao on the right seat of the sofa");
});

test("the Change box on a video: it is made again with the person's words on it; a picture the director also changes comes first", () => {
  type Redo = { kind: "look" | "frame" | "clip"; target: string; change?: string };
  const mine = { target: "shot-3", change: "karan waves before he leaves" };
  // the director forgot to list it: the video asked about is still made again
  const forgot: Redo[] = [];
  changedVideo(forgot, mine);
  assert.deepEqual(forgot, [{ kind: "clip", target: "shot-3", change: "karan waves before he leaves" }]);
  // the director listed it: the person's words go on it, and a picture it changes first stays as listed
  const listed: Redo[] = [{ kind: "frame", target: "shot-3", change: "Put 1 red umbrella in Karan's left hand" }, { kind: "clip", target: "shot-3" }];
  changedVideo(listed, mine);
  assert.deepEqual(listed, [
    { kind: "frame", target: "shot-3", change: "Put 1 red umbrella in Karan's left hand" },
    { kind: "clip", target: "shot-3", change: "karan waves before he leaves" },
  ]);
  // what the director says can't put words on a video (only a picture's change is an edit)
  assert.deepEqual(redoList([{ kind: "clip", target: "shot-3", change: "wave" }], ["shot-3"]), [{ kind: "clip", target: "shot-3" }]);
});

test("before a video: the steps at a natural pace and the lines must fit the shot; a step that can't start from the picture is named", () => {
  const plan = normalizePlan({
    characters: [
      { id: "flat", name: "Flat", kind: "place", look: "apartment" },
      { id: "ananya", name: "Ananya", kind: "person", look: "coral kurta" },
      { id: "karan", name: "Karan", kind: "person", look: "navy uniform" },
    ],
    shots: [
      {
        id: "shot-2",
        place: "flat",
        action: "Karan hands Ananya the box, turns and walks back out through the front door, then Ananya closes the door.",
        cast: ["ananya", "karan"],
        dialogue: [
          { speaker: "karan", line: "Your R360 reward, ma'am." },
          { speaker: "ananya", line: "That was fast. Thank you!" },
        ],
        seconds: 6,
      },
    ],
  });
  const shot = plan.shots[0];
  // 9 words and two lines: about 4.4 s on screen
  assert.equal(Math.round(speechSeconds(shot) * 10) / 10, 4.4);

  // the delivery that went wrong three times: 6.5 s of steps and 4.4 s of lines in a 6-second shot, Karan inside the flat
  const rushed = readyVerdict(
    {
      steps: [
        { step: "Karan hands the box to Ananya", seconds: 2, start_ok: false, problem: "Karan already stands inside the flat, not outside the door" },
        { step: "Karan walks back out through the front door", seconds: 2.5, start_ok: true, problem: "" },
        { step: "Ananya closes the front door", seconds: 2, start_ok: true, problem: "" },
      ],
      fix: "Put Karan outside on the landing beyond the open front door.",
    },
    shot,
  );
  assert.equal(rushed.status, "failed");
  assert.deepEqual(rushed.issues.map((i) => i.check), ["pace", "start"]);
  assert.match(rushed.issues[0].note, /its 3 steps and 2 spoken lines need about 9 s at a natural pace, but the shot is 6 s/);
  assert.equal(rushed.issues[1].note, "Karan already stands inside the flat, not outside the door");
  assert.match(rushed.fix!, /^Fewer steps: .* Put Karan outside on the landing/);
  assert.deepEqual(rushed.steps, ["Karan hands the box to Ananya (2 s)", "Karan walks back out through the front door (2.5 s)", "Ananya closes the front door (2 s)"]);

  // only the hand-over, while they talk: fits
  const handover = readyVerdict({ steps: [{ step: "Karan hands the box to Ananya", seconds: 2.5, start_ok: true, problem: "" }], fix: "" }, shot);
  assert.deepEqual(handover, { status: "passed", issues: [], fix: null, steps: ["Karan hands the box to Ananya (2.5 s)"] });
  // a little over is fine (a 4-second shot with 5 s of steps), and nonsense seconds are kept in range
  const silent = { ...shot, dialogue: [], seconds: 4 };
  assert.equal(readyVerdict({ steps: [{ step: "a", seconds: 3, start_ok: true, problem: "" }, { step: "b", seconds: 2, start_ok: true, problem: "" }], fix: "" }, silent).status, "passed");
  assert.equal(readyVerdict({ steps: [{ step: "a", seconds: 99, start_ok: true, problem: "" }], fix: "" }, silent).steps[0], "a (6 s)");

  // a verdict is kept until the shot changes
  assert.equal(shotKey(shot), shotKey(normalizePlan(plan).shots[0]));
  assert.notEqual(shotKey(shot), shotKey({ ...shot, action: "Karan hands Ananya the box." }));
  assert.notEqual(shotKey(shot), shotKey({ ...shot, seconds: 8 }));
  const ready = { status: "failed" as const, issues: [], fix: null, note: null, ignored: false, steps: [] };
  assert.equal(notReady({ ready }), true);
  assert.equal(notReady({ ready: { ...ready, ignored: true } }), false);
  assert.equal(notReady({ ready: null }), false);
});

test("after a video: what happens is followed step by step; a step done wrong, a door that shuts by itself and a walk-off fail it", () => {
  assert.ok(CLIP_CHECKS.includes("story") && !FRAME_CHECKS.includes("story"), "a picture has no story to follow");
  const wrong = storyVerdict({
    steps: [
      { step: "Karan hands Ananya the box", seen: "as written", what: "at 1 s he hands it over" },
      { step: "Karan walks back out through the front door", seen: "differently", what: "at 3.6 s Karan walks into the inner hallway." },
      { step: "Ananya closes the front door", seen: "not seen", what: "" },
    ],
    moving_by_itself: ["at 5.4 s the front door closes with nobody touching it"],
    unscripted: ["at 4 s Ananya walks away from the door"],
    fix: "Karan walks out through the open front door; Ananya stays and closes it",
  });
  assert.equal(wrong.story.ok, false);
  assert.equal(
    wrong.story.reason,
    "at 3.6 s Karan walks into the inner hallway; never happens: Ananya closes the front door; at 5.4 s the front door closes with nobody touching it; at 4 s Ananya walks away from the door",
  );
  assert.equal(wrong.fix, "Karan walks out through the open front door; Ananya stays and closes it.");
  assert.deepEqual(storyVerdict({ steps: [{ step: "x", seen: "as written", what: "" }], moving_by_itself: [], unscripted: [], fix: "ignored" }), { story: { ok: true, reason: "" }, fix: "" });

  // joined with the other looks: its longer note is kept, and its fix added
  const verdict = checkVerdict(withLook({ people: { ok: true, reason: "" }, fix: "" }, "story", wrong), CLIP_CHECKS);
  assert.equal(verdict.status, "failed");
  assert.equal(verdict.issues[0].check, "story");
  assert.equal(verdict.issues[0].note, wrong.story.reason);
  const long = storyVerdict({ steps: [], moving_by_itself: Array.from({ length: 6 }, (_, i) => `at ${i} s the cupboard door swings open with nobody touching it`), unscripted: [], fix: "" });
  assert.ok(checkVerdict(withLook({ fix: "" }, "story", long), CLIP_CHECKS).issues[0].note.length > 300, "several things gone wrong aren't cut at 200 characters");
  assert.equal(verdict.fix, "Karan walks out through the open front door; Ananya stays and closes it.");
});
