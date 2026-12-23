// Graphic shots (lib/film/graphic-scene.ts, lib/film/plan.ts): an offer, a price or a number drawn by one of the
// library's animations instead of filmed by AI. Everything worked out before Chrome records anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frameChains, narrationSeconds, normalizeGraphic, normalizePlan, planSeconds, previousInPlace, spokenWords } from "@backend/lib/film/plan";
import { accentOf, fitText, graphicScene, parseAmount, phoneLayout } from "@backend/lib/film/graphic-scene";
import { DEFAULT_FILM_SETTINGS, estimateCredits, isFilmedShot, isGraphicShot } from "@backend/lib/film/types";
import { DISSOLVE, filterGraph, MAX_STRETCH, timeline, type TimelineShot } from "@backend/lib/film/timeline";
import { DIRECTOR_CASES, gradeDirector } from "../evals/director";

const brand = { color: "#5B2EFF", name: "PointsPlus", logo: true };

test("a graphic shot is cleaned up: nobody in it, its words are the graphic's", () => {
  const plan = normalizePlan({
    characters: [
      { id: "cafe", kind: "place", name: "Café", look: "a sunny café" },
      { id: "asha", kind: "person", name: "Asha", look: "woman in her 30s" },
    ],
    shots: [
      { id: "s1", seconds: 6, action: "Asha pays with her card.", cast: ["asha"], place: "cafe", graphic: { kind: "", words: "", sub: "", from: "", to: "" } },
      {
        id: "s2",
        seconds: 4,
        action: "The points count up.",
        cast: ["asha"],
        place: "cafe",
        camera: "slow push-in",
        continuity: "same table",
        dialogue: [{ speaker: "asha", line: "Wow" }],
        onScreen: "1,000 → 2,000 points",
        narration: "Double points this weekend.",
        graphic: { kind: "counter", words: "points", sub: "Your balance", from: "1,000", to: "2,000" },
      },
      { id: "s3", seconds: 4, action: "The home screen.", screen: "scr-home", graphic: { kind: "headline", words: "2X POINTS", sub: "", from: "", to: "" } },
    ],
  });
  const [filmed, graphic, screen] = plan.shots;
  assert.equal(filmed.graphic, undefined, "kind \"\" is a filmed shot");
  assert.deepEqual(graphic.graphic, { kind: "counter", words: "points", sub: "Your balance", from: "1,000", to: "2,000" });
  assert.deepEqual([graphic.cast, graphic.camera, graphic.continuity, graphic.dialogue, graphic.onScreen], [[], "", "", [], undefined]);
  assert.equal(graphic.place, "cafe", "a graphic keeps its place: the phone is shown close up in front of it");
  assert.equal(graphic.narration, "Double points this weekend.", "narration works as usual");
  assert.equal(screen.graphic, undefined, "an app screen stays an app screen");
  assert.ok(isGraphicShot(graphic) && !isFilmedShot(graphic) && isFilmedShot(filmed));
  // pictures (AI images) have no graphic shots
  assert.equal(normalizePlan({ shots: [{ action: "A banner.", graphic: { kind: "headline", words: "SALE" } }] }, "image").shots[0].graphic, undefined);
});

test("a graphic without what it needs becomes a headline, or nothing", () => {
  assert.equal(normalizeGraphic({ kind: "sparkle", words: "Hi" }), undefined, "unknown kind");
  assert.equal(normalizeGraphic({ kind: "headline", words: "" }), undefined, "no words");
  assert.deepEqual(normalizeGraphic({ kind: "headline", words: "" }, "Earn on every spend"), { kind: "headline", words: "Earn on every spend" }, "the shot's on-screen words");
  assert.deepEqual(normalizeGraphic({ kind: "counter", words: "Double points", to: "lots" }), { kind: "headline", words: "Double points" }, "a counter with no number");
  assert.deepEqual(normalizeGraphic({ kind: "price", words: "Gift voucher", to: "₹499" }), { kind: "headline", words: "₹499", sub: "Gift voucher" }, "a price with no old price");
  assert.deepEqual(normalizeGraphic({ kind: "counter", words: "points", from: "", to: "2,000" }), { kind: "counter", words: "points", to: "2,000" }, "a counter may start at 0");
  const long = normalizeGraphic({ kind: "offer", words: "x".repeat(200), sub: "y".repeat(200) })!;
  assert.ok(long.words.length <= 48 && long.sub!.length <= 70);
});

