import "server-only";
import fs from "node:fs";
import { z } from "zod";
import { visionJson, visionProvider, VisionUnavailableError } from "@agents/gateway/vision";
import { dataBlock } from "@agents/injection";
import { activeCloud } from "@agents/llm-providers";
import { READY_CHECK } from "@agents/prompts/library";
import { visionImage } from "@/lib/media-frames";
import { getFilm, getItem, saveReady, type FilmItemRow } from "./data";
import { checkBrief, readyVerdict, shotKey } from "./plan";
import { practiceMode } from "./practice";
import { isGraphicShot, isScreenShot, type Film, type FilmReady, type FilmShot } from "./types";

/**
 * Before a shot's video is made (it costs far more than its picture): can it work from its storyboard picture? The
 * vision model reads the action as steps, times each at a natural pace and says which can't come out right from where
 * the picture puts everyone (plan.ts readyVerdict turns that into the verdict). It is asked with the app's main model:
 * the cheaper one took the shot's word that a delivery man stood outside the door when the picture had him inside
 * (2 of 2), and timed the steps to fill the shot's length whatever they were. The shot's length isn't given for the
 * same reason. The verdict is kept on the picture with the shot it was judged against (shotKey), so it runs again only
 * when either changes. It never blocks anything: the person is told and decides.
 */

const ANSWER = z.object({
  people: z.array(z.object({ who: z.string(), where: z.string(), ways_out: z.string() })),
  steps: z.array(z.object({ step: z.string(), seconds: z.number(), start_ok: z.boolean(), problem: z.string() })),
  fix: z.string(),
});

/** the app's main model when the checker's provider is the active one (a stronger look), else the checker's own */
async function strongerModel(): Promise<string | undefined> {
  const [critic, main] = await Promise.all([visionProvider("critic"), activeCloud().catch(() => null)]);
  return critic && main && main.provider === critic.provider && main.model ? main.model : undefined;
}

/** shots whose video is made by kie.ai from a picture (graphics and app screens are drawn by the app) */
export const needsReady = (shot: FilmShot) => !isGraphicShot(shot) && !isScreenShot(shot);

/** the verdict before `shot`'s video, made from `frame` (not saved) */
export async function judgeReady(film: Film, shot: FilmShot, frame: Pick<FilmItemRow, "file">): Promise<Omit<FilmReady, "ignored">> {
  const skipped = (note: string) => ({ status: "skipped" as const, issues: [], fix: null, note: note.slice(0, 300), steps: [] });
  if (!film.plan) return skipped("There is no shot list.");
  if (!frame.file) return skipped("Its picture is missing.");
  try {
    const img = await visionImage(await fs.promises.readFile(frame.file));
    const answer = await visionJson({
      prompt: READY_CHECK,
      // without the shot's length ("(6 s)"): told it, the model timed the steps to fill it
      text: ["Can this shot's video be made from this starting picture?", dataBlock("The shot", checkBrief(film.plan, shot).replace(/ \(\d+(?:\.\d+)? s\)\./, "."))].join("\n\n"),
      images: [{ label: "The starting picture:", data: img.data, mime: img.mime }],
      schema: ANSWER,
      purpose: "other",
      agent: "critic",
      maxTokens: 8_000,
      detail: "high",
      model: await strongerModel(),
    });
    return { ...readyVerdict(answer, shot), note: null };
  } catch (e) {
    if (e instanceof VisionUnavailableError) return skipped("No AI that can look at pictures is selected: choose Claude or ChatGPT in the model settings.");
    return skipped(`The check couldn't run: ${(e as Error).message}`);
  }
}

declare global {
  /** verdicts being worked out in this server process, by picture and shot version (kept across dev-server reloads) */
  var __pmFilmReady: Map<string, Promise<FilmReady>> | undefined;
}
const pending = (globalThis.__pmFilmReady ??= new Map());

/**
 * The verdict before `shot`'s video from the picture `frameId`: the saved one when it was judged against the shot as
 * it is now, else worked out now and saved (one at a time for the same picture and shot).
 */
export async function readyOf(film: Film, shot: FilmShot, frameId: string): Promise<FilmReady | null> {
  const row = await getItem(film.id, frameId);
  if (!row || row.kind !== "frame" || row.status !== "done" || !needsReady(shot)) return null;
  const key = shotKey(shot);
  if (row.ready && row.ready.key === key && row.ready.status !== "running") {
    const { status, issues, fix, note, ignored, steps } = row.ready;
    return { status, issues, fix, note, ignored, steps: steps ?? [] };
  }
  const id = `${frameId}:${key}`;
  const running = pending.get(id);
  if (running) return running;
  const work = (async () => {
    await saveReady(frameId, key, { status: "running", issues: [], fix: null, note: null, steps: [] });
    const v = await judgeReady(film, shot, row);
    await saveReady(frameId, key, v);
    return { ...v, ignored: false };
  })().finally(() => pending.delete(id));
  pending.set(id, work);
  return work;
}

/** the verdicts before the videos of `targets` (shot ids), from each one's chosen picture, worked out together */
export async function readyFor(film: Film, targets: string[]): Promise<{ target: string; ready: FilmReady }[]> {
  const plan = film.plan;
  // the end-to-end test's practice mode: its pictures are stand-ins, nothing to judge
  if (!plan || practiceMode()) return [];
  const found = await Promise.all(
    targets.map(async (target) => {
      const shot = plan.shots.find((s) => s.id === target);
      const frame = film.items.find((i) => i.kind === "frame" && i.target === target && i.chosen && i.status === "done");
      const ready = shot && frame ? await readyOf(film, shot, frame.id).catch(() => null) : null;
      return ready ? { target, ready } : null;
    }),
  );
  return found.filter((x): x is { target: string; ready: FilmReady } => !!x);
}

/**
 * A storyboard picture was made and looks right: is its shot ready for its video? Worked out now, so the warning is on
 * the picture before anyone makes the videos (only for the chosen picture of a film's filmed shot).
 */
export async function readyAfterPicture(filmId: string, frameId: string): Promise<void> {
  const film = await getFilm(filmId);
  const frame = film?.items.find((i) => i.id === frameId);
  const shot = frame && film?.plan?.shots.find((s) => s.id === frame.target);
  if (!film || film.kind !== "film" || !frame?.chosen || !shot) return;
  await readyOf(film, shot, frameId);
}
