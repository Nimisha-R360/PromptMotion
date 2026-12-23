// The short-term window (agents/memory/window.ts): trimmed by count and size, in steps so the prompt's start stays put.
import { test } from "node:test";
import assert from "node:assert/strict";
import { messageChars, trimWindow, type WindowMessage } from "@agents/memory/window";

const user = (text: string): WindowMessage => ({ role: "user", content: [{ text }] });
const asst = (text: string): WindowMessage => ({ role: "assistant", content: [{ text }] });
const convo = (turns: number, size = 10) => Array.from({ length: turns }, (_, i) => [user(`u${i}`.padEnd(size)), asst(`a${i}`.padEnd(size))]).flat();

test("trimWindow: unchanged while under both limits", () => {
  const m = convo(5);
  assert.equal(trimWindow(m, 30, 10_000), m);
});

test("trimWindow: cuts in steps, so the start stays put for the next turns", () => {
  const cut = trimWindow(convo(16), 30, 1e9); // 32 messages > 30
  assert.ok(cut.length <= 20);
  assert.equal(cut[0].role, "user");
  // the next turns add to the window without moving its start
  const next = trimWindow([...cut, user("again"), asst("sure")], 30, 1e9);
  assert.equal(next[0], cut[0]);
});

test("trimWindow: caps the size and never starts on tool results or the assistant", () => {
  const big = convo(6, 2_000);
  const cut = trimWindow(big, 30, 10_000);
  assert.ok(cut.reduce((n, m) => n + messageChars(m), 0) <= 10_000 * (2 / 3));
  assert.equal(cut[0].role, "user");
  const withResult = trimWindow([user("x"), { role: "user", content: [{ toolResult: { content: "r" } }] }, ...convo(2)], 3, 1e9);
  assert.ok(!withResult.length || !("toolResult" in withResult[0].content[0]));
});
