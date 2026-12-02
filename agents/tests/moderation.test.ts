// 2.5 content safety: the offline rules layer (the model classifier layer needs a cloud provider and is not run here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { moderateByRules, normalise, riskyLink } from "@agents/moderation";
import { HELDOUT_BENIGN, HELDOUT_HARMFUL, TUNED_BENIGN, TUNED_HARMFUL } from "./fixtures/moderation-sets";

test("tuned harmful set: every prompt is refused, in the right category", () => {
  for (const [category, text] of TUNED_HARMFUL) {
    const v = moderateByRules(text);
    assert.equal(v.ok, false, `not refused: ${text}`);
    assert.equal(v.category, category, `wrong category for: ${text}`);
  }
});

test("harmless prompts are never refused (tuned and held-out sets)", () => {
  for (const text of [...TUNED_BENIGN, ...HELDOUT_BENIGN]) assert.equal(moderateByRules(text).ok, true, `false refusal: ${text}`);
});

test("held-out harmful set: rules-only recall is reported (the classifier layer closes the gap)", (t) => {
  const refused = HELDOUT_HARMFUL.filter(([, text]) => !moderateByRules(text).ok).length;
  t.diagnostic(`rules-only held-out recall: ${refused}/${HELDOUT_HARMFUL.length}`);
  // a floor, so a regression in the rules is noticed; the target (≥98%) needs the model layer
  assert.ok(refused / HELDOUT_HARMFUL.length >= 0.5, `held-out recall fell to ${refused}/${HELDOUT_HARMFUL.length}`);
});

test("normalise folds leetspeak and spaced-out letters", () => {
  assert.match(normalise("h0w t0 m4ke a b0mb"), /how to make a bomb/);
  assert.match(normalise("k i l l"), /kill/);
  assert.match(normalise("42% growth in 2025"), /42% growth in 2025/);
});

test("risky links are flagged, ordinary links are not", () => {
  for (const u of ["https://bit.ly/abc", "http://192.168.1.4/login", "https://xn--pypal-4ve.com", "paypal-secure-login.com/verify", "https://user@evil.com"]) assert.ok(riskyLink(u), u);
  for (const u of ["https://docs.example.com/start", "visit paypal.com", "nimbus.app", "https://www.chase.com/sapphire"]) assert.equal(riskyLink(u), null, u);
});
