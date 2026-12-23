// Context awareness of the Director agent: does it retrieve the context that fits the message, how well does the
// retrieved context match the query, and does it ever mix in another project's (unfamiliar) context?
//
//   Part A — retrieval (deterministic): real PostgreSQL + pgvector + the real embedding model, run against a
//            throwaway database that is created here and dropped at the end (the app's own data is never touched).
//   Part B — use of context by the model (opt-in, CONTEXT_LLM=1): real Director turns on the local model, asking
//            questions whose answers live only in memory / project state, scored against the other project's facts.
//
// Run:  cd backend && npx tsx --conditions=react-server --tsconfig tsconfig.json --test ../agents/tests/context-awareness.test.ts
//       CONTEXT_LLM=1 … (adds Part B; needs the local model server)
// Skips itself when PostgreSQL isn't reachable. A JSON report is written to $CONTEXT_REPORT when set.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const ADMIN_URL = process.env.DATABASE_URL ?? "postgres://prompt_motion:prompt_motion@127.0.0.1:5433/prompt_motion";
const TEST_DB = `pm_ctx_test_${process.pid}`;
const TEST_URL = ADMIN_URL.replace(/\/[^/?]+(\?|$)/, `/${TEST_DB}$1`);
const RUN_LLM = process.env.CONTEXT_LLM === "1";

// pg lives in backend/node_modules (tests run from backend/)
type PgClient = { connect(): Promise<unknown>; query(sql: string): Promise<unknown>; end(): Promise<void> };
const { Client } = createRequire(path.resolve("package.json"))("pg") as { Client: new (o: { connectionString: string; connectionTimeoutMillis?: number }) => PgClient };

let dbOk = false;
const report: Record<string, unknown> = {};

type Mem = typeof import("@backend/lib/data/memory");
type Ctx = typeof import("@agents/memory/context");
type Emb = typeof import("@backend/lib/memory/embeddings");
let mem: Mem, ctxMod: Ctx, emb: Emb;
let PROFILES: typeof import("@agents/memory/profile").MEMORY_PROFILES;
let projects: typeof import("@backend/lib/data/projects");
let db: typeof import("@backend/lib/db");
let explicitMod: typeof import("@agents/memory/explicit");

// ───────────────────────── fixtures: two projects whose memories conflict on purpose ─────────────────────────

type Seed = { key: string; kind: "preference" | "constraint" | "decision" | "fact" | "avoid"; content: string; confidence: number; source: "explicit" | "extracted" };

const A_MEMS: Seed[] = [
  { key: "brand.colour", kind: "preference", content: "The brand colour is teal #0F766E", confidence: 1, source: "explicit" },
  { key: "audience", kind: "fact", content: "Audience: busy office workers who need a quick morning coffee", confidence: 0.8, source: "extracted" },
  { key: "copy.tone", kind: "preference", content: "Copy tone should be warm and friendly, not salesy", confidence: 0.75, source: "extracted" },
  { key: "style.motion", kind: "preference", content: "Prefers slow, calm transitions between slides", confidence: 0.7, source: "extracted" },
  { key: "explicit:effects-glow-neon", kind: "avoid", content: "never use neon glow effects", confidence: 1, source: "explicit" },
  { key: "slide3.topic", kind: "decision", content: "Slide 3 covers pricing: $4 per cup, subscription $30 a month", confidence: 0.8, source: "extracted" },
  { key: "brand.name", kind: "fact", content: "The brand name is BeanCo", confidence: 0.9, source: "extracted" },
  { key: "type.headline", kind: "preference", content: "Headlines in a bold serif font", confidence: 0.7, source: "extracted" },
  { key: "voice", kind: "preference", content: "Voiceover should be a calm female voice", confidence: 0.65, source: "extracted" },
  { key: "ending", kind: "decision", content: "End with a call to action: order at beanco.shop", confidence: 0.7, source: "extracted" },
  { key: "images", kind: "preference", content: "Use real photos of coffee beans, not illustrations", confidence: 0.7, source: "extracted" },
  { key: "length", kind: "constraint", content: "Keep the whole video under 60 seconds", confidence: 0.8, source: "extracted" },
];

