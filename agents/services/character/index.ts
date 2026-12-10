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
import { CHARACTER_THEMES, flowPrompt, nextConcept } from "@agents/services/character/themes";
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
/**
 * What the character designer fills in: the look feature by feature (as Google Flow's prompts describe a character), so
 * even a small model writes concrete, physical detail; the identity block is put together from the parts.
 */
const SPEC = z.object({
  name: text(MAX_NAME),
  who: text(160),
  face: text(400),
  hair: text(240),
  outfit: text(400),
  signature: text(200).optional().default(""),
  expression: text(160),
  background: text(160),
  style: text(120),
});

/** a real first name the model gave (not "a_old_inventor" or "an inventor") */
const NAME_RE = /^[A-Z][\p{L}'’-]+(?: [A-Z][\p{L}'’-]+)?$/u;
/** a pose that leaves the head-and-shoulders reference (sitting, furniture, props in hand) */
const OFF_POSE = /\b(sit|sits|sitting|seated|chair|desk|table|bench|hold|holds|holding|hand|hands|lean|leans|leaning|walk|walking|cluttered)\b/i;

/** cut at a word boundary (a comma when there is one near the end), never mid-word */
function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const comma = cut.lastIndexOf(", ");
  return (comma > max * 0.6 ? cut.slice(0, comma) : cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))).replace(/[.;,\s]+$/, "");
}

/** one sentence, capitalised, ending in a full stop */
const asSentence = (s: string) => {
  const t = plain(s).replace(/[.;,\s]+$/, "");
  return t ? `${t[0].toUpperCase()}${t.slice(1)}.` : "";
};

/**
 * The identity block from the designer's parts: "a … man in his 60s with a lean build. A broad, squared jaw …. A
 * towering cloud of wiry hair …. He wears a coarse tweed waistcoat …". Fits MAX_DESCRIPTION: the parts that matter
 * least for a likeness shrink first (signature only when the outfit already carries the concept's items).
 */
function composeIdentity(v: z.infer<typeof SPEC>): string {
  let who = plain(v.who).replace(/[.;,\s]+$/, "");
  if (who && !/^(a|an)\s/i.test(who)) who = `${/^[aeiou]/i.test(who) ? "an" : "a"} ${who}`;
  else if (who) who = who[0].toLowerCase() + who.slice(1);
  const parts = { face: plain(v.face), hair: plain(v.hair), outfit: plain(v.outfit), signature: plain(v.signature ?? "") };
  const budget: Record<keyof typeof parts, number> = { face: 400, hair: 240, outfit: 400, signature: 200 };
  const build = () => {
    const rest = (Object.keys(budget) as (keyof typeof parts)[]).map((k) => asSentence(clip(parts[k], budget[k]))).filter(Boolean);
    return [who ? `${who}.` : "", ...rest].filter(Boolean).join(" ");
  };
  // shrink the longest part a little at a time until the whole block fits
  let out = build();
  for (let i = 0; out.length > MAX_DESCRIPTION - 1 && i < 40; i++) {
    const k = (Object.keys(budget) as (keyof typeof parts)[]).reduce((a, b) => (Math.min(parts[a].length, budget[a]) >= Math.min(parts[b].length, budget[b]) ? a : b));
    budget[k] = Math.max(40, Math.min(parts[k].length, budget[k]) - 30);
    out = build();
  }
  return out.slice(0, MAX_DESCRIPTION);
}

/** the New character page's template (look, sample character and concepts), if `id` is one */
const themeOf = (id?: string) => (id && Object.hasOwn(CHARACTER_THEMES, id) ? CHARACTER_THEMES[id] : undefined);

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
  /** `prompt` is the image prompt the user read (and maybe edited) after writeCharacterPrompt: sent to the image model as it is */
  approved?: boolean;
  /** template clicks: names already made from this template, so the agent designs a different character */
  avoid?: string[];
}

