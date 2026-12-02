// 2.9 factual grounding: made-up figures are marked, the request's facts reach the outline, style feedback keeps the copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureCoverage, figuresIn, isStyleOnly, keepCopyForStyleFeedback, markUngrounded, missingFromOutline, namesIn, userText } from "@agents/grounding";
import type { SlideSpec } from "@backend/runtime/types";
import { project } from "./fixtures/project";

test("figures are read with their units and money signs", () => {
  const v = (t: string) => figuresIn(t).map((f) => f.value);
  assert.deepEqual(v("revenue $4.2M (+38%), 1,200 new customers, churn 2.1%"), [4.2e6, 38, 1200, 2.1]);
  assert.deepEqual(v("$8.4 million"), [8.4e6]);
  assert.deepEqual(v("10k users"), [10000]);
  assert.equal(figuresIn("Q3 results").length, 0);
  assert.equal(figuresIn("since 2010").filter((f) => f.statistic).length, 0); // years and counts are not statistics
});

test("the report's invented statistics are marked as examples", () => {
  const sources = "Launch video for Lumo, a smart desk lamp that adapts to daylight";
  const { slide, marked } = markUngrounded({ title: "Meet Lumo", stats: [{ value: "40%", label: "Adaptive Light" }, { value: "12", label: "Smart Battery Life" }] }, sources);
  assert.deepEqual(marked, ["40%", "12"]);
  assert.equal(slide.stats![0].value, "40%");
  assert.equal(slide.stats![0].label, "Adaptive Light (example)");
  assert.equal(slide.stats![1].label, "Smart Battery Life (example)");
});

test("figures the user gave stay as they are, in any notation", () => {
  const sources = "Q3 review: revenue $8.4M, up 38%, 1,200 new customers";
  const { slide, marked } = markUngrounded(
    { title: "A strong quarter", subtitle: "Revenue reached $8,400,000", bullets: ["Up 38% on Q2", "1200 new customers"], stats: [{ value: "$8.4 million", label: "Revenue" }] },
    sources,
  );
  assert.deepEqual(marked, []);
  assert.equal(slide.subtitle, "Revenue reached $8,400,000");
});

test("made-up statistics in text are marked inline; plain counts and years are left alone", () => {
  const { slide } = markUngrounded({ title: "5 reasons to switch", bullets: ["Saves 30% on energy", "Founded in 2015"] }, "A video about switching to LED bulbs");
  assert.equal(slide.title, "5 reasons to switch");
  assert.deepEqual(slide.bullets, ["Saves 30% (example) on energy", "Founded in 2015"]);
  // marking is idempotent
  assert.deepEqual(markUngrounded(slide, "A video about switching to LED bulbs").slide.bullets, slide.bullets);
});

test("user text includes the prompt, chat messages and uploaded deck text", () => {
  const p = project({
    prompt: "Pitch deck for Nimbus",
    messages: [{ role: "user", content: "we have 3,000 paying users" }, { role: "assistant", content: "Our churn is 1.5%" }] as never,
    slides: [{ index: 0, status: "pending", brief: { title: "Traction", stats: [{ value: "$2M", label: "ARR" }], locked: true }, spec: null }] as never,
  });
  const t = userText(p);
  assert.match(t, /3,000 paying users/);
  assert.match(t, /\$2M/);
  assert.doesNotMatch(t, /1\.5%/); // the assistant's words are not a source
});

test("coverage: a figure the outline dropped is added to the slide it fits", () => {
  const request = "Annual report for Acme: revenue grew to $8.4M. Customer satisfaction hit 92%.";
  const briefs = [
    { title: "Acme 2026", goal: "Open the report" },
    { title: "Revenue growth", goal: "Show how revenue grew" },
    { title: "Happy customers", goal: "Customer satisfaction results", stats: [{ value: "92%", label: "satisfied" }] },
    { title: "Thank you", goal: "Close" },
  ];
  assert.deepEqual(missingFromOutline(request, briefs).figures, ["$8.4M"]);
  const { briefs: out, added } = ensureCoverage(briefs, request);
  assert.deepEqual(added, ["$8.4M"]);
  assert.match(out[1].goal!, /\$8\.4M/);
  assert.equal(out[2].goal, "Customer satisfaction results");
});

test("names in the request are found, sentence starts and common words are not", () => {
  assert.deepEqual(namesIn("Launch video for Nimbus, an app by Marie Curie Labs. Explain the features."), ["Nimbus", "Marie", "Curie", "Labs"]);
});

test("look-only feedback keeps the slide's words (no 'a calm, elegant journey')", () => {
  const prev = { title: "Morning walks", subtitle: "Ten minutes a day", layout: "hero", animations: {}, duration: 6 } as unknown as SlideSpec;
  const next = { title: "A calm, elegant journey", subtitle: "Serene and refined", layout: "hero", style: "glass", animations: {}, duration: 6 } as unknown as SlideSpec;
  assert.ok(isStyleOnly("make it calmer and more elegant"));
  const kept = keepCopyForStyleFeedback(prev, next, "make it calmer and more elegant");
  assert.equal(kept.title, "Morning walks");
  assert.equal(kept.subtitle, "Ten minutes a day");
  assert.equal((kept as unknown as { style: string }).style, "glass"); // the new look stays
  // asking for different words lets the designer rewrite
  assert.ok(!isStyleOnly("change the title to something punchier"));
  assert.equal(keepCopyForStyleFeedback(prev, next, "rewrite the subtitle").title, "A calm, elegant journey");
});
