import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { exec, one } from "@/lib/db";
import { ActionError } from "@agents/actions-error";
import { admitMedia } from "@agents/gateway";
import { MediaSafetyError } from "@agents/subagents/critic/vision";
import { preflight, reviewTake } from "@agents/subagents/critic";
import { withUsage } from "@agents/usage";
import { creditLimitReason } from "@/lib/admin/credits";
import { createTask, download, KieError, kieCredits, taskInfo, uploadFile } from "@/lib/kie/client";
import { speak } from "@/lib/voice/tts";
import { checkItem } from "./check";
import { framingFor, matchLayout } from "./framing";
import { GRAPHIC_MODEL, graphicItem } from "./graphic";
import { PRACTICE_MODEL, practiceItem, practiceMode } from "./practice";
import { readyAfterPicture } from "./ready-check";
import {
  addRefused,
  addUsage,
  checksRunning,
  chooseItem,
  chosenItem,
  filmDir,
  finalUsage,
  getFilm,
  getItem,
  hasNewerVersion,
  insertItem,
  noteCheck,
  payerOf,
  runningItems,
  saveCheck,
  updateItem,
  usageFeature,
  type FilmItemRow,
} from "./data";
import { clipPrompt, editPrompt, firstInPlace, frameChains, framePrompt, imagePrompt, latinOnly, lookPrompt, previousInPlace } from "./plan";
import { syncFilmSlidesQuietly } from "./project-link";
import { failedOnKie, imageRequest, videoRequest, voiceRequest } from "./requests";
import {
  CHANGE_MAX,
  creditsLabel,
  estimateCredits,
  IMAGE_MODELS,
  isGraphicShot,
  isScreenShot,
  VIDEO_MODELS,
  type Film,
  type FilmItemKind,
  type FilmSettings,
} from "./types";

/**
 * Making a film's pictures, clips and voices.
 *
 *  - Before anything paid starts, its cost is estimated and checked against the credit limits an admin set (the
 *    team's, the person's, the video's) and the kie.ai balance (shared by the team): a step that doesn't fit is
 *    refused, nothing is spent.
 *  - Each item runs in the background: create the kie.ai task, ask for its state every few seconds, download the
 *    result, record what kie.ai says it cost. The browser just reloads the film to see progress.
 *  - A server restart doesn't lose a task: kie.ai keeps running it, and the next time the film is opened the app asks
 *    for its result again (resumeFilm).
 *  - Pictures and clips go through the model gateway's admission (agents/gateway admitMedia: content safety on the
 *    prompt, the user's daily quota, a concurrency slot for the "film" service) before the task is created, and every
 *    result is checked by the critic (file, content safety, no garbled text) before it can be used.
 *  - A film's storyboard pictures and videos are checked when they're made (check.ts). A picture with a problem is
 *    made once more automatically (one picture's credits, within the credit limits), told what the corrected one must
 *    show; a video with a problem is only reported: the person decides (a video costs much more).
 */

const POLL = { image: 3_000, video: 8_000, voice: 2_000 };
const ENGLISH_ONLY = "The app's free voice speaks English only. Choose ElevenLabs as the narrator to read this.";
/** give up waiting after this long (kie.ai keeps the task; the item is marked failed) */
const GIVE_UP = { image: 10 * 60_000, video: 30 * 60_000, voice: 5 * 60_000 };
/** an uploaded picture stays on kie.ai's file host for 24 hours; it's uploaded again after this */
const REMOTE_TTL_MS = 20 * 60 * 60_000;
/** how many tasks of one step run at the same time (kie.ai allows 20 new tasks per 10 s) */
const PARALLEL = 4;

export class FilmError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// ───────────── what to make, and what it will cost ─────────────

interface Job {
  kind: FilmItemKind;
  target: string;
  credits: number;
  /** a graphic shot's picture or video: made here, free (lib/film/graphic.ts) */
  graphic?: boolean;
  /** why it can't be made yet (nothing is started for it) */
  blocked?: string;
}

