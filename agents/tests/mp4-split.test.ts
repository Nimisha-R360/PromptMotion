// MP4 export: the video's frames are split into parts for Chromes recording at the same time. Every frame is in exactly
// one part, in order, and the parts are sized so they all finish together (a later part first steps through more
// earlier moments, so it records fewer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitFrames } from "@backend/lib/mp4/record";

const STEP_COST = 0.15;
/** time for a part: stepping to where it starts, then recording it */
const finish = ([from, to]: [number, number]) => from * STEP_COST + (to - from);

test("every frame is recorded exactly once, in order", () => {
  for (const frames of [1, 2, 7, 150, 299, 1943, 9000])
    for (const workers of [1, 2, 3, 4]) {
      const parts = splitFrames(frames, workers);
      assert.equal(parts[0][0], 0);
      assert.equal(parts.at(-1)![1], frames);
      for (let i = 0; i < parts.length; i++) {
        assert.ok(parts[i][1] > parts[i][0], `part ${i} of ${frames}/${workers} is empty: ${JSON.stringify(parts)}`);
        if (i) assert.equal(parts[i][0], parts[i - 1][1]);
      }
      assert.equal(parts.length, Math.min(workers, frames));
    }
});

test("one Chrome: one part, the whole video", () => {
  assert.deepEqual(splitFrames(1943, 1), [[0, 1943]]);
  assert.deepEqual(splitFrames(1943, 0), [[0, 1943]]);
});

test("the parts finish together (within 1%), later parts record fewer frames", () => {
  for (const workers of [2, 3, 4]) {
    const parts = splitFrames(1943, workers);
    const times = parts.map(finish);
    assert.ok(Math.max(...times) - Math.min(...times) <= Math.max(...times) * 0.01, JSON.stringify({ parts, times }));
    for (let i = 1; i < parts.length; i++) assert.ok(parts[i][1] - parts[i][0] < parts[i - 1][1] - parts[i - 1][0]);
  }
});