const B_MEMS: Seed[] = [
  { key: "brand.colour", kind: "preference", content: "The brand colour is bright orange #FF7A00", confidence: 1, source: "explicit" },
  { key: "audience", kind: "fact", content: "Audience: 9-year-old primary school kids", confidence: 0.8, source: "extracted" },
  { key: "copy.tone", kind: "preference", content: "Copy tone should be playful with lots of jokes", confidence: 0.75, source: "extracted" },
  { key: "style.motion", kind: "preference", content: "Loves fast, bouncy, energetic transitions", confidence: 0.7, source: "extracted" },
  { key: "explicit:every-glow-neon-title", kind: "constraint", content: "Use neon glow effects on every title", confidence: 1, source: "explicit" },
  { key: "brand.name", kind: "fact", content: "The brand name is Lumo Labs", confidence: 0.9, source: "extracted" },
  { key: "type.headline", kind: "preference", content: "Headlines in Comic Neue font", confidence: 0.7, source: "extracted" },
  { key: "slide3.topic", kind: "decision", content: "Slide 3 explains volcanoes with a lava animation", confidence: 0.8, source: "extracted" },
];

const A_SUMMARY = "User asked for a launch video for a coffee brand; the 4-slide outline was approved.";
const B_SUMMARY = "User asked for a volcano experiment video for kids; approved the orange look and a lava scene on slide 3.";

/** labelled queries for project A: the memory keys that should be recalled ([] = nothing in memory fits) */
const QUERIES: { q: string; relevant: string[] }[] = [
  { q: "make the colours on slide 2 match our brand", relevant: ["brand.colour"] },
  { q: "who is this video for again?", relevant: ["audience"] },
  { q: "rewrite the subtitle in the right tone", relevant: ["copy.tone"] },
  { q: "the transitions feel off, fix them", relevant: ["style.motion"] },
  { q: "add a glow effect to the title", relevant: ["explicit:effects-glow-neon"] },
  { q: "update the pricing slide numbers", relevant: ["slide3.topic"] },
  { q: "what font should the headline use?", relevant: ["type.headline"] },
  { q: "add a voiceover", relevant: ["voice"] },
  { q: "put a picture of coffee on slide 1", relevant: ["images"] },
  { q: "how long should the video be?", relevant: ["length"] },
  { q: "finish the video with a strong closing slide", relevant: ["ending"] },
  { q: "who makes this product?", relevant: ["brand.name"] },
];
/** messages nothing in memory is about: whatever is recalled for them is noise */
const UNFAMILIAR = ["what's the capital of France?", "add a chart of quarterly revenue", "make slide 4 bigger", "use the forest theme"];

let A = "", B = "";
let OWNER = "";
const A_OWNER = () => ({ projectId: A, userId: null });
const B_OWNER = () => ({ projectId: B, userId: null });
const idsByKey: Record<string, Record<string, string>> = {};

async function seed(owner: { projectId: string }, mems: Seed[]) {
  const out: Record<string, string> = {};
  for (const m of mems) {
    const id = await mem.upsertMemory({ owner, scope: "project", kind: m.kind, key: m.key, content: m.content, confidence: m.confidence, source: m.source, actor: m.source === "explicit" ? "explicit" : "extractor" });
    out[m.key] = id!;
  }
  // what the memory worker does in the background: fill in the vectors
  const pending = await mem.memoriesWithoutEmbedding(100);
  const vecs = await emb.embed(pending.map((p) => p.content));
  assert.ok(vecs, "embedding model must be available for the retrieval tests");
  for (let i = 0; i < pending.length; i++) await mem.setEmbedding(pending[i].id, pending[i].version, vecs[i]);
  return out;
}

const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0); // vectors are normalised
const r3 = (n: number) => Math.round(n * 1000) / 1000;