test("graphic shots cost nothing to make; their narration costs as usual", () => {
  const s = DEFAULT_FILM_SETTINGS;
  const shot = { seconds: 4, narration: "Double points.", graphic: { kind: "headline" as const, words: "2X POINTS" } };
  assert.equal(estimateCredits("frame", s, shot), 0);
  assert.equal(estimateCredits("clip", s, shot), 0);
  assert.equal(estimateCredits("voice", { ...s, voiceEngine: "elevenlabs" }, shot), estimateCredits("voice", { ...s, voiceEngine: "elevenlabs" }, { seconds: 4, narration: "Double points." }));
  assert.ok(estimateCredits("clip", s, { seconds: 4, narration: "" }) > 0, "a filmed shot still costs");
});

test("a graphic between two shots in the same place doesn't break the scene", () => {
  const plan = normalizePlan({
    characters: [{ id: "cafe", kind: "place", name: "Café", look: "a café" }],
    shots: [
      { id: "a", action: "She sits down.", place: "cafe" },
      { id: "g", action: "2X points.", graphic: { kind: "headline", words: "2X POINTS" } },
      { id: "b", action: "She smiles.", place: "cafe" },
    ],
  });
  assert.equal(previousInPlace(plan, "b")?.id, "a", "b continues from a");
  const chains = frameChains(plan, ["a", "g", "b"]);
  assert.deepEqual(chains.map((c) => c.join(",")).sort(), ["a,b", "g"], "the graphic is made on its own");
  assert.deepEqual(frameChains(plan, ["g", "b"]).map((c) => c.join(",")).sort(), ["b", "g"]);
});

test("amounts: prefix, number and suffix", () => {
  assert.deepEqual(parseAmount("₹1,500"), { prefix: "₹", value: 1500, decimals: 0, suffix: "" });
  assert.deepEqual(parseAmount("2X"), { prefix: "", value: 2, decimals: 0, suffix: "X" });
  assert.deepEqual(parseAmount("Rs. 2.5L"), { prefix: "Rs. ", value: 2.5, decimals: 1, suffix: "L" });
  assert.equal(parseAmount("lots"), null);
});

test("every kind sets all of its piece's words, so no demo text shows", () => {
  // the headline and the offer are the app's own cards, their words sized to fit the phone's screen
  const head = graphicScene({ kind: "headline", words: "2X POINTS", sub: "on every gift voucher" }, brand, "16:9", 4);
  assert.equal(head.component, "app-headline");
  assert.deepEqual([head.props.words, head.props.sub, head.props.accent], ["2X POINTS", "on every gift voucher", "#5B2EFF"]);
  assert.ok(head.confetti && head.caption === null);
  const offer = graphicScene({ kind: "offer", words: "Flat 20% off on all gift vouchers today", sub: "Till 31 December" }, brand, "16:9", 4);
  assert.equal(offer.component, "app-offer");
  assert.deepEqual([offer.props.words, offer.props.sub], ["Flat 20% off on all gift vouchers today", "Till 31 December"]);
  assert.ok((offer.props.wordsPx as number) < (graphicScene({ kind: "offer", words: "20% off" }, brand, "16:9", 4).props.wordsPx as number), "a longer offer wraps, a little smaller");

  // a plain number: the app's own counter (all its digits change together, so no wrong number on a carry), its smaller
  // line above and its label under it
  const count = graphicScene({ kind: "counter", words: "points", sub: "Your balance", from: "1,000", to: "2,000" }, brand, "16:9", 4);
  assert.equal(count.component, "app-count");
  assert.deepEqual([count.props.from, count.props.to, count.props.label, count.props.sub], [1000, 2000, "points", "Your balance"]);
  assert.ok(count.caption === null && count.confetti, "it draws its own lines, and confetti when it lands");
  assert.ok((count.props.numPx as number) > (count.props.labelPx as number));
  assert.equal(graphicScene({ kind: "counter", words: "earned", to: "2,000 points" }, brand, "16:9", 4).props.label, "points earned", "a word after the number joins the label");
  // a currency, a symbol or decimals: the counter that shows them, lit up after a second
  const money = graphicScene({ kind: "counter", words: "cashback", from: "₹0", to: "₹1,500" }, brand, "16:9", 4);
  assert.equal(money.component, "flash-count");
  assert.deepEqual([money.props.prefix, money.props.value, money.props.label, money.props.eyebrow, money.props.flashAt], ["₹", 1500, "cashback", "", 30]);
  assert.equal(graphicScene({ kind: "counter", words: "back", to: "2.5%" }, brand, "16:9", 4).component, "flash-count");

  // the brand is in the app's bar above it: the price piece's own brand line stays empty
  const price = graphicScene({ kind: "price", words: "Gift voucher", sub: "Till 31 December", from: "₹999", to: "₹499" }, brand, "16:9", 4);
  assert.equal(price.component, "price-slate");
  assert.deepEqual([price.props.was, price.props.price, price.props.lead, price.props.availability, price.props.product, price.props.name, price.props.note], ["₹999", "₹499", "Gift voucher", "Till 31 December", "", "", ""]);
  // every library piece draws on the page's shared ground, not its own
  for (const g of [money, price]) assert.equal(g.props.background, "transparent");
});

