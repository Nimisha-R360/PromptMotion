import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { CancelledError } from "@agents/cancel";
import { moodLook } from "@agents/flow/shot-rules";
import { structured } from "@agents/gateway";
import { dataBlock, neutralise, sanitize } from "@agents/injection";
import { assertSafe } from "@agents/moderation";
import { promptTag } from "@agents/prompts";
import { STYLE_BIBLE } from "@agents/prompts/library";
import type { StyleBible } from "@agents/services/compiler";
import { exec, one } from "@backend/lib/db";
import type { Project } from "@backend/lib/types";

/**
 * Style bible (video service · planner, project memory): the video's ONE visual style — look, palette, lighting,
 * lens, grade, era — and its story world (the place and recurring elements every scene shares) — written once per request and stored as project data (project_style). The compiler adds it
 * verbatim to every shot, so the generated images and clips read as one film. A new outline (different request or
 * mood) writes a new one. Without a model (offline, limit reached, invalid twice) a rule-based bible from the mood is
 * used, so generation never waits on it.
 */

const text = (max: number) => z.string().transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max));
const SCHEMA = z.object({
  look: text(160),
  palette: z.array(text(30)).transform((a) => a.filter(Boolean).slice(0, 5)),
  lighting: text(120),
  lens: text(100),
  grade: text(100),
  era: text(60),
  avoid: z.array(text(60)).transform((a) => a.filter(Boolean).slice(0, 4)),
  world: z.string().optional().transform((s) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 300)),
});

const MOOD_PALETTE: Record<string, string[]> = {
  energetic: ["vivid orange", "electric blue", "bright white"],
  calm: ["soft sage", "warm sand", "pale sky blue"],
  playful: ["sunny yellow", "candy pink", "turquoise"],
  elegant: ["champagne gold", "ivory", "deep charcoal"],
  techy: ["cool blue", "violet", "graphite"],
  bold: ["crimson", "jet black", "pure white"],
};

export function ruleBible(mood: string): StyleBible {
  return {
    look: `${moodLook(mood)}, cinematic`,
    palette: MOOD_PALETTE[mood] ?? ["natural tones"],
    lighting: "",
    lens: "35mm lens, natural perspective",
    grade: "one consistent colour grade",
    era: "",
    avoid: [],
    world: "",
  };
}

const basisOf = (p: Project) => createHash("sha1").update(`${p.prompt}␟${p.mood}␟${p.title}`).digest("hex");

export interface StoredBible {
  bible: StyleBible;
  promptVersion: string;
  source: "llm" | "rule";
}

/** The project's style bible: the stored one when it still fits the request, else a new one (saved). */
export async function ensureStyleBible(project: Project): Promise<StoredBible> {
  const basis = basisOf(project);
  const row = await one<{ bible: StyleBible; prompt_version: string; source: "llm" | "rule"; source_hash: string }>(
    `SELECT bible, prompt_version, source, source_hash FROM project_style WHERE project_id = $1`,
    [project.id],
  );
  // a rule-based bible is replaced as soon as a model can write the real one (and one from before the story world, too)
  if (row && row.source_hash === basis && row.source === "llm" && row.bible.world !== undefined) return { bible: row.bible, promptVersion: row.prompt_version, source: row.source };

  let out: StoredBible;
  try {
    const scenes = project.slides.slice(0, 12).map((s, i) => `${i + 1}. ${neutralise(s.brief.title).slice(0, 80)}${s.brief.goal ? ` — ${neutralise(s.brief.goal).slice(0, 100)}` : ""}`);
    const res = await structured({
      prompt: STYLE_BIBLE,
      user: [
        dataBlock("VIDEO REQUEST", sanitize(project.prompt)),
        `Video title: ${neutralise(project.title).slice(0, 120)}`,
        `Mood: ${project.mood}.${project.options.audience ? ` Audience: ${neutralise(String(project.options.audience)).slice(0, 60)}.` : ""}`,
        scenes.length ? `Scenes:\n${scenes.join("\n")}` : "",
        `Return the style bible as JSON.`,
      ]
        .filter(Boolean)
        .join("\n"),
      schema: SCHEMA,
      maxTokens: 520,
      temperature: 0.5,
      purpose: "design",
      agent: "style-bible",
    });
    // the bible goes into every media prompt: checked once here (the gateway checks each compiled prompt too)
    await assertSafe([res.value.look, ...res.value.palette, res.value.lighting, res.value.lens, res.value.grade, res.value.era, res.value.world].join("\n"), "request");
    out = { bible: res.value, promptVersion: res.promptVersion, source: "llm" };
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    console.warn("[style-bible] model unavailable, using the rule-based style:", (e as Error).message);
    if (row && row.source_hash === basis && row.bible.world !== undefined) return { bible: row.bible, promptVersion: row.prompt_version, source: row.source };
    out = { bible: ruleBible(project.mood), promptVersion: `${promptTag(STYLE_BIBLE)}+rule`, source: "rule" };
  }
  await exec(
    `INSERT INTO project_style (project_id, bible, source, source_hash, prompt_version) VALUES ($1, $2::jsonb, $3, $4, $5)
     ON CONFLICT (project_id) DO UPDATE SET bible = excluded.bible, source = excluded.source, source_hash = excluded.source_hash,
       prompt_version = excluded.prompt_version, updated_at = now()`,
    [project.id, JSON.stringify(out.bible), out.source, basis, out.promptVersion],
  );
  return out;
}

/** The stored bible, without writing one (endplay). */
export async function storedStyleBible(projectId: string): Promise<StoredBible | null> {
  const row = await one<{ bible: StyleBible; prompt_version: string; source: "llm" | "rule" }>(`SELECT bible, prompt_version, source FROM project_style WHERE project_id = $1`, [projectId]);
  return row ? { bible: row.bible, promptVersion: row.prompt_version, source: row.source } : null;
}