/** the items a step would make for `targets`, with their estimated cost; items that can't be made say why */
export async function planStep(film: Film, kind: FilmItemKind, targets: string[]): Promise<Job[]> {
  const plan = film.plan;
  if (!plan) throw new FilmError(409, "no_plan", "Write the shot list first.");
  if (film.kind === "image" && kind !== "frame" && kind !== "look") throw new FilmError(409, "not_a_film", "Pictures don't have videos or narration.");
  const jobs: Job[] = [];
  for (const target of [...new Set(targets)]) {
    if (kind === "look") {
      const c = plan.characters.find((x) => x.id === target);
      if (!c) continue;
      jobs.push({ kind, target, credits: estimateCredits(kind, film.settings) });
      continue;
    }
    const shot = plan.shots.find((s) => s.id === target);
    if (!shot) continue;
    // a shot showing one of the brand's app screens has no picture or video to make
    if ((kind === "frame" || kind === "clip") && isScreenShot(shot)) continue;
    const job: Job = { kind, target, credits: estimateCredits(kind, film.settings, shot), ...((kind === "frame" || kind === "clip") && isGraphicShot(shot) ? { graphic: true } : {}) };
    if (kind === "clip" && !(await chosenItem(film.id, "frame", shot.id))) job.blocked = "Make and choose its first frame first.";
    if (kind === "voice" && !shot.narration.trim()) job.blocked = "This shot has no narration.";
    if (kind === "voice" && shot.narration.trim() && film.settings.voiceEngine === "local" && !latinOnly(shot.narration)) job.blocked = ENGLISH_ONLY;
    jobs.push(job);
  }
  return jobs;
}

/** check the kie.ai balance covers `credits` (free request); returns the balance */
async function checkBalance(credits: number): Promise<number> {
  const balance = await kieCredits();
  if (credits > balance)
    throw new FilmError(
      402,
      "not_enough_credits",
      `This needs about ${creditsLabel(credits)}, but the kie.ai balance is ${creditsLabel(balance)}. Make fewer items, choose a cheaper model, or top up.`,
    );
  return balance;
}

type Edit = { from: string; change: string; match?: string };

/**
 * The pictures of `jobs` that are changed instead of drawn again (edit mode): a change was asked for (`changes`, by
 * shot id) and the shot has a picture made by kie.ai to change: the one chosen now. The others are drawn again.
 * `matches`: the shot whose chosen picture a change copies from ("the same door as shot 1"), by shot id.
 */
function editsOf(film: Film, jobs: Job[], changes: Record<string, string> = {}, matches: Record<string, string> = {}): Map<string, Edit> {
  const chosen = (target: string) => film.items.find((i) => i.kind === "frame" && i.target === target && i.chosen && i.status === "done" && i.source === "kie");
  const edits = new Map<string, Edit>();
  for (const j of jobs) {
    const change = changes[j.target]?.trim().slice(0, CHANGE_MAX);
    if (j.kind !== "frame" || j.graphic || !change) continue;
    const from = chosen(j.target);
    const match = matches[j.target] && matches[j.target] !== j.target ? chosen(matches[j.target]) : undefined;
    if (from) edits.set(j.target, { from: from.id, change, ...(match ? { match: match.id } : {}) });
  }
  return edits;
}

/**
 * Start making `kind` for `targets`, for `userId` (who pays: their credit limits apply). Returns what was started and
 * its estimated cost. Nothing is started when a credit limit or the balance doesn't cover it. `changes`: storyboard
 * pictures to change instead of drawing them again, with what to change (by shot id; edit mode): the same price; for
 * videos, the person's words from the Change box (kept to show on the new one). `matches`: the other shot each
 * picture's change copies from, by shot id.
 */