test("fitting words: short ones big, long ones wrapped and smaller, never above the most", () => {
  assert.equal(fitText("2X", 240, 10, 58), 58, "capped");
  assert.ok(fitText("2X POINTS", 240, 10, 58) > fitText("Earn double points on every spend this weekend", 240, 10, 58));
  assert.ok(fitText("Supercalifragilistic", 240, 10, 58) <= Math.round((240 * 0.9) / (20 * 0.58)), "a long word fits on its own line");
});

test("the graphic plays on a phone's screen", () => {
  const inside = (b: { x: number; y: number; w: number; h: number }, o: { x: number; y: number; w: number; h: number }) => b.x >= o.x && b.y >= o.y && b.x + b.w <= o.x + o.w && b.y + b.h <= o.y + o.h;
  // a tall film: the whole phone, in the middle
  const tall = phoneLayout("9:16");
  assert.deepEqual([tall.width, tall.height], [720, 1280]);
  assert.ok(inside(tall.phone, { x: 0, y: 0, w: 720, h: 1280 }));
  assert.ok(inside(tall.box, tall.screen) && tall.box.y >= tall.screen.y + tall.bars.status + tall.bars.app, "the piece is under the app's bar");
  // a wide film: a bigger phone rising from the bottom edge, the piece in the part that shows
  const wide = phoneLayout("16:9");
  assert.deepEqual([wide.width, wide.height], [1280, 720]);
  assert.ok(wide.phone.y + wide.phone.h > 720, "its lower part is out of the picture");
  assert.ok(wide.phone.w > tall.phone.w * 0.75, "big enough to read");
  assert.ok(inside(wide.box, { x: 0, y: 0, w: 1280, h: 720 }) && inside(wide.box, wide.screen));
  assert.equal(wide.compositionHeight, Math.round((1080 * wide.box.h) / wide.box.w), "the piece is drawn in the shape of its space");
  const g = graphicScene({ kind: "counter", words: "points", to: "2,000" }, brand, "16:9", 4);
  assert.deepEqual([g.box, g.frames], [wide.box, 120]);
});

test("speed and colour", () => {
  // a short shot plays faster so the graphic has fully appeared well before it ends; a long one at normal speed
  assert.ok((graphicScene({ kind: "price", words: "Voucher", from: "₹9", to: "₹4" }, brand, "16:9", 4).props.speed as number) > 1.2);
  assert.equal(graphicScene({ kind: "price", words: "Voucher", from: "₹9", to: "₹4" }, brand, "16:9", 10).props.speed, 1);
  assert.equal(accentOf("#111111"), "#6D4AFF", "too dark to see on a dark ground");
  assert.equal(accentOf("#ff8800"), "#FF8800");
  assert.equal(accentOf(null), "#6D4AFF");
});

test("the director evaluation: a graphic counts as words on screen, and its numbers must be given", () => {
  const c = DIRECTOR_CASES.find((x) => x.id === "price-drop")!;
  const answer = (graphic: Record<string, string>) => ({
    reply: "Here's the plan.",
    plan: normalizePlan({
      shots: [
        { id: "s1", seconds: 4, action: "The price drops.", narration: "Vouchers now ₹499 with PointsPlus.", graphic },
        { id: "s2", seconds: 4, action: "Points count up.", narration: "Watch your points grow fast.", graphic: { kind: "counter", words: "points", from: "1,000", to: "2,000", sub: "" } },
        { id: "s3", seconds: 4, action: "Home screen.", narration: "See it in the app.", screen: "scr-home", onScreen: "Your points" },
      ],
      endCard: "Download now",
      note: "T&C apply",
    }),
    aspect: null,
    credits: 0,
    voiceSwitched: false,
  });
  const fails = (g: Record<string, string>) => gradeDirector(c, answer(g)).filter((x) => !x.ok).map((x) => x.check);
  assert.deepEqual(fails({ kind: "price", words: "Gift voucher", sub: "Till 31 December", from: "₹999", to: "₹499" }), []);
  assert.deepEqual(fails({ kind: "price", words: "Gift voucher", sub: "", from: "₹1,299", to: "₹499" }), ["graphics only use numbers they were given"], "₹1,299 was never mentioned");
});

