import "server-only";
import { randomInt } from "node:crypto";
import fs from "node:fs";
import { nanoid } from "nanoid";
import { z } from "zod";
import { ActionError } from "@agents/actions-error";
import { CancelledError, throwIfCancelled, withCancel } from "@agents/cancel";
import { structured } from "@agents/gateway";
import type { AspectRatio } from "@agents/generators/common";
import { dataBlock, neutralise, sanitize } from "@agents/injection";
import { assertSafe } from "@agents/moderation";
import { promptTag } from "@agents/prompts";
import { CHARACTER_SPEC } from "@agents/prompts/library";
import { compilePortrait, type CharacterSpec } from "@agents/services/compiler";
import { withLease } from "@agents/services/lease";
import { checksFor, runImageAgent, TakeRejectedError } from "@agents/subagents";
import { withUsage } from "@agents/usage";
import { agentMediaModel } from "@agents/agent-models";
import { CharacterError, createCharacter, deleteCharacter, MAX_DESCRIPTION, MAX_NAME, referencePng } from "@backend/lib/characters";
import { addVersion, deleteTake, ensureLatestVersion, getTake, ownedCharacter, pruneTakes, publicTake, publicVersion, saveTake } from "@backend/lib/character-versions";
import { DEFAULT_MEDIA_MODELS } from "@backend/lib/media-models";

/**
 * Character service (agent-service.png): make_prompt → image agent → critic (portrait) → the user picks → saved as a
 * new version. Least privilege: it uses only the structured LLM call for its own prompt and the image agent — no
 * project, slide or video tools.
 *
 *   1. the user's description is moderated and cleaned of injected instructions
 *   2. make_prompt: the LLM designs a structured CharacterSpec with a fixed identity block (rule-based without a model)
 *   3. the compiler builds the portrait prompt for the chosen image model (framing from the format)
 *   4. the image agent makes `count` takes with different seeds; the critic's portrait profile checks each
 *      (file, content safety, no text, exactly one character)
 *   5. takes wait for the user's pick for a day; picking one creates the character (or a new version of it)
 *
 * One generation per user at a time (a lease across instances); closing the request stops it (no credit wasted).
 */

export const CHARACTER_FORMATS = ["portrait", "half-body", "full-body", "sheet"] as const;
export type CharacterFormat = (typeof CHARACTER_FORMATS)[number];

const ASPECT: Record<CharacterFormat, AspectRatio> = { portrait: "3:4", "half-body": "3:4", "full-body": "9:16", sheet: "16:9" };
const MAX_TAKES = 4;
const LEASE_MS = 15 * 60_000;

const text = (max: number) => z.string().transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max));
const SPEC = z.object({ name: text(MAX_NAME), identity: text(MAX_DESCRIPTION), pose: text(200), background: text(160), style: text(120) });

/** Theme hints from the New character page's presets (the page fills the prompt; this only nudges the style). */
const THEME_STYLE: Record<string, string> = {
  eccentric: "playful, quirky character design",
  professional: "clean, polished, photoreal",
  wildcard: "surprising, bold character design",
  familiar: "warm, relatable, everyday look",
  wicked: "dark, villainous character design (no gore)",
  fantastical: "fantasy character design, rich detail",
};

export interface GenerateCharacterInput {
  prompt: string;
  format: CharacterFormat;
  theme?: string;
  model?: string;
  /** takes to make (1–4, default 2) */
  count?: number;
  /** a new look for this existing character (keeps its name; picking makes a new version) */
  characterId?: string;
  /** the name to use */
  name?: string;
}

export interface CharacterHooks {
  /** a status line for the user */
  status: (text: string) => void;
  /** step 1 is done: the prompt the agent wrote (shown before the image is ready) */
  prompt?: (written: { spec: CharacterSpec; prompt: string; promptVersion: string; via: "llm" | "rule" }) => void;
}

function ruleSpec(input: GenerateCharacterInput, base?: { name: string; identity: string }): CharacterSpec {
  const described = neutralise(sanitize(input.prompt)).split(/\s+/).slice(0, 90).join(" ");
  return {
    name: (input.name?.trim() || base?.name || "New character").slice(0, MAX_NAME),
    identity: (base ? `${base.identity} ${described}` : described).slice(0, MAX_DESCRIPTION),
    pose: input.format === "sheet" ? "neutral standing pose" : "relaxed, friendly expression",
    background: "plain light grey studio backdrop",
    style: (input.theme && THEME_STYLE[input.theme]) || "high-quality digital illustration",
  };
}

async function makePrompt(input: GenerateCharacterInput, base?: { name: string; identity: string }): Promise<{ spec: CharacterSpec; promptVersion: string; via: "llm" | "rule" }> {
  try {
    const res = await structured({
      prompt: CHARACTER_SPEC,
      user: [
        dataBlock("CHARACTER DESCRIPTION", sanitize(input.prompt)),
        input.name?.trim() ? `Name: ${neutralise(input.name).slice(0, MAX_NAME)}` : "",
        base ? `This is a NEW LOOK for the existing character "${neutralise(base.name)}". Their current look: ${neutralise(base.identity)}. Keep what the description doesn't change.` : "",
        input.theme && THEME_STYLE[input.theme] ? `Theme: ${THEME_STYLE[input.theme]}.` : "",
        `Reference image format: ${input.format}.`,
        `Return the character spec as JSON.`,
      ]
        .filter(Boolean)
        .join("\n"),
      schema: SPEC,
      maxTokens: 500,
      temperature: 0.8,
      purpose: "design",
      agent: "character-designer",
    });
    if (res.value.identity.split(" ").length >= 8) {
      const name = (input.name?.trim() || base?.name || res.value.name || "New character").slice(0, MAX_NAME);
      return { spec: { ...res.value, name }, promptVersion: res.promptVersion, via: "llm" };
    }
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    console.warn("[character] make_prompt failed, using the rule-based spec:", (e as Error).message);
  }
  return { spec: ruleSpec(input, base), promptVersion: `${promptTag(CHARACTER_SPEC)}+rule`, via: "rule" };
}

