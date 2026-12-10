import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { CancelledError } from "@agents/cancel";
import { structured } from "@agents/gateway";
import type { MediaKind } from "@agents/generators/common";
import { dataBlock, neutralise, sanitize } from "@agents/injection";
import { llmTarget } from "@agents/agent-models";
import { promptTag } from "@agents/prompts";
import { SHOT_SPEC } from "@agents/prompts/library";
import type { CastMember, ShotSpec, StyleBible } from "@agents/services/compiler";
import { exec, query } from "@backend/lib/db";
import type { Project, Slide } from "@backend/lib/types";

/**
 * Shot writer (video service): one structured ShotSpec per scene. The final model prompt is compiled from it
 * (agents/services/compiler.ts), never written by the LLM.
 *
 *  - Cloud models write the specs of every scene still missing one in a single call (continuity for free, one
 *    cached prompt instead of N). The local 3B model writes one scene per call (a long batch is too slow on CPU).
 *  - A user's description or feedback rewrites only that scene, from its previous spec.
 *  - Specs are stored per slide and media kind (scene_shots) with the scene text they were written for: when the
 *    scene's words change, its spec is written again.
 *  - Without a model, a rule-based spec from the scene's words is used (the video never waits on the LLM).
 */

const text = (max: number) => z.string().transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max));
const list = (max: number, n: number) => z.array(text(max)).transform((a) => a.filter(Boolean).slice(0, n));
const SPEC = z.object({
  subject: text(200),
  action: text(240),
  setting: text(240),
  composition: text(120),
  camera: text(120),
  lighting: text(160),
  mood: text(60),
  cast: list(80, 3),
  avoid: list(80, 3),
});
const BATCH = z.object({ shots: z.array(SPEC.extend({ scene: z.number().int() })) });

export interface WrittenSpec {
  spec: ShotSpec;
  source: "llm" | "rule";
  promptVersion: string;
}

export interface SpecContext {
  bible: StyleBible;
  cast: CastMember[];
  /** feedback from similar shots the user rejected before */
  avoid: string[];
}

/** The scene's words a spec is written from: a change here means the stored spec is stale. */
const basisOf = (p: Project, s: Slide) =>
  createHash("sha1")
    .update([s.spec?.title ?? s.brief.title, s.brief.goal, s.spec?.subtitle, (s.spec?.bullets ?? []).join("|"), p.mood].join("␟"))
    .digest("hex");

const role = (index: number, total: number) =>
  index === 0 ? "opening: a wide establishing shot" : index === total - 1 ? "closing: a calm, memorable final image" : "middle: vary the framing from the previous scene";