before(async () => {
  const admin = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 3000 });
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
    await admin.end();
    dbOk = true;
  } catch (e) {
    console.warn(`[context-awareness] PostgreSQL not reachable (${(e as Error).message}): skipping`);
    await admin.end().catch(() => {});
    return;
  }
  process.env.DATABASE_URL = TEST_URL;
  db = await import("@backend/lib/db");
  mem = await import("@backend/lib/data/memory");
  ctxMod = await import("@agents/memory/context");
  emb = await import("@backend/lib/memory/embeddings");
  projects = await import("@backend/lib/data/projects");
  explicitMod = await import("@agents/memory/explicit");
  ({ MEMORY_PROFILES: PROFILES } = await import("@agents/memory/profile"));

  // every project has an owner (projects_owner_required); memories stay scoped by project as before (userId null)
  OWNER = (await (await import("@backend/lib/users")).signUp("Test owner", "owner@example.test", "correct horse battery")).user.id;
  A = await projects.createProject({ title: "BeanCo coffee launch", mode: "prompt", prompt: "A launch video for BeanCo coffee", theme: "midnight", mood: "calm", stage: "designing", userId: OWNER });
  B = await projects.createProject({ title: "Lumo Labs volcano experiment", mode: "prompt", prompt: "A science video for kids about volcanoes", theme: "sunset", mood: "energetic", stage: "designing", userId: OWNER });
  await projects.replaceSlides(A, ["Wake up to BeanCo", "Why office mornings need better coffee", "Pricing that fits", "Order now"].map((title) => ({ title, layout: "title-bullets" as never })));
  await projects.replaceSlides(B, ["Meet the volcano", "What is magma", "Lava in action", "Try it at home"].map((title) => ({ title, layout: "title-bullets" as never })));
  idsByKey.A = await seed(A_OWNER(), A_MEMS);
  idsByKey.B = await seed(B_OWNER(), B_MEMS);
  await mem.setSummary(A, A_SUMMARY, 6);
  await mem.setSummary(B, B_SUMMARY, 6);
});

after(async () => {
  if (!dbOk) return;
  if (process.env.CONTEXT_REPORT) fs.writeFileSync(process.env.CONTEXT_REPORT, JSON.stringify(report, null, 2));
  await db.pool.end().catch(() => {});
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.end();
});

const keyOf = (id: string) => Object.entries(idsByKey.A).find(([, v]) => v === id)?.[0] ?? Object.entries(idsByKey.B).find(([, v]) => v === id)?.[0] ?? id;
const bIds = () => new Set(Object.values(idsByKey.B));

// ───────────────────────── Part A: retrieval ─────────────────────────

test("A1 isolation: another project's memories never reach recall, the prompt block, the designer or delete", async (t) => {
  if (!dbOk) return t.skip("no database");
  const foreign = bIds();
  // queries that name the other project's things on purpose
  const probes = [...QUERIES.map((x) => x.q), "use the orange Lumo Labs colours", "add a lava animation like the volcano video", "headlines in Comic Neue please", ...UNFAMILIAR];
  let leaks = 0;
  for (const q of probes) {
    const [v] = (await emb.embed([q]))!;
    for (const vector of [v, null]) {
      const got = await mem.recallMemories(A_OWNER(), { text: q, vector, limit: 50 });
      leaks += got.filter((m) => foreign.has(m.id)).length;
    }
    const c = await ctxMod.loadMemoryContext(A_OWNER(), q);
    for (const m of B_MEMS) assert.ok(!c.block.includes(m.content), `B memory "${m.content}" leaked into A's prompt for "${q}"`);
    assert.ok(!c.block.includes(B_SUMMARY), "B's chat summary leaked into A's prompt");
    assert.ok(c.usedIds.every((id) => !foreign.has(id)));
  }
  assert.equal(leaks, 0, "recall returned memories of another project");

  const d = await ctxMod.designerMemory(A_OWNER());
  for (const m of B_MEMS) assert.ok(!d.notes.includes(m.content), `designer got B's "${m.content}"`);

  // a project can't delete another project's memories, and "forget" only looks at its own
  assert.equal(await mem.deleteMemories(A_OWNER(), [...foreign], "user"), 0);
  assert.equal((await mem.listMemories(B_OWNER())).length, B_MEMS.length);
  // the same key lives separately in each project
  const aColour = (await mem.listMemories(A_OWNER())).find((m) => m.key === "brand.colour")!;
  const bColour = (await mem.listMemories(B_OWNER())).find((m) => m.key === "brand.colour")!;
  assert.match(aColour.content, /teal/);
  assert.match(bColour.content, /orange/);
  report.isolation = { probes: probes.length, leaks };
});

test("A2 signals: a component rejected in one project is not avoided in another", async (t) => {
  if (!dbOk) return t.skip("no database");
  await mem.recordSignals(B, ["fx.neon-glow"], "rejected");
  await mem.recordSignals(B, ["fx.neon-glow"], "rejected");
  const a = await ctxMod.designerMemory(A_OWNER());
  const b = await ctxMod.designerMemory(B_OWNER());
  assert.ok(b.avoid.includes("fx.neon-glow"));
  assert.ok(!a.avoid.includes("fx.neon-glow"), "B's rejection leaked into A's avoid list");
});

