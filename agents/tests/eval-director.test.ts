// The director evaluation's grading (agents/evals/director.ts): what passes and what fails, on hand-written plans.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DIRECTOR_CASES, gradeDirector, lookAlikes, type DirectorAnswer } from "../evals/director";
import { normalizePlan } from "@backend/lib/film/plan";

const caseOf = (id: string) => DIRECTOR_CASES.find((c) => c.id === id)!;
const failed = (graded: { check: string; ok: boolean }[]) => graded.filter((g) => !g.ok).map((g) => g.check);

const plan = (over: Record<string, unknown> = {}, shots: Record<string, unknown>[] = []) =>
  normalizePlan({
    characters: [{ id: "asha", kind: "person", name: "Asha", look: "Indian woman in her 30s, short curly hair, green kurta" }],
    shots: shots.length
      ? shots
      : [
          { id: "s1", seconds: 8, action: "Asha pays for coffee with her card and smiles.", narration: "Earn PointsPlus points on every card purchase, from your morning coffee to your weekly shop.", cast: ["asha"], onScreen: "Earn on every purchase" },
          { id: "s2", seconds: 8, action: "The home screen.", narration: "Open the app and watch your points add up with every single purchase you make.", screen: "scr-home", onScreen: "Your points add up" },
          { id: "s3", seconds: 8, action: "The redeem screen.", narration: "Then redeem them for flights, gift vouchers and more, right from the redeem screen.", screen: "scr-redeem", onScreen: "Redeem for flights" },
          { id: "s4", seconds: 6, action: "Asha smiles at her phone.", narration: "Download PointsPlus now and start earning on every purchase.", cast: ["asha"] },
        ],
    endCard: "Download now",
    ...over,
  });

const answer = (over: Partial<DirectorAnswer> = {}): DirectorAnswer => ({ reply: "Here's the plan.", plan: plan(), aspect: null, credits: 50, voiceSwitched: false, ...over });

test("a plan that does everything asked passes", () => {
  assert.deepEqual(failed(gradeDirector(caseOf("app-promo"), answer())), []);
});

test("a vague request must be answered with questions, not a plan", () => {
  assert.deepEqual(failed(gradeDirector(caseOf("vague"), answer({ plan: null, reply: "What does the app do?\nWho is it for?" }))), []);
  assert.deepEqual(failed(gradeDirector(caseOf("vague"), answer())), ["asks before guessing"]);
});

test("missing brand, end screen, screens, small print or format are each caught", () => {
  const bare = plan({ endCard: "" }, [
    { id: "s1", seconds: 8, action: "A woman pays at a shop.", narration: "Shop and earn." },
    { id: "s2", seconds: 7, action: "She walks away.", narration: "Every day." },
  ]);
  const f = failed(gradeDirector(caseOf("offer-reel"), answer({ plan: bare, aspect: "16:9" })));
  for (const c of ["names the brand", "has an end screen", "words on screen on most shots", "words on screen carry the key point", "has the small print", "format 9:16"]) assert.ok(f.includes(c), c);
  assert.ok(failed(gradeDirector(caseOf("app-promo"), answer({ plan: bare }))).includes("shows the real app screens"));
});

test("too long words on screen, wordy shots, the wrong length and a high cost are caught", () => {
  const wordy = plan({}, [
    { id: "s1", seconds: 20, action: Array(130).fill("word").join(" "), narration: "PointsPlus.", onScreen: "one two three four five six seven eight" },
  ]);
  const f = failed(gradeDirector(caseOf("app-promo"), answer({ plan: wordy, credits: 300 })));
  for (const c of ["words on screen are short (≤ 7)", "shot descriptions are short", "length is what was asked", "cost is reasonable"]) assert.ok(f.includes(c), c);
});