export async function generateCharacterTakes(userId: string, input: GenerateCharacterInput, hooks: CharacterHooks, signal?: AbortSignal) {
  const progress = hooks.status;
  const count = Math.max(1, Math.min(MAX_TAKES, Math.round(input.count ?? 2)));
  if (!input.prompt?.trim()) throw new ActionError("Describe the character first.");
  if (!CHARACTER_FORMATS.includes(input.format)) throw new ActionError("Unknown format.");
  // the user's own words first: a harmful request is refused before anything runs
  await assertSafe(`${input.name ?? ""}\n${input.prompt}`, "request");

  const run = async () => {
    void pruneTakes().catch(() => {});
    let base: { name: string; identity: string } | undefined;
    if (input.characterId) {
      const c = await ownedCharacter(userId, input.characterId);
      if (!c) throw new CharacterError(404, "not_found", "Character not found");
      base = { name: c.name, identity: (await ensureLatestVersion(userId, c.id)).identity };
    }
    progress(input.theme && THEME_STYLE[input.theme] ? "Writing the prompt from the theme…" : "Writing the prompt from your description…");
    const { spec, promptVersion, via } = await makePrompt(input, base);
    // the identity block goes into every future shot with this character: checked once here
    await assertSafe(`${spec.name}\n${spec.identity}\n${spec.pose}\n${spec.style}`, "request");
    throwIfCancelled();

    // the user's pick, else the admin's default for the image agent, else the app default
    const model = input.model || (await agentMediaModel("image").catch(() => null)) || DEFAULT_MEDIA_MODELS.image;
    const compiled = compilePortrait({ spec, format: input.format, model });
    hooks.prompt?.({ spec, prompt: compiled.prompt, promptVersion, via });
    // the sheet shows the character several times: "single-subject" would reject every good one
    const checks = input.format === "sheet" ? checksFor("scene") : checksFor("portrait");
    const seed = randomInt(1, 2_000_000_000);
    const batchId = nanoid(12);
    let finished = 0;
    progress(`Generating ${count} take${count > 1 ? "s" : ""}…`);
    const results = await Promise.allSettled(
      Array.from({ length: count }, async (_, i) => {
        const take = await runImageAgent(
          { prompt: compiled.prompt, negativePrompt: compiled.negativePrompt, model, aspect: ASPECT[input.format], seed: seed + i * 7919, checks, maxAttempts: 2 },
          {
            onAttempt: (a) => a.attempt > 1 && progress(`Take ${i + 1}: retrying (${a.retryReason})…`),
          },
        );
        throwIfCancelled();
        const png = await referencePng(take.data, take.mime);
        const saved = await saveTake({ userId, characterId: input.characterId ?? null, batchId, identity: spec.identity, spec: { ...spec }, name: spec.name, prompt: compiled.prompt, promptVersion, model: take.model, seed: take.seed ?? null, png });
        progress(`${++finished} of ${count} take${count > 1 ? "s" : ""} ready…`);
        return saved;
      }),
    );
    const takes = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    if (!takes.length) {
      const first = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!.reason;
      if (first instanceof TakeRejectedError) throw new ActionError(`No usable picture: ${first.reason}. Try describing the character differently.`);
      throw first;
    }
    const failed = results.filter((r) => r.status === "rejected").length;
    return { batchId, spec, prompt: compiled.prompt, promptVersion, via, takes: takes.map(publicTake), failed };
  };

  return withLease(`character-gen:${userId}`, LEASE_MS, "A character is already being generated: wait for it to finish.", () =>
    withUsage({ userId, service: "character", agent: "image" }, () => (signal ? withCancel(signal, run) : run())),
  );
}

/**
 * The user picks a take: a new character (named `name`, else the spec's name), or — for takes made as a new look of
 * an existing character — that character's next version. The other takes stay available until they expire.
 */
export async function pickCharacterTake(userId: string, takeId: string, opts: { name?: string } = {}) {
  const take = await getTake(userId, takeId);
  if (!take) throw new CharacterError(404, "not_found", "That take has expired or doesn't exist: generate again.");
  if (opts.name) await assertSafe(opts.name, "request");
  const png = await fs.promises.readFile(take.file);
  const look = { identity: take.identity, spec: take.spec, png, model: take.model, seed: take.seed, prompt: take.prompt, promptVersion: take.promptVersion };
  let characterId = take.characterId;
  let version;
  if (characterId) version = await addVersion(userId, characterId, look);
  else {
    const created = await createCharacter(userId, { name: opts.name?.trim() || take.name, description: take.identity });
    characterId = created.id;
    try {
      version = await addVersion(userId, characterId, look, { baseline: false });
    } catch (e) {
      // no half-made character without its picture
      await deleteCharacter(userId, characterId).catch(() => {});
      throw e;
    }
  }
  await deleteTake(take.id);
  return { characterId, version: publicVersion(version) };
}