test("cuts into and out of a graphic dissolve, and every shot still starts on time", () => {
  const shots: TimelineShot[] = [
    { clip: 6, voice: 0, narration: "", clipVolume: 0 },
    { clip: 4, voice: 0, narration: "", clipVolume: 0, graphic: true },
    { clip: 6, voice: 0, narration: "", clipVolume: 0 },
    { clip: 6, voice: 0, narration: "", clipVolume: 0 },
  ];
  const { entries, total } = timeline(shots);
  const { filter } = filterGraph({ shots, entries, total: total + 3, aspect: "16:9", captions: null, endCard: { seconds: 3, color: "#5B2EFF", logo: null } });
  // filmed → graphic and graphic → filmed dissolve at 6 s and 10 s; filmed → filmed and filmed → end screen stay cuts
  assert.match(filter, /\[t0\]\[t1\]xfade=transition=fade:duration=0\.400:offset=6\.000/);
  assert.match(filter, /\[j1\]\[t2\]xfade=transition=fade:duration=0\.400:offset=10\.000/);
  assert.match(filter, /\[j2\]\[t3\]concat=n=2/);
  assert.match(filter, /\[j3\]\[t4\]concat=n=2:v=1:a=0,settb=1\/30\[vc\]/);
  // the shot before a dissolve is held a little longer while the next fades in over it
  assert.match(filter, new RegExp(`\\[v0\\]tpad=stop_mode=clone:stop_duration=${DISSOLVE.toFixed(3)}`));
  assert.doesNotMatch(filter, /\[v2\]tpad/);
  // a graphic last: it dissolves into the end screen
  const two: TimelineShot[] = [shots[0], shots[1]];
  const t2 = timeline(two);
  assert.match(filterGraph({ shots: two, entries: t2.entries, total: t2.total + 3, aspect: "16:9", captions: null, endCard: { seconds: 3, color: "#000000", logo: null } }).filter, /\[j1\]\[t2\]xfade=.*offset=10\.000/);
  // no graphic: one plain join, as before
  const plain = timeline([shots[0], shots[2]]);
  assert.match(filterGraph({ shots: [shots[0], shots[2]], entries: plain.entries, total: plain.total, aspect: "16:9", captions: null }).filter, /\[v0\]\[v1\]concat=n=2:v=1:a=0\[vc\]/);
});

test("the director evaluation: an ad needs a voice-over on every shot, and an offer its small print", () => {
  const c = DIRECTOR_CASES.find((x) => x.id === "price-drop")!;
  const answer = (narration: string, note: string) => ({
    reply: "Here's the plan.",
    plan: normalizePlan({
      shots: [
        { id: "s1", seconds: 6, action: "The price drops.", narration: "Vouchers now ₹499 with PointsPlus.", graphic: { kind: "price", words: "Gift voucher", from: "₹999", to: "₹499" } },
        { id: "s2", seconds: 6, action: "Points count up.", narration, graphic: { kind: "counter", words: "points", from: "1,000", to: "2,000" } },
      ],
      endCard: "Download now",
      note,
    }),
    aspect: null,
    credits: 0,
    voiceSwitched: false,
  });
  const fails = (narration: string, note: string) => gradeDirector(c, answer(narration, note)).filter((x) => !x.ok).map((x) => x.check);
  assert.deepEqual(fails("Watch your points grow with every single purchase.", "T&C apply"), []);
  assert.deepEqual(fails("", "T&C apply"), ["a voice-over on every shot"]);
  assert.deepEqual(fails("Watch your points grow with every single purchase.", ""), ["has the small print"]);
});

test("every shot lasts as long as its voice-over, never above the longest shot", () => {
  const line = "Pay with your credit card, then open your rewards app to see the magic begin."; // 15 words
  assert.equal(narrationSeconds(line), 8, "15 words at about 2.2 a second, plus a moment");
  assert.equal(narrationSeconds(""), 0);
  const plan = normalizePlan({
    shots: [
      { id: "a", seconds: 4, action: "She taps her card.", narration: line },
      { id: "b", seconds: 8, action: "She smiles.", narration: "Earn more." },
      { id: "g", seconds: 4, action: "2X points.", narration: line, graphic: { kind: "headline", words: "2X POINTS" } },
      { id: "s", seconds: 4, action: "The home screen.", narration: line, screen: "scr-home" },
      { id: "long", seconds: 4, action: "A long one.", narration: Array(60).fill("word").join(" ") },
    ],
  });
  assert.deepEqual(plan.shots.map((s) => s.seconds), [8, 8, 8, 8, 10], "raised to fit (filmed, graphic or app screen), never above the longest shot");
});