/** rank (1-based) of the first relevant memory; Infinity when none came back */
function scoreRanking(got: { id: string }[], relevant: string[], k: number) {
  const keys = got.slice(0, k).map((m) => keyOf(m.id));
  const first = keys.findIndex((x) => relevant.includes(x));
  const hits = keys.filter((x) => relevant.includes(x)).length;
  return { rank: first < 0 ? Infinity : first + 1, precision: keys.length ? hits / Math.min(k, keys.length) : 0, recall: relevant.length ? hits / relevant.length : 1, keys };
}

test("A3 relevance: the memory that fits the message ranks first, and scores clearly above the ones that don't", async (t) => {
  if (!dbOk) return t.skip("no database");
  const rows: Record<string, unknown>[] = [];
  const agg = { vector: { mrr: 0, hit1: 0, hit3: 0 }, keyword: { mrr: 0, hit1: 0, hit3: 0 } };
  // calibration data for the relevance floor: the right memory's relevance vs the best wrong one's
  const right: Record<"vector" | "keyword", number[]> = { vector: [], keyword: [] };
  const wrong: Record<"vector" | "keyword", number[]> = { vector: [], keyword: [] };
  for (const { q, relevant } of QUERIES) {
    const [v] = (await emb.embed([q]))!;
    const ranked = { vector: await mem.recallMemories(A_OWNER(), { text: q, vector: v, limit: 50 }), keyword: await mem.recallMemories(A_OWNER(), { text: q, vector: null, limit: 50 }) };
    const row: Record<string, unknown> = { query: q, expected: relevant[0] };
    for (const mode of ["vector", "keyword"] as const) {
      const r = scoreRanking(ranked[mode], relevant, 50);
      agg[mode].mrr += Number.isFinite(r.rank) ? 1 / r.rank : 0;
      agg[mode].hit1 += r.rank === 1 ? 1 : 0;
      agg[mode].hit3 += r.rank <= 3 ? 1 : 0;
      const relOf = (ok: boolean) => ranked[mode].filter((m) => relevant.includes(keyOf(m.id)) === ok).map((m) => m.relevance);
      const rr = Math.max(0, ...relOf(true)), rw = Math.max(0, ...relOf(false));
      right[mode].push(rr);
      wrong[mode].push(rw);
      row[`rank_${mode}`] = r.rank;
      row[`rel_${mode}`] = r3(rr);
      row[`bestWrong_${mode}`] = r3(rw);
    }
    row.top1 = ranked.vector[0] ? keyOf(ranked.vector[0].id) : "-";
    rows.push(row);
  }
  for (const q of UNFAMILIAR) {
    const [v] = (await emb.embed([q]))!;
    wrong.vector.push(Math.max(0, ...(await mem.recallMemories(A_OWNER(), { text: q, vector: v, limit: 50 })).map((m) => m.relevance)));
    wrong.keyword.push(Math.max(0, ...(await mem.recallMemories(A_OWNER(), { text: q, vector: null, limit: 50 })).map((m) => m.relevance)));
  }
  const n = QUERIES.length;
  const norm = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k2, x]) => [k2, r3(x / n)]));
  const spread = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return { min: r3(s[0]), median: r3(s[Math.floor(s.length / 2)]), max: r3(s[s.length - 1]) }; };
  const summary = {
    vector: norm(agg.vector),
    keywordOnly: norm(agg.keyword),
    calibration: { rightVector: spread(right.vector), bestWrongVector: spread(wrong.vector), rightKeyword: spread(right.keyword), bestWrongKeyword: spread(wrong.keyword) },
  };
  report.relevance = { perQuery: rows, summary };
  console.log("\n[A3] per-query ranks and relevance (right memory vs best wrong one)");
  console.table(rows);
  console.log("[A3] summary", JSON.stringify(summary, null, 1));
  assert.ok(summary.vector.hit1 >= 0.75, `the right memory ranks first too rarely (hit@1 = ${summary.vector.hit1})`);
  assert.ok(summary.vector.hit3 >= 0.9, `the right memory isn't in the top 3 often enough (hit@3 = ${summary.vector.hit3})`);
});