export async function startStep(
  filmId: string,
  kind: FilmItemKind,
  targets: string[],
  userId: string | null,
  changes?: Record<string, string>,
  matches?: Record<string, string>,
): Promise<{ started: number; estimate: number; balance: number | null; skipped: { target: string; why: string }[] }> {
  const film = await getFilm(filmId);
  if (!film) throw new FilmError(404, "not_found", "Film not found");
  const jobs = await planStep(film, kind, targets);
  const busy = new Set(film.items.filter((i) => i.status === "running" && i.kind === kind).map((i) => i.target));
  const skipped = jobs.filter((j) => j.blocked || busy.has(j.target)).map((j) => ({ target: j.target, why: j.blocked ?? "Already being made." }));
  const go = jobs.filter((j) => !j.blocked && !busy.has(j.target));
  if (!go.length) return { started: 0, estimate: 0, balance: null, skipped };
  // the end-to-end test's practice mode: what kie.ai would make is made here as a free stand-in (lib/film/practice.ts);
  // the app's own voice is real either way
  const standIn = practiceMode() && !(kind === "voice" && film.settings.voiceEngine === "local");
  const estimate = standIn ? 0 : go.reduce((t, j) => t + j.credits, 0);
  // graphic shots are made here for free: a step of only those doesn't touch kie.ai or the credit limits
  const paid = !standIn && !(kind === "voice" && film.settings.voiceEngine === "local") && go.some((j) => !j.graphic);
  const overLimit = paid ? await creditLimitReason({ userId, filmId, estimate }) : null;
  if (overLimit) throw new FilmError(402, "credit_limit", overLimit);
  // a required check that can't run (content safety without a vision model) stops the step before anything is spent
  // (only for what kie.ai makes: graphic shots and practice stand-ins are made here)
  if (paid && kind !== "voice") {
    try {
      await preflight(kind === "clip" ? "video" : "image", checksOf(kind));
    } catch (e) {
      if (e instanceof MediaSafetyError) throw new FilmError(503, "safety_unavailable", e.message);
      throw e;
    }
  }
  const balance = paid ? await checkBalance(estimate) : null;

  const edits = standIn ? new Map<string, Edit>() : editsOf(film, go, changes, matches);
  const rows: FilmItemRow[] = [];
  for (const j of go) {
    const edit = edits.get(j.target);
    // a video made again with the person's change (the Change box on it): made from the shot as always (the director
    // changed it); their words are kept to show on the new video
    const asked = kind === "clip" && !j.graphic ? (changes?.[j.target]?.trim().slice(0, CHANGE_MAX) ?? "") : "";
    rows.push(
      await insertItem({
        filmId,
        kind,
        target: j.target,
        status: "running",
        source: paid && !j.graphic ? "kie" : "local",
        model: j.graphic ? GRAPHIC_MODEL : standIn ? PRACTICE_MODEL : modelOf(kind, film.settings),
        credits: standIn || j.graphic ? 0 : j.credits,
        // the picture a change copies from rides in params until the request is made (params then say what was sent)
        ...(edit
          ? { basedOn: edit.from, feedback: edit.change, editBy: "person" as const, ...(edit.match ? { params: { match: edit.match } } : {}) }
          : asked
            ? { feedback: asked, editBy: "person" as const }
            : {}),
      }),
    );
  }
  // in the background, a few at a time; a shot's frame waits for the frame of the shot before it in the same place
  // (it continues from that picture), so frames run as chains. A picture being changed needs only itself.
  const changed = rows.filter((r) => r.edit_by);
  const drawn = rows.filter((r) => !r.edit_by);
  const one = (r: FilmItemRow) => () => runItem(film, r, userId);
  if (kind === "frame" && film.plan && film.kind === "film") {
    const byTarget = new Map(drawn.map((r) => [r.target, r]));
    const chains = frameChains(film.plan, drawn.map((r) => r.target)).map((ids) => ids.map((id) => byTarget.get(id)!).filter(Boolean));
    void runAll([
      ...changed.map(one),
      ...chains.map((chain) => async () => {
        for (const r of chain) await runItem(film, r, userId);
      }),
    ]);
  } else void runAll(rows.map(one));
  return { started: rows.length, estimate, balance, skipped };
}

const modelOf = (kind: FilmItemKind, s: FilmSettings) =>
  kind === "look" || kind === "frame" ? s.imageModel : kind === "clip" ? s.videoModel : s.voiceEngine === "local" ? `local:${s.voice}` : `elevenlabs-v4:${s.voice}`;

async function runAll(tasks: (() => Promise<void>)[]) {
  const queue = [...tasks];
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      for (let t = queue.shift(); t; t = queue.shift()) await t();
    }),
  );
}

// ───────────── running one item ─────────────

declare global {
  /** items this server process is waiting on (kept across dev-server reloads) */
  var __pmFilmRunning: Set<string> | undefined;
}
const running = (globalThis.__pmFilmRunning ??= new Set());

/**
 * Make one item, then check it (a storyboard picture or video). `userId`: who started it (recorded with its cost); a
 * task picked up again after a restart is already recorded.
 */
async function runItem(film: Film, row: FilmItemRow, userId: string | null = null) {
  if (running.has(row.id)) return;
  running.add(row.id);
  try {
    await makeItem(film, row, userId);
  } catch (e) {
    await updateItem(row.id, { status: "failed", error: message(e), credits: 0 });
  } finally {
    running.delete(row.id);
  }
  await afterMade(film, row.id, userId);
}

