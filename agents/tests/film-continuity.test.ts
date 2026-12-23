// AI videos · the continuity tool (backend/lib/film/continuity.ts): the parts that need no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clipEnds, continuitySheet, shotBefore, verdictOf } from "@backend/lib/film/continuity";
import { normalizePlan } from "@backend/lib/film/plan";

const plan = normalizePlan({
  characters: [
    { id: "maya", name: "Maya", kind: "person", look: "woman in her 30s, short black hair, red jacket" },
    { id: "ravi", name: "Ravi", kind: "person", look: "man in his 40s, grey beard, blue shirt" },
    { id: "card", name: "PointsPlus card", kind: "product", look: "purple credit card with a gold chip" },
    { id: "cafe", name: "Cafe", kind: "place", look: "small sunny cafe with a wooden counter" },
    { id: "street", name: "Street", kind: "place", look: "busy city street at noon" },
  ],
  shots: [
    { id: "s1", action: "Maya and Ravi talk at the counter.", cast: ["maya", "ravi"], place: "cafe", seconds: 4 },
    { id: "s2", action: "Maya pays with her card.", cast: ["maya", "card"], place: "cafe", seconds: 4 },
    { id: "s3", action: "Offer card.", graphic: { kind: "headline", words: "2X POINTS" }, seconds: 3 },
    { id: "s4", action: "Maya smiles at her phone outside.", cast: ["maya", "card"], place: "street", seconds: 4 },
  ],
});

test("the first shot has no shot before: only who acts in it", () => {
  const s = continuitySheet(plan, plan.shots[0]);
  assert.match(s, /Exactly 2 people act in this shot: Maya, Ravi; nobody else takes part\./);
  assert.doesNotMatch(s, /shot before/);
});

test("a shot keeps the people, products and place it shares with the shot before, and says who left", () => {
  const s = continuitySheet(plan, plan.shots[1]);
  assert.match(s, /Exactly one person acts in this shot: Maya/);
  assert.match(s, /Maya looks exactly as in the shot before: the same face, hair, body, clothes and colours\./);
  assert.match(s, /Not in this shot: Ravi\./);
  assert.match(s, /The same place as the shot before/);
  // the card first appears here: nothing to carry over for it
  assert.doesNotMatch(s, /PointsPlus card is the same object/);
});

test("graphics and app screens are skipped: the shot after a graphic carries over from the filmed shot before it", () => {
  assert.equal(shotBefore(plan, "s4")?.id, "s2");
  const s = continuitySheet(plan, plan.shots[3]);
  assert.match(s, /Maya looks exactly as in the shot before/);
  assert.match(s, /The PointsPlus card is the same object as in the shot before: the same shape, size, colours and material\./);
  // a different place: no "same place" line
  assert.doesNotMatch(s, /same place/);
});

test("the clip moments looked at are just after its start and just before its end", () => {
  assert.deepEqual(clipEnds(8), [0.1, 7.85]);
  assert.deepEqual(clipEnds(null), [0.1, 3.85]);
  assert.deepEqual(clipEnds(0.2), [0.1, 0.2]);
});

test("the verdict keeps one issue per shot, only for shots that were shown", () => {
  const shown = new Set(["s1", "s2"]);
  const v = verdictOf(
    {
      issues: [
        { shot: "s2", note: "Maya's jacket is blue, it's red in her picture", fix: "Maya wears her red jacket." },
        { shot: "Shot s2", note: "second note on the same shot", fix: "x" },
        { shot: "s9", note: "a shot that wasn't shown", fix: "x" },
        { shot: "s1", note: "  ", fix: "empty note is dropped" },
      ],
    },
    shown,
  );
  assert.equal(v.status, "failed");
  assert.deepEqual(v.issues, [{ shot: "s2", note: "Maya's jacket is blue, it's red in her picture", fix: "Maya wears her red jacket." }]);
  assert.deepEqual(verdictOf({ issues: [] }, shown), { status: "passed", issues: [], note: null });
});

test("a missing fix falls back to the note (the remake is still told what to show)", () => {
  const v = verdictOf({ issues: [{ shot: "s1", note: "Ravi has no beard here", fix: "" }] }, new Set(["s1"]));
  assert.equal(v.issues[0].fix, "Ravi has no beard here");
});