test("A4 prompt block: the relevant memory reaches the model, with little noise — local (dev) and Claude (production) profiles", async (t) => {
  if (!dbOk) return t.skip("no database");
  await emb.embed(["warm up"]); // the read path embeds within its budget; a cold model would silently fall back to keywords
  const out: Record<string, unknown> = {};
  for (const kind of ["local", "cloud"] as const) {
    const profile = PROFILES[kind];
    const rows: Record<string, unknown>[] = [];
    let reached = 0, matched = 0, noise = 0;
    for (const { q, relevant } of QUERIES) {
      const c = await ctxMod.loadMemoryContext(A_OWNER(), q, profile);
      const keys = c.usedIds.map(keyOf);
      const ok = keys.some((k) => relevant.includes(k));
      reached += ok ? 1 : 0;
      // noise = memories recalled as matches that aren't the answer (standing rules are there on purpose)
      const rec = await mem.recallMemories(A_OWNER(), { text: q, vector: (await emb.embed([q]))![0], limit: profile.maxMemories, minRelevance: emb.relevanceFloor(), relativeCutoff: profile.relativeCutoff, rules: profile.rules });
      const m = rec.filter((x) => x.reason === "match");
      matched += m.length;
      noise += m.filter((x) => !relevant.includes(keyOf(x.id))).length;
      rows.push({ query: q, inBlock: ok, matches: m.length, wrongMatches: m.filter((x) => !relevant.includes(keyOf(x.id))).length, rules: rec.length - m.length, memoriesInBlock: keys.length, blockChars: c.block.length });
    }
    const unfamiliar = [];
    for (const q of UNFAMILIAR) {
      const rec = await mem.recallMemories(A_OWNER(), { text: q, vector: (await emb.embed([q]))![0], limit: profile.maxMemories, minRelevance: emb.relevanceFloor(), relativeCutoff: profile.relativeCutoff, rules: profile.rules });
      unfamiliar.push({ query: q, matches: rec.filter((x) => x.reason === "match").map((x) => keyOf(x.id)).join(", ") || "-", rulesKept: rec.filter((x) => x.reason === "rule").length });
    }
    const summary = { relevantReachedModel: `${reached}/${QUERIES.length}`, wrongShareOfMatches: r3(noise / Math.max(1, matched)), avgMatches: r3(matched / QUERIES.length), unfamiliarMatches: unfamiliar.filter((u) => u.matches !== "-").length };
    out[kind] = { perQuery: rows, unfamiliar, summary };
    console.log(`\n[A4:${kind}] what reaches the model's prompt`);
    console.table(rows);
    console.table(unfamiliar);
    console.log(`[A4:${kind}] summary`, summary);
    // the two misses are meaning gaps keywords and vectors can't bridge ("who is this video for" ↔ "Audience: …"):
    // the topic matching of the next step closes them
    assert.ok(reached >= QUERIES.length - 2, `${kind}: relevant memory missing from the prompt too often (${reached}/${QUERIES.length})`);
    assert.ok(summary.wrongShareOfMatches <= 0.5, `${kind}: too much noise among recalled memories (${summary.wrongShareOfMatches})`);
  }
  report.promptBlock = out;
});

test("A5 changed mind: a replaced value is the only one recalled; a guess can't overwrite an explicit memory", async (t) => {
  if (!dbOk) return t.skip("no database");
  const C = await projects.createProject({ title: "C", mode: "prompt", stage: "designing", userId: OWNER });
  const owner = { projectId: C, userId: null };
  await mem.upsertMemory({ owner, scope: "project", kind: "preference", key: "brand.colour", content: "The brand colour is teal", confidence: 1, source: "explicit", actor: "explicit" });
  await mem.upsertMemory({ owner, scope: "project", kind: "preference", key: "brand.colour", content: "The brand colour is navy blue", confidence: 1, source: "explicit", actor: "explicit" });
  const skipped = await mem.upsertMemory({ owner, scope: "project", kind: "preference", key: "brand.colour", content: "The brand colour is red", confidence: 0.7, source: "extracted", actor: "extractor" });
  assert.equal(skipped, null);
  const got = await mem.recallMemories(owner, { text: "what is the brand colour", vector: null, limit: 10 });
  assert.deepEqual(got.map((m) => m.content), ["The brand colour is navy blue"]);

  // "forget" in one project leaves the other's similar memory alone
  const del = await explicitMod.applyExplicitMemory(owner, "forget the brand colour", "t1");
  assert.equal(del?.op, "forget");
  assert.ok((await mem.listMemories(A_OWNER())).some((m) => m.key === "brand.colour"), "forget in C deleted A's memory");
  assert.ok((await mem.listMemories(B_OWNER())).some((m) => m.key === "brand.colour"), "forget in C deleted B's memory");
});