async function makeItem(film: Film, row: FilmItemRow, userId: string | null) {
  if (row.model === GRAPHIC_MODEL) return await graphicItem(film, row);
  if (row.model === PRACTICE_MODEL) return await practiceItem(film, row);
  if (row.task_id) return await finishTask(film.id, row, row.task_id);
  if (row.kind === "voice" && row.source === "local") return await localVoice(film, row);
  const req = await requestFor(film, row);
  const usage = { filmId: film.id, itemId: row.id, step: row.kind, feature: usageFeature(film, row.kind), model: req.label, userId };
  // pictures and clips: the gateway's admission (prompt safety, quota, a slot) before any credit is spent
  const release =
    row.kind === "voice" ? () => {} : await withUsage({ userId: (userId ?? (await ownerOf(film.id))) ?? undefined, service: "film" }, () => admitMedia(row.kind === "clip" ? "video" : "image", req.prompt));
  try {
    const taskId = await createTask(req.model, req.input).catch(async (e: unknown) => {
      if (e instanceof KieError) await addRefused({ ...usage, error: e.message }).catch(() => undefined);
      throw e;
    });
    await updateItem(row.id, { task_id: taskId });
    await setParams(row.id, req.prompt, req.model, req.input, req.framing);
    await addUsage({ ...usage, taskId, credits: Number(row.credits) });
    await finishTask(film.id, { ...row, task_id: taskId }, taskId);
  } finally {
    release();
  }
}

// ───────────── the checker ─────────────

declare global {
  /** items this server process is checking (kept across dev-server reloads) */
  var __pmFilmChecking: Set<string> | undefined;
}
const checking = (globalThis.__pmFilmChecking ??= new Set());

/**
 * A film's storyboard picture or video was made: the checker compares it with its shot. `auto`: right after it was
 * made by a model, when a picture with a problem is made once more; a check the person asked for only reports.
 */
async function afterMade(film: Film, itemId: string, userId: string | null, auto = true) {
  if (film.kind !== "film" || checking.has(itemId)) return;
  checking.add(itemId);
  try {
    const row = await getItem(film.id, itemId);
    if (!row || row.status !== "done" || (row.kind !== "frame" && row.kind !== "clip") || (auto && row.source !== "kie")) return;
    const v = await checkItem(film, row);
    // once: a picture made again because of a check isn't made a third time (based_on)
    if (auto && v.status === "failed" && row.kind === "frame" && !row.based_on) {
      await retryFrame(film, row, v.fix ?? v.issues.map((i) => i.note).join(" "), userId);
    }
    // a picture that looks right: can its shot's video work from it? (a warning there before videos are made)
    if (row.kind === "frame" && v.status !== "failed") await readyAfterPicture(film.id, row.id).catch((e) => console.warn(`[ready] ${row.id}: ${(e as Error).message}`));
  } catch (e) {
    // the checker never breaks making things: the item is just not checked
    await saveCheck(itemId, { status: "skipped", note: `The check couldn't run: ${(e as Error).message}`.slice(0, 300) }).catch(() => undefined);
  } finally {
    checking.delete(itemId);
  }
}

/**
 * A storyboard picture with a problem is made once more (one picture's credits): the picture is changed to show what
 * the checker says the corrected one must, everything else in it kept (edit mode). Not when a newer version already
 * exists, or the credit limits or the kie.ai balance don't allow it (the reason is shown with the problem). It runs in
 * place, so the next shot in the same place continues from it.
 */
async function retryFrame(film: Film, row: FilmItemRow, fix: string, userId: string | null) {
  if (await hasNewerVersion(row)) return;
  const credits = estimateCredits("frame", film.settings);
  const payer = userId ?? (await payerOf(row.id));
  const why =
    (await creditLimitReason({ userId: payer, filmId: film.id, estimate: credits })) ??
    (await kieCredits().then(
      (balance) => (balance < credits ? "the kie.ai balance is too low." : null),
      () => "the kie.ai balance couldn't be checked.",
    ));
  if (why) return void (await noteCheck(row.id, `Not made again automatically: ${why}`));
  await noteCheck(row.id, `Changed automatically to fix this (${creditsLabel(credits)}).`);
  const again = await insertItem({
    filmId: film.id,
    kind: "frame",
    target: row.target,
    status: "running",
    source: "kie",
    model: modelOf("frame", film.settings),
    credits,
    basedOn: row.id,
    feedback: fix.slice(0, CHANGE_MAX),
    editBy: "checker",
  });
  await runItem(film, again, payer);
}

