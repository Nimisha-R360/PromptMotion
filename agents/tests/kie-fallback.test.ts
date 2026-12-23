// Veo 3.1 → Kling 4.0 Flash fallback in kieGenerate (agents/generators/kie.ts). kie.ai is stubbed (no paid calls) and
// the database points at a closed port, so the key comes from KIE_API_KEY and usage recording quietly fails.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

process.env.KIE_API_KEY = "test-key";
process.env.KIE_BASE_URL = "http://kie.test";
process.env.DATABASE_URL = "postgres://nobody:nothing@127.0.0.1:1/none";

type Kie = typeof import("@agents/generators/kie");
let kie: Kie;
let GenerationError: typeof import("@agents/generators/common").GenerationError;

/** what the stub answers for a task of each Kie model: "ok", a task failure code, or an HTTP-level body code */
let behaviour: Record<string, { fail?: number; code?: number }> = {};
let created: string[] = [];
const realFetch = globalThis.fetch;
const realWarn = console.warn;

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

before(async () => {
  kie = await import("@agents/generators/kie");
  ({ GenerationError } = await import("@agents/generators/common"));
  console.warn = () => {};
  const tasks = new Map<string, string>();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/api/v1/jobs/createTask")) {
      const { model } = JSON.parse(String(init?.body));
      created.push(model);
      const code = behaviour[model]?.code;
      if (code) return json({ code, msg: "stub" });
      const id = `t${created.length}`;
      tasks.set(id, model);
      return json({ code: 200, data: { taskId: id } });
    }
    if (url.includes("/api/v1/jobs/recordInfo")) {
      const model = tasks.get(new URL(url).searchParams.get("taskId")!)!;
      const fail = behaviour[model]?.fail;
      return json({
        code: 200,
        data: fail
          ? { state: "fail", failCode: String(fail), failMsg: "Internal Error, Please try again later.", creditsConsumed: 0 }
          : { state: "success", resultJson: JSON.stringify({ resultUrls: [`http://files.test/${model}.mp4`] }), creditsConsumed: 30 },
      });
    }
    if (url.startsWith("http://files.test/")) return new Response(Buffer.alloc(2048, 1), { headers: { "content-type": "video/mp4" } });
    return realFetch(input, init);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

beforeEach(() => {
  kie.resetKieOutages();
  behaviour = {};
  created = [];
});

const clip = () => kie.kieGenerate("video", "veo-3.1", { prompt: "waves at sunrise", seconds: 4, aspect: "16:9" });

test("a Veo 3.1 task that fails on Kie's side is made with Kling 4.0 Flash, then Veo is skipped for a while", async () => {
  behaviour["veo-3-1"] = { fail: 500 };
  const first = await clip();
  assert.equal(first.model, "kling-4.0-flash");
  assert.equal(first.fallbackFrom, "veo-3.1");
  assert.equal(first.credits, 30);
  assert.deepEqual(created, ["veo-3-1", "kling-4.0/flash-keyframe-to-video"]);

  created = [];
  const second = await clip();
  assert.equal(second.fallbackFrom, "veo-3.1");
  assert.deepEqual(created, ["kling-4.0/flash-keyframe-to-video"], "Veo isn't tried again during the outage");
});

test("a working Veo 3.1 is used as is", async () => {
  const take = await clip();
  assert.equal(take.model, "veo-3.1");
  assert.equal(take.fallbackFrom, undefined);
  assert.deepEqual(created, ["veo-3-1"]);
});

test("account-wide problems (rate limit) and rejected requests don't switch models", async () => {
  behaviour["veo-3-1"] = { code: 429 };
  await assert.rejects(clip(), /rate-limiting/);
  behaviour["veo-3-1"] = { code: 422 };
  await assert.rejects(clip(), /didn't accept/);
  assert.deepEqual(created, ["veo-3-1", "veo-3-1"]);
});

test("when the fallback fails too, both reasons are reported", async () => {
  behaviour["veo-3-1"] = { fail: 500 };
  behaviour["kling-4.0/flash-keyframe-to-video"] = { fail: 501 };
  await assert.rejects(clip(), (e: unknown) => {
    assert.ok(e instanceof GenerationError);
    assert.match(e.message, /Kie\.ai error 500[^]*fallback model kling-4\.0-flash failed too/);
    return true;
  });
});
