// Phase 0 foundations (AgentDesign/13): the security and HITL suites, and "a killed worker resumes a job without
// paying twice". The database parts run against a throwaway database (skipped when PostgreSQL isn't reachable).
import { ADMIN_URL, TEST_DB, assertTestDatabase } from "./fixtures/test-db-env"; // first: before anything loads lib/db
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { proxy } from "@backend/proxy";
// resolved from the backend (the test runs there), like context-awareness.test.ts
const backendRequire = createRequire(path.resolve("package.json"));
type PgClient = { connect(): Promise<unknown>; query(sql: string): Promise<unknown>; end(): Promise<void> };
const { Client } = backendRequire("pg") as { Client: new (o: { connectionString: string; connectionTimeoutMillis?: number }) => PgClient };
const { NextRequest } = backendRequire("next/server") as { NextRequest: new (url: string, init?: RequestInit) => Parameters<typeof proxy>[0] };
import { estimateMediaCredits } from "@backend/lib/media-models";


let dbOk = false;
let db: typeof import("@backend/lib/db");
let queue: typeof import("@backend/lib/job-queue");
let confirm: typeof import("@backend/lib/confirm");
let access: typeof import("@backend/lib/access");
let signed: typeof import("@backend/lib/signed");
let users: typeof import("@backend/lib/users");
let projects: typeof import("@backend/lib/data/projects");

let alice: { token: string; id: string };
let bob: { token: string; id: string };

before(async () => {
  const admin = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    await admin.end();
    dbOk = true;
  } catch (e) {
    console.warn(`[foundations] PostgreSQL not reachable (${(e as Error).message}): skipping the database tests`);
    await admin.end().catch(() => {});
    return;
  }
  db = await import("@backend/lib/db");
  assertTestDatabase(db.pool as never);
  await db.ready();
  queue = await import("@backend/lib/job-queue");
  confirm = await import("@backend/lib/confirm");
  access = await import("@backend/lib/access");
  signed = await import("@backend/lib/signed");
  users = await import("@backend/lib/users");
  projects = await import("@backend/lib/data/projects");
  const a = await users.signUp("Alice", "alice@example.test", "correct horse battery");
  const b = await users.signUp("Bob", "bob@example.test", "correct horse battery");
  alice = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
});

after(async () => {
  if (!dbOk) return;
  await db.pool.end().catch(() => {});
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.end();
});

const req = (url: string, init: RequestInit & { token?: string; cookie?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.cookie) headers.set("cookie", init.cookie);
  return new Request(`http://127.0.0.1:3001${url}`, { ...init, headers });
};

// ───────────── HITL: when a paid action may skip the card ─────────────

test("HITL: a paid action runs without a card only when asked for now and cheap", async () => {
  // loaded here, after before() pointed DATABASE_URL at the throwaway database (lib/db reads it when first loaded)
  const { mayAutoRun, AUTO_APPROVE_CREDITS } = await import("@backend/lib/confirm");
  assert.equal(mayAutoRun(4, true), true);
  assert.equal(mayAutoRun(4, false), false, "the agent deciding on its own always asks");
  assert.equal(mayAutoRun(AUTO_APPROVE_CREDITS + 1, true), false, "over the threshold always asks");
  assert.equal(mayAutoRun(null, true), false, "an unknown price always asks");
  // Veo 3.1 (60 credits) never runs without the card; Nano Banana 2.1 (4) can
  assert.equal(mayAutoRun(estimateMediaCredits("video", "veo-3.1"), true), false);
  assert.equal(mayAutoRun(estimateMediaCredits("image", "nano-banana-2.1"), true), true);
});

test("HITL: price estimates for the Kie models in use", () => {
  assert.equal(estimateMediaCredits("image", "nano-banana-2"), 8);
  assert.equal(estimateMediaCredits("video", "kling-4.0", 10), 285);
  assert.equal(estimateMediaCredits("video", "unknown-model"), null);
});

test("HITL: asking for a picture is not asking for a video (and vice versa)", async () => {
  const { asksToGenerate } = await import("@agents/director/index");
  assert.equal(asksToGenerate("generate an image for slide 2", "image"), true);
  assert.equal(asksToGenerate("generate an image for slide 2", "video"), false);
  assert.equal(asksToGenerate("make a video clip of waves", "video"), true);
  assert.equal(asksToGenerate("the image looks nice", "image"), false, "talking about an image isn't asking for one");
  assert.equal(asksToGenerate("yes", "video"), false, "a bare yes is not a confirmation: only the button is");
});