export interface CharacterHooks {
  /** a status line for the user */
  status: (text: string) => void;
  /** step 1 is done: the prompt the agent wrote (shown before the image is ready) */
  prompt?: (written: { spec: CharacterSpec; prompt: string; promptVersion: string; via: "llm" | "rule" | "user" }) => void;
}

/** Plain words: a small model sometimes wraps its answer in HTML or markdown, which would end up in the image prompt. */
const plain = (text: string) =>
  text
    .replace(/<[^>]*>/g, " ")
    .replace(/[*_`#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The look as the compiler wants it: a look cut at the length limit ends at its last whole sentence (not mid-word), and
 * the trailing full stop goes (the compiler adds its own).
 */
function tidyIdentity(identity: string): string {
  let out = identity.trim();
  if (out.length >= MAX_DESCRIPTION - 1) {
    const end = out.lastIndexOf(". ");
    if (end > MAX_DESCRIPTION / 3) out = out.slice(0, end);
  }
  return out.replace(/[.;,\s]+$/, "");
}

/** names for characters the rules make (no model) */
const NAMES = ["Juno", "Ravi", "Odette", "Kenji", "Mara", "Tobias", "Ines", "Kwame", "Lior", "Saoirse", "Mateo", "Yara", "Bram", "Noor", "Pip", "Selene"];

function ruleSpec(input: GenerateCharacterInput, base?: { name: string; identity: string }, concept?: string): CharacterSpec {
  const theme = themeOf(input.theme);
  const described = neutralise(sanitize(input.prompt)).split(/\s+/).slice(0, 90).join(" ").trim() || concept || "an original, distinctive character with a clear signature outfit and colours";
  return {
    name: (input.name?.trim() || base?.name || (concept ? NAMES[randomInt(NAMES.length)] : "New character")).slice(0, MAX_NAME),
    identity: (base ? `${base.identity} ${described}` : described).slice(0, MAX_DESCRIPTION),
    pose: input.format === "sheet" ? "neutral standing pose" : theme?.sample.pose || "relaxed, natural expression",
    background: theme?.background ?? "plain light grey studio backdrop",
    style: theme?.style ?? "high-quality digital illustration",
  };
}

async function makePrompt(
  input: GenerateCharacterInput,
  base?: { name: string; identity: string },
  concept?: string,
): Promise<{ spec: CharacterSpec; promptVersion: string; via: "llm" | "rule" }> {
  const theme = themeOf(input.theme);
  try {
    const res = await structured({
      prompt: CHARACTER_SPEC,
      user: [
        input.prompt.trim() ? dataBlock("CHARACTER DESCRIPTION", sanitize(input.prompt)) : "",
        theme ? `Template "${theme.title}": ${theme.brief}.` : "",
        concept
          ? `Design this character: ${concept}. Keep the concept's person (age, gender, heritage) and signature items exactly; design the face, skin, hair, eyes and the outfit's materials and colours to fit that person.`
          : "",
        input.avoid?.length ? `Use a new first name, not: ${input.avoid.map((n) => neutralise(n).slice(0, MAX_NAME)).join(", ")}.` : "",
        input.name?.trim() ? `Name: ${neutralise(input.name).slice(0, MAX_NAME)}` : "",
        base ? `This is a NEW LOOK for the existing character "${neutralise(base.name)}". Their current look: ${neutralise(base.identity)}. Keep what the description doesn't change.` : "",
        `Reference image format: ${input.format}.`,
        `Return the character spec as JSON with the fields name, who, face, hair, outfit, signature, expression, background, style.`,
      ]
        .filter(Boolean)
        .join("\n"),
      schema: SPEC,
      maxTokens: 800,
      temperature: 0.9,
      purpose: "design",
      agent: "character-designer",
    });
    const v = res.value;
    const identity = composeIdentity(v);
    // a usable look: who they are plus real detail on the face and the outfit
    if (plain(v.who).length >= 6 && plain(v.face).split(" ").length >= 6 && plain(v.outfit).split(" ").length >= 5) {
      const given = plain(v.name).replace(/_/g, " ").trim();
      const fresh = NAMES.filter((n) => !input.avoid?.includes(n));
      const name = (input.name?.trim() || base?.name || (NAME_RE.test(given) ? given : fresh[randomInt(fresh.length)] ?? "New character")).slice(0, MAX_NAME);
      const pose = plain(v.expression);
      return {
        spec: {
          name: plain(name),
          identity: tidyIdentity(identity),
          // the reference stays a clean portrait: a pose with furniture or props in hand gets the template's own
          pose: pose && !OFF_POSE.test(pose) ? pose : theme?.sample.pose || "relaxed shoulders, a calm, natural expression",
          // a template's look is the thumbnails' look, whatever the model says
          background: theme?.background ?? plain(v.background),
          style: theme?.style ?? plain(v.style),
        },
        promptVersion: res.promptVersion,
        via: "llm",
      };
    }
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    console.warn("[character] make_prompt failed, using the rule-based spec:", (e as Error).message);
  }
  return { spec: ruleSpec(input, base, concept), promptVersion: `${promptTag(CHARACTER_SPEC)}+rule`, via: "rule" };
}