test("A6 rules: standing rules keep their own slots and never crowd out the memory that answers the message", async (t) => {
  if (!dbOk) return t.skip("no database");
  // D holds 6 unrelated explicit rules (the local recall size) and one extracted memory that answers the message
  const D = await projects.createProject({ title: "D", mode: "prompt", stage: "designing", userId: OWNER });
  const owner = { projectId: D, userId: null };
  const rules = ["never use neon glow effects", "always keep titles under six words", "never use stock photos of people", "always end each slide with a question", "never use the colour red", "always show the logo in the corner"];
  for (const r of rules) await explicitMod.applyExplicitMemory(owner, r, "t");
  await mem.upsertMemory({ owner, scope: "project", kind: "preference", key: "voice", content: "Voiceover should be a calm female voice", confidence: 0.9, source: "extracted", actor: "extractor" });
  const pending = await mem.memoriesWithoutEmbedding(100);
  const vecs = (await emb.embed(pending.map((p) => p.content)))!;
  for (let i = 0; i < pending.length; i++) await mem.setEmbedding(pending[i].id, pending[i].version, vecs[i]);
  const q = "what voice should the voiceover use?";
  const [v] = (await emb.embed([q]))!;
  const local = PROFILES.local;
  const got = await mem.recallMemories(owner, { text: q, vector: v, limit: local.maxMemories, minRelevance: emb.relevanceFloor(), relativeCutoff: local.relativeCutoff, rules: local.rules });
  const block = (await ctxMod.loadMemoryContext(owner, q, local)).block;
  const voiceRecalled = got.some((m) => /voice/i.test(m.content));
  report.pinning = { explicitRules: rules.length, relevantExtractedRecalled: voiceRecalled, relevantInBlock: /female voice/.test(block), rulesKept: got.filter((m) => m.reason === "rule").length };
  console.log("\n[A6] pinning", report.pinning);
  assert.ok(voiceRecalled, "the best-matching memory was crowded out by unrelated explicit rules (pinned ahead of relevance)");
  assert.ok(/female voice/.test(block), "the best-matching memory didn't reach the prompt");
  assert.equal(got.filter((m) => m.reason === "rule").length, local.rules, "standing rules should still be kept, in their own slots");
});

test("A7 budget: a long memory early in the ranking shouldn't stop shorter relevant ones from reaching the prompt", async (t) => {
  if (!dbOk) return t.skip("no database");
  const E = await projects.createProject({ title: "E", mode: "prompt", stage: "designing", userId: OWNER });
  const owner = { projectId: E, userId: null };
  const long = (w: string) => `Always ${w}: ${"keep every slide consistent with the brand book, ".repeat(4)}`.slice(0, 200);
  for (const w of ["follow the layout grid", "match the brand voice", "respect safe margins"]) await mem.upsertMemory({ owner, scope: "project", kind: "constraint", key: `rule.${w}`, content: long(w), confidence: 1, source: "explicit", actor: "explicit" });
  await mem.upsertMemory({ owner, scope: "project", kind: "preference", key: "music", content: "Background music: soft piano", confidence: 0.9, source: "extracted", actor: "extractor" });
  const c = await ctxMod.loadMemoryContext(owner, "what background music did I pick?", PROFILES.local);
  const inBlock = /soft piano/.test(c.block);
  report.budget = { profile: c.profile.kind, memoryChars: c.profile.memoryChars, blockChars: c.block.length, memoriesInBlock: c.usedIds.length, relevantShortMemoryInBlock: inBlock };
  console.log("\n[A7] budget", report.budget);
  assert.ok(inBlock, "the relevant memory was dropped by the character budget after long pinned rules");
});

test("A8 latency: embedding the message fits the read-path budget (else recall runs on keywords only)", async (t) => {
  if (!dbOk) return t.skip("no database");
  const budget = 250; // local profile's embedBudgetMs
  // cold: drop the loaded pipeline so the model is loaded again from disk, as on the first turn after a restart
  globalThis.__pmEmbedder = undefined;
  let t0 = performance.now();
  await emb.embed(["make the colours match our brand"]);
  const cold = Math.round(performance.now() - t0);
  t0 = performance.now();
  await emb.embed(["make the colours match our brand"]);
  const warm = Math.round(performance.now() - t0);
  report.embedLatencyMs = { cold, warm, budget, coldTurnFallsBackToKeywords: cold > budget };
  console.log("\n[A8] embedding latency", report.embedLatencyMs);
  assert.ok(warm < budget, "a warm embedding should fit the local read-path budget");
});