test("numbers count as the words they are read as", () => {
  assert.equal(spokenWords("Pay by card, then watch rewards multiply."), 7);
  assert.equal(spokenWords("Redeem a gift voucher for ₹499 with points."), 11, "₹499: four hundred ninety-nine rupees");
  assert.equal(spokenWords("2,000"), 2);
  assert.equal(spokenWords("₹12,999"), 6);
  assert.equal(spokenWords("5X points"), 3);
  assert.equal(spokenWords("50% off"), 3);
  assert.equal(spokenWords("2.5"), 3, "two point five");
  assert.equal(spokenWords("20–31 October"), 3);
  assert.equal(spokenWords("1,000,000"), 2, "one million");
  assert.equal(spokenWords("  "), 0);
});

test("the plan's length is the finished film's: voice-overs and the end screen included", () => {
  // the café ad that came out 20.8 s: four 4-second shots, the last line long, and the end screen
  const plan = normalizePlan({
    shots: [
      { id: "s1", seconds: 4, action: "She taps her card.", narration: "Pay by card, then watch rewards multiply." },
      { id: "s2", seconds: 4, action: "2X points.", narration: "This weekend, earn double on eligible purchases.", graphic: { kind: "headline", words: "2X POINTS" } },
      { id: "s3", seconds: 4, action: "Points.", narration: "Watch 1,000 points become 2,000.", graphic: { kind: "counter", words: "points", from: "1,000", to: "2,000" } },
      { id: "s4", seconds: 4, action: "Price.", narration: "Redeem a gift voucher for ₹499 with points.", graphic: { kind: "price", words: "Gift voucher", from: "₹999", to: "₹499" } },
    ],
    endCard: "Download now",
  });
  assert.equal(planSeconds(plan), 21, "the last shot is raised to 6 s for its price, plus 3 s of end screen");
  assert.equal(planSeconds({ ...plan, endCard: undefined }), 18);
  assert.equal(planSeconds(null), 0);
});

test("a filmed clip shorter than its voice-over plays a little slower instead of freezing", () => {
  const shots: TimelineShot[] = [
    { clip: 4, voice: 5, narration: "x", clipVolume: 0 },
    { clip: 4, voice: 8, narration: "x", clipVolume: 0 },
    { clip: 4, voice: 5, narration: "x", clipVolume: 1 },
    { clip: 4, voice: 5, narration: "x", clipVolume: 0, graphic: true },
    { clip: 8, voice: 3, narration: "x", clipVolume: 0 },
  ];
  const { entries, total } = timeline(shots);
  // 5.7 s of voice-over: 4 s played 1.425 times slower, nothing held
  assert.deepEqual([entries[0].stretch, Math.round(entries[0].hold * 1000)], [1.425, 0]);
  // 8.7 s: slowed as much as allowed, the rest held
  assert.equal(entries[1].stretch, MAX_STRETCH);
  assert.ok(Math.abs(entries[1].hold - (8.7 - 4 * MAX_STRETCH)) < 0.001);
  assert.equal(entries[2].stretch, 1, "its own sound is used: never slowed");
  assert.equal(entries[3].stretch, 1, "a graphic ends on a still picture anyway");
  assert.equal(entries[4].stretch, 1, "long enough already");
  const { filter } = filterGraph({ shots, entries, total, aspect: "16:9", captions: null });
  assert.match(filter, /\[0:v\][^;]*trim=duration=4\.000,setpts=1\.425\*\(PTS-STARTPTS\),fps=30/);
  assert.doesNotMatch(filter.split(";").find((p) => p.startsWith("[0:v]"))!, /tpad/);
  assert.match(filter.split(";").find((p) => p.startsWith("[1:v]"))!, /setpts=1\.5\*\(PTS-STARTPTS\).*tpad=stop_mode=clone:stop_duration=2\.700/);
});

test("the price line is drawn as big as fits the phone", () => {
  const scale = (words: string) => graphicScene({ kind: "price", words, from: "₹999", to: "₹499" }, brand, "16:9", 4).props.scale as number;
  assert.ok(scale("Gift voucher") > 1, "a short line is drawn bigger");
  assert.ok(scale("Amazon shopping gift voucher") < scale("Gift voucher"), "a longer one smaller");
  assert.ok(scale("x".repeat(80)) >= 0.6, "never tiny");
});
