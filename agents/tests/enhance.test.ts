// "Improve my prompt": the answer is cleaned into one plain paragraph (agents/enhance.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanBrief } from "../enhance";

test("the brief comes back as one plain paragraph", () => {
  assert.equal(cleanBrief("  A 15-second **reel**\n\nfor  members. ", "x"), "A 15-second reel for members.");
});

test("an empty or broken answer gives the person's own idea back", () => {
  assert.equal(cleanBrief("", " my idea "), "my idea");
  assert.equal(cleanBrief(null, "my idea"), "my idea");
  assert.equal(cleanBrief(42, "my idea"), "my idea");
});

test("a very long answer is cut at a sentence end", () => {
  const long = Array(60).fill("This sentence is about twenty-nine chars.").join(" ");
  const out = cleanBrief(long, "x");
  assert.ok(out.length <= 1200);
  assert.ok(out.endsWith("."));
});