// ───────────── security: the proxy ─────────────

const proxied = (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => proxy(new NextRequest(`http://127.0.0.1:3001${url}`, { method: init.method ?? "GET", headers: init.headers }));

test("security: a change from another site is refused (CSRF)", () => {
  const res = proxied("/api/projects/x/slides/0/approve", { method: "POST", headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } });
  assert.equal(res.status, 403);
  const legacy = proxied("/api/projects/x/slides/0/approve", { method: "POST", headers: { origin: "https://evil.example" } });
  assert.equal(legacy.status, 403, "without Sec-Fetch-Site the Origin decides");
  const ok = proxied("/api/projects/x/slides/0/approve", { method: "POST", headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" } });
  assert.notEqual(ok.status, 403);
});

test("security: a change's body must be JSON or a file upload", () => {
  const form = proxied("/api/projects/x/outline", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "content-length": "5", "sec-fetch-site": "same-origin" } });
  assert.equal(form.status, 415);
  const jsonBody = proxied("/api/projects/x/outline", { method: "POST", headers: { "content-type": "application/json", "content-length": "2", "sec-fetch-site": "same-origin" } });
  assert.notEqual(jsonBody.status, 415);
});

test("security: JSON answers can't be framed or sniffed; the preview sets its own policy", () => {
  const res = proxied("/api/projects/x");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(proxied("/api/projects/x/preview").headers.get("content-security-policy"), null);
});

test("security: chat turns are rate limited per session", () => {
  const h = { authorization: "Bearer rate-limit-test-token-123456", "content-type": "application/json", "sec-fetch-site": "same-origin" };
  const codes = Array.from({ length: 25 }, () => proxied("/api/projects/x/agent", { method: "POST", headers: h }).status);
  assert.ok(codes.slice(0, 20).every((c) => c !== 429));
  assert.equal(codes.at(-1), 429);
});

// ───────────── security: auth and ownership ─────────────

test("access: signed out is 401, someone else's project is 404, the owner gets in", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await projects.createProject({ title: "Alice's video", mode: "prompt", prompt: "x", stage: "outline", userId: alice.id });
  assert.equal((await access.denyProject(req(`/api/projects/${id}`), id))?.status, 401);
  assert.equal((await access.denyProject(req(`/api/projects/${id}`, { token: bob.token }), id))?.status, 404);
  assert.equal(await access.denyProject(req(`/api/projects/${id}`, { token: alice.token }), id), null);
  assert.equal((await access.denyProject(req(`/api/projects/nope`, { token: alice.token }), "nope"))?.status, 404);
});

test("access: the session cookie works for loading files (GET) but never for a change", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await projects.createProject({ title: "Cookie video", mode: "prompt", prompt: "x", stage: "outline", userId: alice.id });
  const cookie = `${users.SESSION_COOKIE}=${encodeURIComponent(alice.token)}`;
  assert.equal(await access.denyProject(req(`/api/projects/${id}/preview`, { cookie }), id), null);
  assert.equal((await access.denyProject(req(`/api/projects/${id}`, { method: "DELETE", cookie }), id))?.status, 401);
});

test("access: a signed view token opens one project's preview, read-only, until it expires", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await projects.createProject({ title: "Recorded video", mode: "prompt", prompt: "x", stage: "outline", userId: alice.id });
  const other = await projects.createProject({ title: "Other video", mode: "prompt", prompt: "x", stage: "outline", userId: alice.id });
  const view = await signed.signProjectView(id, 60);
  const ok = await signed.denyProjectView(req(`/api/projects/${id}/preview?view=${view}`), id);
  assert.equal(ok.denied, null);
  assert.match(ok.setCookie ?? "", new RegExp(`Path=/api/projects/${id}`));
  assert.equal((await signed.denyProjectView(req(`/api/projects/${other}/preview?view=${view}`), other)).denied?.status, 401, "bound to its project");
  assert.notEqual((await signed.denyProjectView(req(`/api/projects/${id}?view=${view}`, { method: "PATCH" }), id)).denied, null, "never for a change");
  const expired = await signed.signProjectView(id, -1);
  assert.notEqual((await signed.denyProjectView(req(`/api/projects/${id}/preview?view=${expired}`), id)).denied, null);
  assert.equal(await signed.verifyProjectView(id, view.replace(/.$/, (c) => (c === "A" ? "B" : "A"))), false, "a changed signature fails");
});