/** The longest image prompt the user may approve (the compiler's largest model budget). */
export const MAX_IMAGE_PROMPT = 2000;

/** the specs behind prompts written lately (per user), so an approved prompt keeps its clean identity block */
const written = new Map<string, { spec: CharacterSpec; promptVersion: string; at: number }>();
const WRITTEN_TTL = 6 * 3600_000;
const writtenKey = (userId: string, prompt: string) => `${userId}\n${prompt.replace(/\s+/g, " ").trim()}`;

/**
 * An approved (maybe edited) image prompt: sent as it is. The character's look is the written spec's identity when the
 * user didn't change the prompt, else the prompt's own description of the character.
 */
function approvedPrompt(userId: string, input: GenerateCharacterInput, model: string) {
  const prompt = input.prompt.replace(/\s+/g, " ").trim().slice(0, MAX_IMAGE_PROMPT);
  const known = written.get(writtenKey(userId, prompt));
  const fresh = known && Date.now() - known.at < WRITTEN_TTL ? known : null;
  const look = prompt.replace(/^A [^.]*? of\s+/i, "").split(/(?<=\.)\s/)[0] ?? prompt;
  const spec: CharacterSpec = fresh?.spec ?? {
    name: plain(input.name?.trim() || "New character").slice(0, MAX_NAME),
    identity: tidyIdentity(look.slice(0, MAX_DESCRIPTION)),
    pose: "",
    background: "",
    style: "",
  };
  if (input.name?.trim()) spec.name = plain(input.name.trim()).slice(0, MAX_NAME);
  const { negativePrompt } = compilePortrait({ spec, format: input.format, model });
  return { spec, prompt: { prompt, negativePrompt }, promptVersion: fresh?.promptVersion };
}

/**
 * Step 1 of the New character page, as in Google Flow: the image prompt is written into the box; nothing is generated.
 *   - a template's first click: the character in its thumbnail (the thumbnail's own sample prompt)
 *   - every further click: a new character of that template, built on a concept the user hasn't had lately, in the
 *     thumbnail's look
 *   - a description: the character agent designs it (in the template's look when one is picked)
 * `token` gets the prompt a few words at a time (typed into the prompt box).
 */
