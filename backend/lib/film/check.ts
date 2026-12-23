import "server-only";
import fs from "node:fs";
import { z } from "zod";
import { visionJson, VisionUnavailableError } from "@agents/gateway/vision";
import { dataBlock } from "@agents/injection";
import { HEADCOUNT_CHECK, PROPS_CHECK, SHOT_CHECK, SOLID_CHECK, STORY_CHECK } from "@agents/prompts/library";
import { frameGrid, framesAt, visionImage } from "@/lib/media-frames";
import { saveCheck, type FilmItemRow } from "./data";
import { propsLook as propsLookAt } from "./props-check";
import { backgroundPeople, checkBrief, checkMoments, checkVerdict, headcountVerdict, solidMoments, storyVerdict, withLook } from "./plan";
import { CLIP_CHECKS, FRAME_CHECKS, type Film, type FilmCheckIssue } from "./types";

/**
 * The checker: a storyboard picture or a video that was made is looked at by the vision model the critic uses (the
 * active cloud provider's cheaper model, e.g. Claude Haiku / GPT mini; no kie.ai credits) and compared with its shot:
 * the right people and objects, nothing extra, where they should be, nothing physically impossible, no text; in a
 * video also each action once, objects that stay the same, one continuous shot. It doesn't compare a picture's room
 * with the scene's first picture: asked to, both the cheap and the main vision model called an office whose one long
 * shared desk had become separate desks in rows "the same layout" (5 of 5). Later pictures in a place are cut out of
 * the first one instead (framing.ts). One call for a picture; a video gets
 * two at once: the shot checks, and a second look only for bodies that turn see-through or pass through furniture
 * (SOLID_CHECK) on full-size frames every half second, which the cheap model misses among the other checks. A
 * fourth look (STORY_CHECK) follows the action step by step on the same frames: who goes where, in which order, and
 * nothing moving by itself (among the other checks a man walking into the flat instead of out of its door passed).
 *
 * It never blocks anything: when it can't run (no vision model, no ffmpeg, the call failed) the item is marked "not
 * checked" and everything works as before. What happens with a problem is decided by the caller (generate.ts).
 */

export interface CheckOutcome {
  status: "passed" | "failed" | "skipped";
  issues: FilmCheckIssue[];
  /** failed: what a corrected version must show */
  fix: string | null;
}

const VERDICT = z.object({ ok: z.boolean(), reason: z.string() });

/** check a finished storyboard picture or video against its shot; the verdict is saved on the item */
export async function checkItem(film: Film, row: FilmItemRow): Promise<CheckOutcome> {
  if (film.plan?.shots.some((s) => s.id === row.target) && row.file) await saveCheck(row.id, { status: "running" });
  const verdict = await judgeItem(film, row);
  await saveCheck(row.id, verdict.status === "skipped" ? { status: "skipped", note: verdict.note.slice(0, 300) } : verdict);
  return { status: verdict.status, issues: verdict.issues, fix: verdict.fix };
}

