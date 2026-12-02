// The routing eval set must never repeat or paraphrase the few-shot examples in the director's prompt
// (otherwise the eval measures memorisation, not routing — the readiness report found 4 such overlaps).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fewShotMessages } from "@agents/director";
import { findOverlaps, overlap } from "../evals/overlap";

interface Case {
  id: string;
  stage: string;
  message: string;
  expect: string[];
}
const evalSet = JSON.parse(readFileSync(path.join(import.meta.dirname, "../evals/routing.json"), "utf8")) as { tools: string[]; cases: Case[] };

test("the director prompt has few-shot examples to check against", () => {
  assert.ok(fewShotMessages().length >= 5, `found ${fewShotMessages().length}`);
});

test("no eval message repeats or paraphrases a few-shot example", () => {
  const found = findOverlaps(
    evalSet.cases.map((c) => c.message),
    fewShotMessages(),
  );
  assert.deepEqual(
    found.map((o) => `“${o.evalMessage}” ~ example “${o.example}” (${o.reason}, ${o.similarity})`),
    [],
    "Rephrase these eval cases (or change the prompt example) so the eval tests routing, not memory.",
  );
});

test("the overlap check catches copies and close paraphrases, not unrelated messages", () => {
  assert.ok(overlap("make it feel more premium", "Make it feel MORE premium!"));
  assert.ok(overlap("please make it feel a bit more premium", "make it feel more premium"));
  assert.ok(overlap("switch to the ocean theme and make slide 1 bolder", "switch to ocean theme, make slide 1 bolder please"));
  assert.ok(overlap("move slide 1 after slide 4", "could you move slide 1 after slide 4"));
  assert.equal(overlap("give slide 2 a luxury, high-end feel", "make it feel more premium"), null);
  assert.equal(overlap("use an iris transition into slide 3", "use a typewriter effect for the headline on slide 3"), null);
});

test("eval cases are well-formed: unique ids and messages, known tools and stages", () => {
  const ids = new Set<string>();
  const messages = new Set<string>();
  for (const c of evalSet.cases) {
    assert.ok(!ids.has(c.id), `duplicate id ${c.id}`);
    ids.add(c.id);
    const m = c.message.toLowerCase().trim();
    assert.ok(!messages.has(m), `duplicate message ${c.message}`);
    messages.add(m);
    assert.ok(["outline", "outline_review", "designing", "complete"].includes(c.stage), `${c.id}: stage ${c.stage}`);
    assert.ok(c.expect.length > 0, `${c.id}: no expected tool`);
    for (const t of c.expect) assert.ok(evalSet.tools.includes(t), `${c.id}: unknown tool ${t}`);
  }
});