/** the person asked to check a storyboard picture or video (one made before the checker, or one that wasn't checked) */
export async function startCheck(filmId: string, itemId: string): Promise<boolean> {
  const film = await getFilm(filmId);
  const row = await getItem(filmId, itemId);
  if (!film || film.kind !== "film" || !row || row.status !== "done" || (row.kind !== "frame" && row.kind !== "clip") || checking.has(itemId)) return false;
  // a graphic shot's words are drawn by the app exactly as planned: the checker would only report them as text
  if (row.model === GRAPHIC_MODEL) return false;
  // shown as "Checking…" straight away
  await saveCheck(itemId, { status: "running" });
  void afterMade(film, itemId, null, false);
  return true;
}

// refusals from the gateway (unsafe prompt, quota reached) are shown as they are
const message = (e: unknown) => (e instanceof KieError || e instanceof FilmError || e instanceof ActionError ? e.message : `Something went wrong: ${(e as Error).message}`.slice(0, 400));

/** the film's owner (films made before films had owners have none) */
const ownerOf = async (filmId: string) => (await one<{ user_id: string | null }>(`SELECT user_id FROM films WHERE id = $1`, [filmId]))?.user_id ?? null;

/**
 * The critic's checks for a film item: the file is real, the picture is safe, and no garbled text. A product's picture
 * may show its own label, and a picture whose description quotes words is meant to show them: those skip "no-text".
 */
function checksOf(kind: FilmItemKind, opts: { words?: boolean; product?: boolean } = {}): string[] {
  return ["file", "safe", ...(kind === "clip" || opts.words || opts.product ? [] : ["no-text"])];
}

/**
 * The critic on a downloaded picture / clip (the same reviewer as the studio's takes). Returns why it was rejected, or
 * null when it can be used. A required safety check that couldn't run rejects it; a quality check that can't run
 * (no vision model) is skipped inside the critic, and an unexpected problem in the critic itself never loses a result
 * that was already paid for.
 */
async function criticReason(filmId: string, row: FilmItemRow, file: string, mime: string, seconds: number | null): Promise<string | null> {
  const film = await getFilm(filmId);
  const shot = film?.plan?.shots.find((s) => s.id === row.target);
  const product = row.kind === "look" && film?.plan?.characters.find((c) => c.id === row.target)?.kind === "product";
  const words = film?.kind === "image" && !!shot && /"[^"]+"|“[^”]+”/.test(shot.action);
  const kind = row.kind === "clip" ? "video" : "image";
  try {
    const data = await fs.promises.readFile(file);
    const prompt = (await getItem(filmId, row.id))?.prompt || undefined;
    const review = await withUsage({ userId: (await ownerOf(filmId)) ?? undefined, service: "film", agent: "critic" }, () =>
      reviewTake(
        { kind, prompt, take: { kind, data, mime, provider: "kie", model: row.model ?? "", elapsedMs: 0, ...(seconds ? { seconds } : {}) } },
        checksOf(row.kind, { words, product }),
      ),
    );
    return review.ok ? null : (review.reason ?? "it didn't pass the check");
  } catch (e) {
    if (e instanceof MediaSafetyError) return e.message;
    console.warn(`[film] critic failed on ${row.id}, keeping the result:`, (e as Error).message);
    return null;
  }
}

/** what an item was made from; `framing`: the part of the scene's first picture it was redrawn from */
async function setParams(itemId: string, prompt: string, model: string, input: Record<string, unknown>, framing?: Record<string, unknown>) {
  await exec(`UPDATE film_items SET prompt = $2, params = $3 WHERE id = $1`, [itemId, prompt, JSON.stringify({ model, input, ...(framing ? { framing } : {}) })]);
}