/** the checker's verdict on a picture or video, without saving it (checkItem saves; a script can compare prompts) */
export async function judgeItem(film: Film, row: Pick<FilmItemRow, "kind" | "target" | "file" | "seconds">, opts: { model?: string } = {}): Promise<CheckOutcome & { note: string }> {
  const skip = async (note: string) => ({ status: "skipped" as const, issues: [], fix: null, note });
  const shot = film.plan?.shots.find((s) => s.id === row.target);
  if (!film.plan || !shot) return skip("This shot is no longer in the shot list.");
  if (!row.file) return skip("Its file is missing.");

  const clip = row.kind === "clip";
  const ids = clip ? CLIP_CHECKS : FRAME_CHECKS;
  const seconds = row.seconds === null ? null : Number(row.seconds);
  let images: { label: string; data: Buffer; mime: string }[];
  let frames: { label: string; data: Buffer; mime: string }[] = [];
  try {
    if (clip) {
      images = [];
      for (const group of checkMoments(seconds)) {
        const grid = await frameGrid((await framesAt(row.file, group)).map((f) => f.data));
        images.push({ label: `From ${group[0].toFixed(2)} s to ${group[group.length - 1].toFixed(2)} s (four moments a quarter of a second apart: top left, top right, bottom left, bottom right):`, data: grid.data, mime: grid.mime });
      }
      const at = solidMoments(seconds);
      frames = (await framesAt(row.file, at)).map((f, i) => ({ label: `At ${at[i].toFixed(2)} s:`, data: f.data, mime: f.mime }));
    } else {
      const f = await visionImage(await fs.promises.readFile(row.file));
      images = [{ label: "The storyboard picture:", data: f.data, mime: f.mime }];
    }
  } catch (e) {
    return skip(`Couldn't read the ${clip ? "video" : "picture"}: ${(e as Error).message}`);
  }

  // "props" (and a video's "solid", "headcount" and "story") are answered by their own looks (below)
  const ownLooks: string[] = clip ? ["solid", "props", "headcount", "story"] : ["props"];
  const asked = ids.filter((id) => !ownLooks.includes(id));
  const shape: Record<string, z.ZodType> = {};
  for (const id of asked) shape[id] = VERDICT;
  shape.fix = z.string();
  try {
    // the second and third looks: the same full-size frames, each asked one thing
    const extraLook = <K extends "solid" | "props">(id: K, prompt: typeof SOLID_CHECK, text: string) =>
      clip
        ? visionJson({
            prompt,
            text,
            images: frames,
            schema: z.object({ [id]: VERDICT, fix: z.string() }) as unknown as z.ZodType<{ [P in K]: { ok: boolean; reason: string } } & { fix: string }>,
            purpose: "other",
            agent: "critic",
            maxTokens: 6_000,
            detail: "high",
            model: opts.model,
          }).catch((e) => {
            // the shot checks still count without it
            console.warn(`[check] the ${id} look at ${row.kind} ${row.target} couldn't run: ${(e as Error).message}`);
            return null;
          })
        : Promise.resolve(null);
    // who is in each frame (a frame a second, at most 10), compared with who the shot has
    const people = [...film.plan.characters.filter((c) => shot.cast.includes(c.id) && (c.kind === "person" || c.kind === "character")), ...backgroundPeople(film.plan, shot)];
    const every = Math.max(1, Math.ceil(frames.length / 10));
    const countFrames = frames.filter((_, i) => i % every === 0);
    const headcountLook =
      clip && people.length && countFrames.length
        ? visionJson({
            prompt: HEADCOUNT_CHECK,
            text: ["List the people in each frame.", dataBlock("People who may be in the shot", people.map((p) => `${p.name}: ${p.look}`).join("\n"))].join("\n\n"),
            images: countFrames,
            schema: z.object({ frames: z.array(z.object({ second: z.number(), people: z.array(z.object({ who: z.string(), where: z.string() })) })) }),
            purpose: "other",
            agent: "critic",
            maxTokens: 8_000,
            detail: "high",
            model: opts.model,
          })
            .then((a) => headcountVerdict(a.frames, people.map((p) => p.name)))
            .catch((e) => {
              console.warn(`[check] the headcount look at ${row.kind} ${row.target} couldn't run: ${(e as Error).message}`);
              return null;
            })
        : Promise.resolve(null);
    const framesNote = `${frames.length} frames in time order, about half a second apart`;
    const solidLook = extraLook("solid", SOLID_CHECK, `Check this ${seconds ?? shot.seconds}-second video clip: ${framesNote}.`);
    // what happens, step by step, against the shot's action (the same frames)
    const storyLook = clip
      ? visionJson({
          prompt: STORY_CHECK,
          text: [`Check this ${seconds ?? shot.seconds}-second video clip: ${framesNote}.`, dataBlock("The shot", checkBrief(film.plan, shot))].join("\n\n"),
          images: frames,
          schema: z.object({
            steps: z.array(z.object({ step: z.string(), seen: z.enum(["as written", "differently", "not seen"]), what: z.string() })),
            moving_by_itself: z.array(z.string()),
            unscripted: z.array(z.string()),
            fix: z.string(),
          }),
          purpose: "other",
          agent: "critic",
          maxTokens: 8_000,
          detail: "high",
          model: opts.model,
        })
          .then(storyVerdict)
          .catch((e) => {
            console.warn(`[check] the story look at ${row.kind} ${row.target} couldn't run: ${(e as Error).message}`);
            return null;
          })
      : Promise.resolve(null);
    // each person's listed things counted in close-ups of their spot (props-check.ts); a shot without a list: a video
    // is still looked at for hands miming with something that isn't there
    const propsLook = shot.props?.length
      ? propsLookAt(film, shot, clip ? { kind: "clip", file: row.file, seconds } : { kind: "picture", file: row.file }, opts)
      : extraLook("props", PROPS_CHECK, [`Check this ${seconds ?? shot.seconds}-second video clip: ${framesNote}.`, dataBlock("The shot", checkBrief(film.plan, shot))].join("\n\n"));
    const answer = await visionJson({
      prompt: SHOT_CHECK,
      text: [
        clip
          ? `Check this ${seconds ?? shot.seconds}-second video clip against its shot: ${images.length} pictures in time order, each a grid of four moments a quarter of a second apart. Compare the moments with each other too: a thing that disappears, appears or changes between two of them is a problem.`
          : "Check this storyboard picture against its shot.",
        dataBlock("The shot", checkBrief(film.plan, shot)),
        `Answer these checks only: ${asked.join(", ")}. Then fix.`,
      ].join("\n\n"),
      images,
      schema: z.object(shape) as z.ZodType<Record<string, unknown>>,
      purpose: "other",
      agent: "critic",
      // a reasoning model compares up to 12 grids (48 moments) with the shot: room to think (2000 was cut off), and
      // pictures sharp enough to see a card in a hand
      maxTokens: 12_000,
      detail: "high",
      model: opts.model,
    });
    const looks = withLook(withLook(withLook(withLook(answer, "solid", await solidLook), "props", await propsLook), "headcount", await headcountLook), "story", await storyLook);
    return { ...checkVerdict(looks, ids), note: "" };
  } catch (e) {
    if (e instanceof VisionUnavailableError) return skip("No AI that can look at pictures is selected: choose Claude or ChatGPT in the model settings.");
    return skip(`The check couldn't run: ${(e as Error).message}`);
  }
}