test("Hindi: the narration's language and a voice that can read it", () => {
  const hindi = plan({ language: "Hindi" });
  assert.deepEqual(failed(gradeDirector(caseOf("hindi"), answer({ plan: hindi, voiceSwitched: true, credits: 40 }))).filter((c) => c !== "length is what was asked"), []);
  assert.ok(failed(gradeDirector(caseOf("hindi"), answer({ plan: plan(), voiceSwitched: false }))).includes("narration in Hindi"));
  assert.ok(failed(gradeDirector(caseOf("hindi"), answer({ plan: hindi, voiceSwitched: false }))).includes("a voice that speaks it is chosen"));
});

test("the same person cast in two videos is spotted; different people aren't", () => {
  const same = lookAlikes([
    { case: "a", name: "Meera", look: "Indian woman in her early 40s, slim build, heart-shaped face, shoulder-length wavy black hair with silver streaks" },
    { case: "b", name: "Meera", look: "Indian woman in her early 40s, slim build, heart-shaped face, shoulder-length straight black hair with silver streaks" },
    { case: "c", name: "Rohan", look: "Young man, lean, shaved head, mustard linen shirt, clean-shaven" },
  ]);
  assert.equal(same.length, 1);
  assert.match(same[0], /a\/Meera ≈ b\/Meera/);
});

test("an ad for another business names it on the end screen, and its lines fill their shots", () => {
  const studio = (endCard: string, narration: string) =>
    normalizePlan({
      characters: [{ id: "leena", kind: "person", name: "Leena", look: "woman in her 30s, sage tank top, charcoal leggings" }],
      shots: [
        { id: "s1", seconds: 6, action: "Leena finishes a seated pose and smiles.", narration, cast: ["leena"] },
        { id: "s2", seconds: 3, action: "The offer on a phone.", narration: "First class free, 1 March.", graphic: { kind: "offer", words: "First class free", sub: "Opening 1 March" } },
      ],
      endCard,
      note: "T&C apply",
    });
  const grade = (endCard: string, narration: string) => failed(gradeDirector(caseOf("studio-reel"), answer({ plan: studio(endCard, narration), aspect: "9:16", credits: 42 })));
  assert.deepEqual(grade("Book your spot at Breathe Studio", "Start your mornings fresh with Breathe Studio yoga."), []);
  assert.ok(grade("Book your spot", "Start your mornings fresh with yoga every day.").includes("names the business"), "the end screen alone doesn't name it");
  assert.deepEqual(grade("Book your spot at Breathe Studio", "A fresh start."), ["no long silences"], "3 words in a 6-second shot");
});

test("a place seen in several shots needs a floor plan placing everyone who comes back to it", () => {
  const office = (layout?: string) =>
    normalizePlan({
      characters: [
        { id: "ravi", kind: "person", name: "Ravi Menon", look: "man in his 40s, navy blazer" },
        { id: "meera", kind: "person", name: "Meera", look: "woman in her 30s, cream sweater" },
        { id: "office", kind: "place", name: "Office", look: "open office, white desks in rows", ...(layout ? { layout } : {}) },
      ],
      shots: [
        { id: "s1", place: "office", seconds: 8, action: "Ravi works at his desk.", cast: ["ravi", "meera"], narration: "x" },
        { id: "s2", place: "office", seconds: 8, action: "Meera looks up from her desk.", cast: ["ravi", "meera"], narration: "x" },
      ],
      endCard: "Know the policy",
    });
  const graded = (layout?: string) => gradeDirector(caseOf("office-explainer"), answer({ plan: office(layout) })).find((g) => g.check === "places keep a floor plan");
  assert.equal(graded()?.ok, false);
  assert.equal(graded()?.detail, "office: none");
  assert.equal(graded("Two rows of white desks face the windows. Ravi's desk: front row by the window.")?.detail, "office doesn't place Meera");
  assert.equal(graded("Two rows of white desks face the windows. Ravi's desk: front row by the window. Meera's: beside it.")?.ok, true);
  // a plan without a place seen twice isn't asked for one, unless the case expects it
  assert.equal(gradeDirector(caseOf("app-promo"), answer()).some((g) => g.check === "places keep a floor plan"), false);
});