test("access: the project list holds only the user's own projects", async (t) => {
  if (!dbOk) return t.skip("no database");
  await projects.createProject({ title: "Bob's only", mode: "prompt", prompt: "x", stage: "outline", userId: bob.id });
  const mine = await projects.listProjects(alice.id);
  assert.ok(mine.length > 0 && mine.every((p) => p.title !== "Bob's only"));
});

// ───────────── HITL: confirm tokens ─────────────

test("confirm: a token runs once, only for its project and user, and not after Cancel or expiry", async (t) => {
  if (!dbOk) return t.skip("no database");
  const id = await projects.createProject({ title: "Confirm video", mode: "prompt", prompt: "x", stage: "designing", userId: alice.id });
  const c = await confirm.createConfirmation({ projectId: id, userId: alice.id, action: "generate_media", args: { slide: 1, kind: "video" }, summary: "Generate a clip", estimate: 60 });
  await assert.rejects(confirm.consumeConfirmation(c.token, id, bob.id), (e: { status?: number }) => e.status === 403);
  await assert.rejects(confirm.consumeConfirmation(c.token, "other-project", alice.id), (e: { status?: number }) => e.status === 404);
  const used = await confirm.consumeConfirmation(c.token, id, alice.id);
  assert.deepEqual(used.args, { slide: 1, kind: "video" });
  await assert.rejects(confirm.consumeConfirmation(c.token, id, alice.id), (e: { status?: number }) => e.status === 409, "single use");

  // two clicks at once: exactly one wins
  const d = await confirm.createConfirmation({ projectId: id, userId: alice.id, action: "delete_slide", args: { slides: [2] }, summary: "Remove slide 2", estimate: null });
  const both = await Promise.allSettled([confirm.consumeConfirmation(d.token, id, alice.id), confirm.consumeConfirmation(d.token, id, alice.id)]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);

  const e = await confirm.createConfirmation({ projectId: id, userId: alice.id, action: "delete_slide", args: { slides: [3] }, summary: "Remove slide 3", estimate: null });
  assert.equal(await confirm.cancelConfirmation(e.token, id), true);
  await assert.rejects(confirm.consumeConfirmation(e.token, id, alice.id), (x: { status?: number }) => x.status === 409);

  const f = await confirm.createConfirmation({ projectId: id, userId: alice.id, action: "delete_slide", args: { slides: [4] }, summary: "Remove slide 4", estimate: null });
  await db.exec(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE token = $1`, [f.token]);
  await assert.rejects(confirm.consumeConfirmation(f.token, id, alice.id), (x: { status?: number }) => x.status === 410);
});

// ───────────── jobs: checkpoints, resume, caps ─────────────

test("jobs: a killed worker's job is resumed by another without paying for finished steps again", async (t) => {
  if (!dbOk) return t.skip("no database");
  const paid: string[] = [];
  queue.registerJobHandler("test.resume", async (_input, ctx) => {
    const a = await ctx.checkpoint("render-1", async (pay) => (paid.push("render-1"), pay(60), { url: "clip-1.mp4" }));
    const b = await ctx.checkpoint("render-2", async (pay) => (paid.push("render-2"), pay(60), { url: "clip-2.mp4" }));
    return { clips: [a.url, b.url] };
  });
  const { job } = await queue.enqueueJob({ kind: "test.resume", userId: alice.id, maxCredits: 500 });
  // the first worker claimed it, paid for render-1, then was killed (no more heartbeats)
  await db.exec(`UPDATE jobs SET status = 'running', attempt = 1, worker = 'dead-worker', started_at = now(), heartbeat_at = now() - interval '5 minutes' WHERE id = $1`, [job.id]);
  await db.exec(`INSERT INTO job_steps (job_id, step, output, credits, attempt) VALUES ($1, 'render-1', '{"url":"clip-1.mp4"}', 60, 1)`, [job.id]);
  await db.exec(`UPDATE jobs SET spent_credits = 60 WHERE id = $1`, [job.id]);

  assert.equal(await queue.runNextJob(), null, "a running job isn't taken while its lease looks alive to the queue");
  assert.equal(await queue.requeueStaleJobs(60), 1);
  const done = await queue.runNextJob();
  assert.equal(done?.status, "done");
  assert.deepEqual(done?.result, { clips: ["clip-1.mp4", "clip-2.mp4"] });
  assert.deepEqual(paid, ["render-2"], "render-1 was not paid for again");
  assert.equal(done?.spentCredits, 120);
  assert.equal(done?.attempt, 2);
});

test("jobs: a retryable failure runs again and reuses the finished steps", async (t) => {
  if (!dbOk) return t.skip("no database");
  let calls = 0;
  let attempts = 0;
  queue.registerJobHandler("test.retry", async (_input, ctx) => {
    attempts++;
    await ctx.checkpoint("paid", async (pay) => (calls++, pay(10), "ok"));
    if (attempts === 1) throw new queue.RetryableJobError("provider busy");
    return "finished";
  });
  const { job } = await queue.enqueueJob({ kind: "test.retry" });
  assert.equal((await queue.runNextJob())?.status, "queued");
  const done = await queue.runNextJob();
  assert.equal(done?.status, "done");
  assert.equal(calls, 1);
  assert.equal((await queue.getQueueJob(job.id))?.spentCredits, 10);
});

test("jobs: the spending cap stops a step before it pays, across the job tree", async (t) => {
  if (!dbOk) return t.skip("no database");
  let paidChild = 0;
  queue.registerJobHandler("test.parent", async (_input, ctx) => {
    await ctx.checkpoint("own", async (pay) => (pay(80), true), { estimate: 80 });
    await ctx.spawn("test.child", { n: 1 });
  });
  queue.registerJobHandler("test.child", async (_input, ctx) => {
    await ctx.checkpoint("render", async (pay) => (paidChild++, pay(60), true), { estimate: 60 });
  });
  const { job } = await queue.enqueueJob({ kind: "test.parent", maxCredits: 100 });
  assert.equal((await queue.runNextJob())?.status, "waiting");
  const child = await queue.runNextJob();
  assert.equal(child?.status, "failed");
  assert.match(child?.error ?? "", /spending cap/);
  assert.equal(paidChild, 0, "the child never paid: the parent's cap (100, 80 spent) would be exceeded");
  assert.equal((await queue.getQueueJob(job.id))?.status, "failed", "every child failed");
});

test("jobs: the same idempotency key makes one job, not two", async (t) => {
  if (!dbOk) return t.skip("no database");
  const a = await queue.enqueueJob({ kind: "test.noop", idempotencyKey: "user-click-42" });
  const b = await queue.enqueueJob({ kind: "test.noop", idempotencyKey: "user-click-42" });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.job.id, b.job.id);
  await queue.cancelQueueJob(a.job.id);
});

test("jobs: cancelling a parent cancels its queued children", async (t) => {
  if (!dbOk) return t.skip("no database");
  const { job: parent } = await queue.enqueueJob({ kind: "test.noop" });
  const { job: child } = await queue.enqueueJob({ kind: "test.noop", parentId: parent.id });
  assert.equal(await queue.cancelQueueJob(parent.id), true);
  assert.equal((await queue.getQueueJob(parent.id))?.status, "cancelled");
  assert.equal((await queue.getQueueJob(child.id))?.status, "cancelled");
  assert.equal(await queue.retryQueueJob(parent.id), true, "a cancelled job can be retried");
  await queue.cancelQueueJob(parent.id);
});

test("events: what a job publishes can be replayed after a reconnect", async (t) => {
  if (!dbOk) return t.skip("no database");
  const events = await import("@backend/lib/events");
  const id = await projects.createProject({ title: "Events video", mode: "prompt", prompt: "x", stage: "outline", userId: alice.id });
  const from = await events.lastEventId(id);
  let woke = 0;
  const off = events.onProjectEvent(id, () => woke++);
  queue.registerJobHandler("test.events", async (_input, ctx) => {
    ctx.progress("halfway");
    return 1;
  });
  await queue.enqueueJob({ kind: "test.events", projectId: id, userId: alice.id });
  await queue.runNextJob();
  off();
  const types = (await events.eventsSince(id, from)).map((e) => e.type);
  assert.deepEqual(types.filter((x) => x !== "step.progress"), ["job.queued", "job.started", "job.done"]);
  assert.ok(types.includes("step.progress"));
  assert.ok(woke > 0, "listeners on this server are woken at once");
  const last = await events.lastEventId(id);
  assert.deepEqual(await events.eventsSince(id, last), [], "nothing new after the last id");
});