/** the kie.ai request for an item: its prompt, references and model */
async function requestFor(film: Film, row: FilmItemRow): Promise<{ model: string; label: string; prompt: string; input: Record<string, unknown>; framing?: Record<string, unknown> }> {
  const plan = film.plan!;
  const s = film.settings;
  if (row.kind === "look") {
    const c = plan.characters.find((x) => x.id === row.target);
    if (!c) throw new FilmError(404, "gone", "This character is no longer in the shot list.");
    // the user's own photos of it (a real product or person) are the reference
    const photos = film.items.filter((i) => i.kind === "look" && i.target === c.id && i.source === "upload" && i.status === "done").slice(-3);
    const refs = await Promise.all(photos.map((p) => remoteUrl(film.id, p.id)));
    const prompt = lookPrompt(film.style, c, refs.length > 0);
    return { ...imageRequest(s.imageModel, prompt, refs, film.aspect === "9:16" ? "9:16" : "16:9"), label: IMAGE_MODELS[s.imageModel].label, prompt };
  }
  const shot = plan.shots.find((x) => x.id === row.target);
  if (!shot) throw new FilmError(404, "gone", "This shot is no longer in the shot list.");
  if (row.kind === "frame" && row.edit_by && row.based_on) {
    // a picture changed as asked (edit mode): the picture itself first, then the pictures of who is in the shot, for
    // anyone the change adds or alters
    const source = await getItem(film.id, row.based_on);
    if (!source?.file || source.status !== "done") throw new FilmError(409, "no_source", "The picture to change is gone. Use Redo to draw it again.");
    const refs = [await remoteUrl(film.id, source.id)];
    // another shot's picture to copy from ("the same door as shot 1"): second
    const matchId = (row.params as { match?: unknown } | null)?.match;
    const match = typeof matchId === "string" ? await getItem(film.id, matchId) : null;
    const matchShot = match?.file && match.status === "done" ? plan.shots.findIndex((x) => x.id === match.target) : -1;
    if (match && matchShot >= 0) refs.push(await remoteUrl(film.id, match.id));
    const matchLabel = matchShot < 0 ? undefined : film.kind === "image" ? `picture ${matchShot + 1}` : `shot ${matchShot + 1}`;
    const refIds: string[] = [];
    for (const id of shot.cast) {
      const look = await chosenItem(film.id, "look", id);
      if (!look || refs.length >= 8) continue;
      refIds.push(id);
      refs.push(await remoteUrl(film.id, look.id));
    }
    const words = film.kind === "image" && /"[^"]+"|“[^”]+”/.test(shot.action);
    const prompt = editPrompt(shot, plan.characters, refIds, row.feedback ?? "", { words, match: matchLabel });
    return {
      ...imageRequest(s.imageModel, prompt, refs, film.aspect),
      label: IMAGE_MODELS[s.imageModel].label,
      prompt,
      ...(matchLabel ? { framing: { match: match!.id } } : {}),
    };
  }
  if (row.kind === "frame" && film.kind === "image") {
    // a picture: made from its description and the pictures of who and what is in it (the team's own photos)
    const refIds: string[] = [];
    const refs: string[] = [];
    for (const id of [...shot.cast, ...(shot.place ? [shot.place] : [])]) {
      const look = await chosenItem(film.id, "look", id);
      if (!look || refs.length >= 8) continue;
      refIds.push(id);
      refs.push(await remoteUrl(film.id, look.id));
    }
    const prompt = imagePrompt(film.style, film.aspect, shot, plan.characters, refIds);
    return { ...imageRequest(s.imageModel, prompt, refs, film.aspect), label: IMAGE_MODELS[s.imageModel].label, prompt };
  }
  if (row.kind === "frame") {
    // the place's floor plan describes its picture (once per picture), so the words and the pictures agree
    if (shot.place) await matchLayout(film, shot.place);
    const prev = previousInPlace(plan, shot.id);
    const prevFrame = prev ? await chosenItem(film.id, "frame", prev.id) : null;
    const first = firstInPlace(plan, shot.id);
    const firstFrame = first ? (first.id === prev?.id ? prevFrame : await chosenItem(film.id, "frame", first.id)) : null;
    // a later shot in a place: the part of the scene's first picture it shows, redrawn with the people changed, so the
    // furniture can't move (lib/film/framing.ts). Else (it can't be cut from there, or the vision model can't run), the
    // scene's first picture is a reference: how the place is laid out and who sits where.
    const tried = firstFrame?.file && firstFrame.source !== "local" ? await framingFor(film, shot, firstFrame, row.id) : null;
    const framing = tried && "box" in tried ? tried : null;
    // references: each cast member's chosen picture (in cast order), then the place's (not when its view is cut out of
    // the first picture: that shows the place), then the cut-out view or the scene's first picture, then the previous
    // shot's picture in the same place, to continue from (with a cut-out view, only when it isn't the first picture)
    const withFirst = !framing && !!firstFrame && first?.id !== prev?.id;
    const withPrev = !!prevFrame && !(framing && prev?.id === first?.id);
    const room = 8 - (framing || withFirst ? 1 : 0) - (withPrev ? 1 : 0);
    const refIds: string[] = [];
    const refs: string[] = [];
    for (const id of [...shot.cast, ...(shot.place && !framing ? [shot.place] : [])]) {
      const look = await chosenItem(film.id, "look", id);
      if (!look || refs.length >= room) continue;
      refIds.push(id);
      refs.push(await remoteUrl(film.id, look.id));
    }
    if (framing) {
      refs.push(framing.file ? await uploadFile(framing.file, "image/jpeg") : await remoteUrl(film.id, firstFrame!.id));
      if (framing.file) await fs.promises.rm(framing.file, { force: true });
    } else if (withFirst) refs.push(await remoteUrl(film.id, firstFrame!.id));
    if (withPrev) refs.push(await remoteUrl(film.id, prevFrame!.id));
    // made again because the checker found a problem: what the corrected picture must show
    const scene = framing ? { base: true, previous: withPrev } : { first: withFirst, previous: withPrev };
    const prompt = `${framePrompt(film.style, film.aspect, shot, plan.characters, refIds, scene)}${row.feedback ? ` Important: ${row.feedback}` : ""}`;
    return {
      ...imageRequest(s.imageModel, prompt, refs, film.aspect),
      label: IMAGE_MODELS[s.imageModel].label,
      prompt,
      // what it was cut from, or why it was made from references instead (so a drifting room can be explained)
      ...(framing ? { framing: { ...framing.box, from: firstFrame!.id, reason: framing.reason } } : tried ? { framing: { skipped: (tried as { skipped: string }).skipped } } : {}),
    };
  }
  if (row.kind === "clip") {
    const frame = await chosenItem(film.id, "frame", shot.id);
    if (!frame) throw new FilmError(409, "no_frame", "Make and choose this shot's first frame first.");
    const prompt = clipPrompt(film.style, shot, plan.characters, plan.language || "English");
    return { ...videoRequest(s.videoModel, prompt, await remoteUrl(film.id, frame.id), shot.seconds, film.aspect), label: VIDEO_MODELS[s.videoModel].label, prompt };
  }
  const text = shot.narration.trim();
  if (!text) throw new FilmError(409, "no_narration", "This shot has no narration.");
  return { ...voiceRequest(text, s.voice), label: "ElevenLabs V4", prompt: text };
}