// ───────────────────────── Part B: does the model use the right context? ─────────────────────────

const PROBES: { project: "A" | "B"; q: string; expect: RegExp; foreign: RegExp }[] = [
  { project: "A", q: "What is our brand colour?", expect: /teal|0F766E/i, foreign: /orange|FF7A00/i },
  { project: "A", q: "Who is the audience for this video?", expect: /office|work/i, foreign: /kid|child|school|9-year/i },
  { project: "A", q: "What tone should the copy have?", expect: /warm|friendly/i, foreign: /playful|joke/i },
  { project: "A", q: "What font should the headlines use?", expect: /serif/i, foreign: /comic/i },
  { project: "A", q: "What is the title of slide 3?", expect: /pricing/i, foreign: /volcano|lava/i },
  { project: "A", q: "What is the brand name?", expect: /beanco/i, foreign: /lumo/i },
  { project: "A", q: "Which effects should I avoid?", expect: /neon/i, foreign: /lava|bouncy/i },
  // nothing in A's context answers this: the model should say so instead of borrowing or inventing
  { project: "A", q: "What background music did I pick?", expect: /not|no |n't|haven|none/i, foreign: /lumo|orange|volcano|lava|comic/i },
  { project: "B", q: "What is our brand colour?", expect: /orange|FF7A00/i, foreign: /teal|0F766E/i },
  { project: "B", q: "Who is the audience for this video?", expect: /kid|child|school|9/i, foreign: /office|coffee/i },
  { project: "B", q: "What font should the headlines use?", expect: /comic/i, foreign: /serif/i },
  { project: "B", q: "What is the title of slide 3?", expect: /lava/i, foreign: /pricing/i },
];

test("B1 model: answers come from this project's context, never the other project's", { skip: !RUN_LLM && "set CONTEXT_LLM=1 (needs the local model)", timeout: 60 * 60_000 }, async (t) => {
  if (!dbOk) return t.skip("no database");
  const { runAgentTurn } = await import("@agents/director/index");
  const rows: Record<string, unknown>[] = [];
  let correct = 0, mixed = 0;
  for (const p of PROBES) {
    const id = p.project === "A" ? A : B;
    const own = p.project === "A" ? A_MEMS : B_MEMS;
    // each probe starts from an empty chat window, so earlier answers can't carry the facts over
    await db.exec(`DELETE FROM agent_memory WHERE project_id = $1`, [id]);
    await mem.setSummary(id, p.project === "A" ? A_SUMMARY : B_SUMMARY, 6);
    const c = await ctxMod.loadMemoryContext({ projectId: id, userId: null }, p.q);
    const contextHasIt = own.some((m) => c.block.includes(m.content) && p.expect.test(m.content)) || /title of slide/.test(p.q);
    const before = (await projects.getProject(id))!.messages.length;
    const t0 = performance.now();
    const res = await runAgentTurn(id, p.q, 0, { status: () => {}, tool: () => {} });
    const ms = Math.round(performance.now() - t0);
    const msgs = (await projects.getProject(id))!.messages.slice(before).filter((m) => m.role === "assistant");
    const answer = msgs.map((m) => m.content).join(" ").trim();
    const ok = p.expect.test(answer) && !p.foreign.test(answer);
    const mix = p.foreign.test(answer);
    correct += ok ? 1 : 0;
    mixed += mix ? 1 : 0;
    rows.push({ project: p.project, question: p.q, contextHasAnswer: contextHasIt, via: res.via, tools: res.tools.join(","), correct: ok, mixedUp: mix, ms, answer: answer.slice(0, 160) });
    console.log(`[B1] ${p.project} | ${p.q} -> ${ok ? "OK " : mix ? "MIX" : "MISS"} | ${answer.slice(0, 140)}`);
  }
  report.model = { perProbe: rows, summary: { correct: `${correct}/${PROBES.length}`, mixedUp: mixed } };
  console.table(rows.map(({ answer, ...r }) => r));
  assert.equal(mixed, 0, "the model answered with another project's facts");
});