export async function writeCharacterPrompt(
  userId: string,
  input: GenerateCharacterInput,
  hooks: { status?: (text: string) => void; token?: (text: string) => void },
  signal?: AbortSignal,
) {
  const theme = themeOf(input.theme);
  const described = !!input.prompt.trim();
  if (!described && !theme) throw new ActionError("Describe the character or pick a template.");
  if (!CHARACTER_FORMATS.includes(input.format)) throw new ActionError("Unknown format.");
  if (described) await assertSafe(input.prompt, "request");
  const run = async () => {
    let spec: CharacterSpec, promptVersion: string, via: "llm" | "rule";
    if (!described && theme && !input.avoid?.length) {
      // the first click: the thumbnail's character
      spec = { ...theme.sample };
      promptVersion = `${promptTag(CHARACTER_SPEC)}+template`;
      via = "rule";
    } else {
      hooks.status?.(described ? "Writing the prompt from your description…" : `Writing a new ${theme!.title.replace(/^The /, "")} character…`);
      const concept = described ? undefined : nextConcept(userId, input.theme!);
      ({ spec, promptVersion, via } = await makePrompt({ ...input, approved: false }, undefined, concept));
      if (input.avoid?.some((n) => n.toLowerCase() === spec.name.toLowerCase())) spec.name = NAMES.find((n) => !input.avoid!.includes(n)) ?? spec.name;
      await assertSafe(`${spec.name}\n${spec.identity}\n${spec.pose}\n${spec.style}`, "request");
    }
    const prompt = flowPrompt(spec, input.format);
    written.set(writtenKey(userId, prompt), { spec, promptVersion, at: Date.now() });
    if (written.size > 2000) written.delete(written.keys().next().value!);
    // typed into the box a few words at a time
    if (hooks.token) {
      const parts = prompt.match(/\S+\s*/g) ?? [];
      for (let i = 0; i < parts.length; i += 3) {
        throwIfCancelled();
        hooks.token(parts.slice(i, i + 3).join(""));
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    return { prompt, name: spec.name, via, promptVersion };
  };
  return withUsage({ userId, service: "character", agent: "character-designer" }, () => (signal ? withCancel(signal, run) : run()));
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
    // the user's pick, else the admin's default for the image agent, else the app default
    const model = input.model || (await agentMediaModel("image").catch(() => null)) || DEFAULT_MEDIA_MODELS.image;
    let spec: CharacterSpec, promptVersion: string, via: "llm" | "rule" | "user", compiled: { prompt: string; negativePrompt: string };
    if (input.approved) {
      // step 2 of the New character page: the prompt the user approved goes to the image model as it is
      const approved = approvedPrompt(userId, input, model);
      ({ spec, prompt: compiled } = approved);
      promptVersion = approved.promptVersion ?? `${promptTag(CHARACTER_SPEC)}+user`;
      via = "user";
    } else {
      progress(themeOf(input.theme) ? "Writing the prompt from the theme…" : "Writing the prompt from your description…");
      ({ spec, promptVersion, via } = await makePrompt(input, base));
      // the identity block goes into every future shot with this character: checked once here
      await assertSafe(`${spec.name}\n${spec.identity}\n${spec.pose}\n${spec.style}`, "request");
      compiled = compilePortrait({ spec, format: input.format, model });
      hooks.prompt?.({ spec, prompt: compiled.prompt, promptVersion, via });
    }
    throwIfCancelled();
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
 * an existing character — that character's next version. The other takes stay available until they expire. A new
 * character also gets the details the user gives after picking (as in Google Flow): a voice and the optional character
 * info (personality, quirks, mannerisms).
 */
export async function pickCharacterTake(userId: string, takeId: string, opts: { name?: string; voice?: string | null; info?: string } = {}) {
  const take = await getTake(userId, takeId);
  if (!take) throw new CharacterError(404, "not_found", "That take has expired or doesn't exist: generate again.");
  if (opts.name || opts.info) await assertSafe(`${opts.name ?? ""}\n${opts.info ?? ""}`, "request");
  const png = await fs.promises.readFile(take.file);
  const look = { identity: take.identity, spec: take.spec, png, model: take.model, seed: take.seed, prompt: take.prompt, promptVersion: take.promptVersion };
  let characterId = take.characterId;
  let version;
  if (characterId) version = await addVersion(userId, characterId, look);
  else {
    const created = await createCharacter(userId, { name: opts.name?.trim() || take.name, description: take.identity, voice: opts.voice, info: opts.info });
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