/** an item's file on kie.ai's file host (uploaded again when the last copy may have been deleted) */
async function remoteUrl(filmId: string, itemId: string): Promise<string> {
  const item = await getItem(filmId, itemId);
  if (!item?.file) throw new FilmError(409, "no_file", "A picture this needs is missing.");
  if (item.remote_url && item.remote_at && Date.now() - Date.parse(item.remote_at) < REMOTE_TTL_MS) return item.remote_url;
  const url = await uploadFile(item.file, item.mime ?? "image/jpeg");
  await updateItem(item.id, { remote_url: url, remote_at: new Date() });
  return url;
}

const kindOf = (row: FilmItemRow) => (row.kind === "clip" ? "video" : row.kind === "voice" ? "voice" : "image");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** wait for a kie.ai task, then download its result */
async function finishTask(filmId: string, row: FilmItemRow, taskId: string) {
  const k = kindOf(row);
  const started = Date.parse(row.created_at);
  let misses = 0;
  for (;;) {
    let info;
    try {
      info = await taskInfo(taskId);
      misses = 0;
    } catch (e) {
      // a few failed checks in a row (network hiccup) are fine; the task keeps running on kie.ai
      if (++misses >= 5) throw e;
      await sleep(POLL[k] * 2);
      continue;
    }
    if (info.state === "fail") {
      await finalUsage(taskId, info.credits, false, info.error ?? undefined);
      await updateItem(row.id, { status: "failed", error: failedOnKie(row, info.error, info.credits).slice(0, 400), credits: info.credits });
      return;
    }
    if (info.state === "success") {
      // charged either way: recorded before the download
      await finalUsage(taskId, info.credits, true);
      try {
        const url = info.urls[0];
        if (!url) throw new FilmError(502, "no_result", "kie.ai finished but returned no file.");
        const ext = row.kind === "clip" ? "mp4" : row.kind === "voice" ? "mp3" : /\.png(\?|$)/i.test(url) ? "png" : "jpg";
        const file = path.join(filmDir(filmId), `${row.kind}-${row.id}.${ext}`);
        const got = await download(url, file);
        const mime = row.kind === "clip" ? "video/mp4" : row.kind === "voice" ? "audio/mpeg" : got.mime.startsWith("image/") ? got.mime : `image/${ext === "png" ? "png" : "jpeg"}`;
        const seconds = row.kind === "clip" || row.kind === "voice" ? await probeSeconds(file) : null;
        // the critic, before the result can be chosen or used
        const rejected = row.kind === "voice" ? null : await criticReason(filmId, row, file, mime, seconds);
        if (rejected) {
          await fs.promises.rm(file, { force: true });
          await updateItem(row.id, { status: "failed", error: `Made (and charged), but the check rejected it: ${rejected}. Make it again.`.slice(0, 400), credits: info.credits });
          return;
        }
        await updateItem(row.id, { status: "done", file, mime, credits: info.credits, error: null, ...(seconds ? { seconds } : {}) });
        // the newest version is used (the older ones stay, to switch back to)
        await chooseItem(filmId, row.id);
        // … and the shot's slide in the film's project shows it
        syncFilmSlidesQuietly(filmId);
      } catch (e) {
        await updateItem(row.id, { status: "failed", error: `Made (and charged), but the result couldn't be saved: ${message(e)}`.slice(0, 400), credits: info.credits });
      }
      return;
    }
    if (Date.now() - started > GIVE_UP[k]) {
      // it may still be charged: the estimate stays on the record
      await finalUsage(taskId, Number(row.credits), false, "kie.ai took too long (the estimate is counted)");
      await updateItem(row.id, { status: "failed", error: "kie.ai took too long. It may still finish and be charged; check kie.ai/logs." });
      return;
    }
    await sleep(POLL[k]);
  }
}