function sceneLines(p: Project, index: number): string {
  const s = p.slides[index];
  return [
    `Scene ${index + 1} of ${p.slides.length} (${role(index, p.slides.length)}): "${neutralise(s.spec?.title ?? s.brief.title).slice(0, 120)}"`,
    s.brief.goal ? `  communicates: ${neutralise(s.brief.goal).slice(0, 200)}` : "",
    s.spec?.subtitle ? `  subtitle: ${neutralise(s.spec.subtitle).slice(0, 160)}` : "",
    s.spec?.bullets?.length ? `  points: ${neutralise(s.spec.bullets.slice(0, 4).join("; ")).slice(0, 240)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The whole story, scene by scene (titles only): every shot is written knowing where its scene sits in the story. */
function storyLine(p: Project): string {
  const scenes = p.slides.slice(0, 16).map((s, i) => `${i + 1}. ${neutralise(s.spec?.title ?? s.brief.title).slice(0, 70)}`);
  return scenes.length > 1 ? `THE STORY, scene by scene:\n${scenes.join("\n")}` : "";
}

/** Per-call context (after the cached static prompt): the style, the story world, the cast's handles, what to avoid. */
function dynamicPart(ctx: SpecContext, kind: MediaKind): string {
  return [
    kind === "video"
      ? `This shot becomes a VIDEO clip: put a real camera move in "camera" (never "static") and the movement in "action".`
      : `This shot becomes a STILL image: "camera" is "static".`,
    `STYLE BIBLE (added by the compiler, don't restate it): ${ctx.bible.look}; palette ${ctx.bible.palette.join(", ")}.`,
    ctx.bible.world ? `STORY WORLD (every scene happens here; keep it recognisably the same place, and let it change as the story moves on): ${ctx.bible.world}` : "",
    ctx.cast.length ? `CAST (use only these handles, never describe their looks): ${ctx.cast.map((c) => c.handle).join(", ")}` : "CAST: none (no named characters).",
    ctx.avoid.length ? `THE USER REJECTED SIMILAR SHOTS BEFORE, because: ${ctx.avoid.map((a) => neutralise(a).slice(0, 160)).join(" | ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const knownCast = (spec: ShotSpec, ctx: SpecContext): ShotSpec => {
  const handles = new Map(ctx.cast.map((c) => [c.handle.toLowerCase().replace(/^@/, ""), c.handle]));
  return { ...spec, cast: [...new Set(spec.cast.map((h) => handles.get(h.toLowerCase().replace(/^@/, ""))).filter((h): h is string => !!h))] };
};

/** The deterministic spec (no model): the scene's words, its role in the film and the media kind. */
export function ruleSpec(p: Project, index: number, kind: MediaKind, ctx: SpecContext, opts: { description?: string; feedback?: string } = {}): ShotSpec {
  const s = p.slides[index];
  const subject = sanitize(opts.description) || [s.spec?.title ?? s.brief.title, s.brief.goal].filter(Boolean).join(", ");
  const total = p.slides.length;
  const composition = index === 0 ? "wide establishing shot" : index === total - 1 ? "calm wide closing shot" : index % 2 ? "medium shot" : "close-up";
  const mentioned = ctx.cast.filter((c) => new RegExp(`@${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu").test(`${p.prompt} ${subject}`));
  return {
    subject: neutralise(subject).slice(0, 200),
    // without a model the user's feedback can only be passed on as words
    action: neutralise(sanitize(opts.feedback)).slice(0, 200),
    setting: neutralise(ctx.bible.world ?? "").slice(0, 240),
    composition,
    camera: kind === "video" ? "slow camera push in, smooth motion" : "static",
    lighting: "",
    mood: p.mood,
    cast: mentioned.map((c) => c.handle),
    avoid: [],
  };
}

const isLlmProblem = (e: unknown) => !(e instanceof CancelledError);

/** Write the specs of several scenes (one batched call on a cloud model, one call per scene locally). */
async function writeMany(p: Project, indices: number[], kind: MediaKind, ctx: SpecContext): Promise<Map<number, WrittenSpec>> {
  const out = new Map<number, WrittenSpec>();
  const request = dataBlock("VIDEO REQUEST", sanitize(p.prompt));
  if (indices.length > 1) {
    try {
      const res = await structured({
        prompt: SHOT_SPEC,
        dynamic: dynamicPart(ctx, kind),
        user: [request, storyLine(p), `Write one shot spec for each of these scenes (use the scene number):`, ...indices.map((i) => sceneLines(p, i)), `Return {"shots":[...]}.`].join("\n"),
        schema: BATCH,
        maxTokens: Math.min(6000, 220 * indices.length + 200),
        temperature: 0.6,
        purpose: "design",
        agent: "shot-writer",
      });
      for (const shot of res.value.shots) {
        const i = shot.scene - 1;
        if (!indices.includes(i) || out.has(i)) continue;
        const { scene: _, ...spec } = shot;
        out.set(i, { spec: knownCast(spec, ctx), source: "llm", promptVersion: res.promptVersion });
      }
    } catch (e) {
      if (!isLlmProblem(e)) throw e;
      console.warn("[shot-spec] batch failed, writing scenes one by one:", (e as Error).message);
    }
  }
  for (const i of indices) if (!out.has(i)) out.set(i, await writeOne(p, i, kind, ctx, {}, request));
  return out;
}

async function writeOne(
  p: Project,
  index: number,
  kind: MediaKind,
  ctx: SpecContext,
  opts: { description?: string; feedback?: string; previous?: ShotSpec },
  request = dataBlock("VIDEO REQUEST", sanitize(p.prompt)),
): Promise<WrittenSpec> {
  const prev = index > 0 ? p.slides[index - 1] : null;
  try {
    const res = await structured({
      prompt: SHOT_SPEC,
      dynamic: dynamicPart(ctx, kind),
      user: [
        request,
        storyLine(p),
        sceneLines(p, index),
        prev ? `Previous scene: "${neutralise(prev.spec?.title ?? prev.brief.title).slice(0, 120)}"` : "",
        opts.description ? dataBlock("WHAT THE USER WANTS TO SEE", opts.description) : "",
        opts.previous ? `Previous spec of this scene (the user asked for changes): ${JSON.stringify(opts.previous)}` : "",
        opts.feedback ? dataBlock("USER FEEDBACK ON THE PREVIOUS SHOT", opts.feedback) : "",
        `Return the shot spec as JSON.`,
      ]
        .filter(Boolean)
        .join("\n"),
      schema: SPEC,
      maxTokens: 320,
      temperature: 0.7,
      purpose: "design",
      agent: "shot-writer",
    });
    if (res.value.subject) return { spec: knownCast(res.value, ctx), source: "llm", promptVersion: res.promptVersion };
  } catch (e) {
    if (!isLlmProblem(e)) throw e;
    console.warn(`[shot-spec] scene ${index + 1}: model failed, using the rule-based spec:`, (e as Error).message);
  }
  return { spec: ruleSpec(p, index, kind, ctx, opts), source: "rule", promptVersion: `${promptTag(SHOT_SPEC)}+rule` };
}

async function save(p: Project, index: number, kind: MediaKind, w: WrittenSpec) {
  const s = p.slides[index];
  await exec(
    `INSERT INTO scene_shots (project_id, slide_id, kind, spec, source, prompt_version) VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT (slide_id, kind) DO UPDATE SET spec = excluded.spec, source = excluded.source, prompt_version = excluded.prompt_version, updated_at = now()`,
    [p.id, s.id, kind, JSON.stringify({ spec: w.spec, basis: basisOf(p, s) }), w.source, w.promptVersion],
  );
}

/**
 * The spec for scene `index`: rewritten from the user's description / feedback when given, else the stored one when
 * it is still current, else written now — together with every other scene of the video that has none yet.
 */
export async function sceneSpec(
  p: Project,
  index: number,
  kind: MediaKind,
  ctx: SpecContext,
  opts: { description?: string; feedback?: string } = {},
): Promise<WrittenSpec> {
  const rows = await query<{ slide_id: number; spec: { spec: ShotSpec; basis: string }; source: "llm" | "rule"; prompt_version: string }>(
    `SELECT slide_id, spec, source, prompt_version FROM scene_shots WHERE project_id = $1 AND kind = $2`,
    [p.id, kind],
  );
  const stored = new Map(rows.map((r) => [Number(r.slide_id), r]));
  const current = (i: number) => {
    const r = stored.get(p.slides[i].id);
    return r && r.spec.basis === basisOf(p, p.slides[i]) && r.source === "llm" ? r : null;
  };
  const self = current(index);

  if (opts.description || opts.feedback) {
    const w = await writeOne(p, index, kind, ctx, { ...opts, previous: self?.spec.spec });
    await save(p, index, kind, w);
    return w;
  }
  if (self) return { spec: knownCast(self.spec.spec, ctx), source: self.source, promptVersion: self.prompt_version };

  // on a cloud model: this scene + every other scene still missing a current spec, in one call (at most 16);
  // the local model writes only the scene asked for
  const batch = !!(await llmTarget("shot-writer").catch(() => null));
  const missing = batch ? [index, ...p.slides.map((_, i) => i).filter((i) => i !== index && !current(i))].slice(0, 16) : [index];
  const written = await writeMany(p, missing, kind, ctx);
  for (const [i, w] of written) await save(p, i, kind, w);
  return written.get(index)!;
}
