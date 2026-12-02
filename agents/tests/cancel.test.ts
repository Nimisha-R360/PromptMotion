// 2.11 Stop: the cancel signal reaches code deep inside a job through async context, and stops it before it saves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CancelledError, currentSignal, isCancelled, throwIfCancelled, withCancel } from "@agents/cancel";
import { ActionError } from "@agents/actions-error";

test("outside a job there is no signal and nothing is cancelled", () => {
  assert.equal(currentSignal(), undefined);
  assert.equal(isCancelled(), false);
  throwIfCancelled();
});

test("the job's signal is visible in nested async calls", async () => {
  const ac = new AbortController();
  const deep = async () => {
    await new Promise((r) => setTimeout(r, 5));
    return currentSignal();
  };
  assert.equal(await withCancel(ac.signal, deep), ac.signal);
});

test("after Stop, the next save point throws CancelledError (an ActionError routes show as a message)", async () => {
  const ac = new AbortController();
  const saved: string[] = [];
  const work = async () => {
    saved.push("step 1");
    await new Promise((r) => setTimeout(r, 10)); // the model call, during which the user presses Stop
    throwIfCancelled(); // before saving
    saved.push("step 2");
  };
  const run = withCancel(ac.signal, work);
  ac.abort();
  await assert.rejects(run, (e) => e instanceof CancelledError && e instanceof ActionError);
  assert.deepEqual(saved, ["step 1"]);
});

test("separate jobs don't see each other's Stop", async () => {
  const a = new AbortController();
  const b = new AbortController();
  a.abort();
  const [ra, rb] = await Promise.allSettled([withCancel(a.signal, async () => throwIfCancelled()), withCancel(b.signal, async () => throwIfCancelled())]);
  assert.equal(ra.status, "rejected");
  assert.equal(rb.status, "fulfilled");
});