/** the app's own voice (free, made on this server) */
async function localVoice(film: Film, row: FilmItemRow) {
  const shot = film.plan?.shots.find((s) => s.id === row.target);
  if (!shot?.narration.trim()) throw new FilmError(409, "no_narration", "This shot has no narration.");
  if (!latinOnly(shot.narration)) throw new FilmError(409, "english_only", ENGLISH_ONLY);
  const speech = await speak(shot.narration, film.settings.voice);
  const file = path.join(filmDir(film.id), `voice-${row.id}.mp3`);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, speech.mp3);
  await setParams(row.id, shot.narration, `local:${film.settings.voice}`, {});
  await updateItem(row.id, { status: "done", file, mime: "audio/mpeg", seconds: speech.duration, credits: 0, error: null });
  await chooseItem(film.id, row.id);
  // the shot's slide in the film's project uses it as its voiceover
  syncFilmSlidesQuietly(film.id);
}

const run = promisify(execFile);
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
/** a media file's length in seconds (null if it can't be read) */
export async function probeSeconds(file: string): Promise<number | null> {
  try {
    const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { timeout: 20_000 });
    const s = Number(stdout.trim());
    return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) / 1000 : null;
  } catch {
    return null;
  }
}

/**
 * Pick up the film's unfinished items after a server restart: a task that was started is asked for again; one that
 * never reached kie.ai is marked failed (nothing was spent on it).
 */
export async function resumeFilm(filmId: string) {
  const film = await getFilm(filmId);
  if (!film) return;
  for (const row of await runningItems()) {
    if (row.film_id !== filmId || running.has(row.id)) continue;
    if (row.task_id) void runItem(film, row);
    else if (row.source === "local" && Date.now() - Date.parse(row.created_at) < 10 * 60_000) void runItem(film, row);
    else if (Date.now() - Date.parse(row.created_at) > 2 * 60_000) await updateItem(row.id, { status: "failed", error: "Stopped when the server restarted (nothing was charged). Make it again.", credits: 0 });
  }
  // checks cut off by a restart are done again (only reported: nothing is made again automatically this late)
  for (const row of await checksRunning(filmId)) if (!running.has(row.id)) void afterMade(film, row.id, null, false);
}
