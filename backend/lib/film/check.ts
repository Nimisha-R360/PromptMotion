import "server-only";
import fs from "node:fs";
import { z } from "zod";
import { visionJson, VisionUnavailableError } from "@agents/gateway/vision";
import { dataBlock } from "@agents/injection";
import { SHOT_CHECK } from "@agents/prompts/library";
import { frameGrid, framesAt, visionImage } from "@/lib/media-frames";
import { saveCheck, type FilmItemRow } from "./data";
import { checkBrief, checkMoments, checkVerdict } from "./plan";
import { CLIP_CHECKS, FRAME_CHECKS, type Film, type FilmCheckIssue } from "./types";

/**
 * The checker: a storyboard picture or a video that was made is looked at by the vision model the critic uses (the
 * active cloud provider's cheaper model, e.g. Claude Haiku / GPT mini; no kie.ai credits) and compared with its shot:
 * the right people and objects, nothing extra, where they should be, no text; in a video also each action once,
 * objects that stay the same, one continuous shot. One call per item: the picture, or one frame a second of the video.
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
  const skip = async (note: string): Promise<CheckOutcome> => {
    await saveCheck(row.id, { status: "skipped", note: note.slice(0, 300) });
    return { status: "skipped", issues: [], fix: null };
  };
  const shot = film.plan?.shots.find((s) => s.id === row.target);
  if (!film.plan || !shot) return skip("This shot is no longer in the shot list.");
  if (!row.file) return skip("Its file is missing.");
  await saveCheck(row.id, { status: "running" });

  const clip = row.kind === "clip";
  const ids = clip ? CLIP_CHECKS : FRAME_CHECKS;
  const seconds = row.seconds === null ? null : Number(row.seconds);
  let images: { label: string; data: Buffer; mime: string }[];
  try {
    if (clip) {
      images = [];
      for (const group of checkMoments(seconds)) {
        const grid = await frameGrid((await framesAt(row.file, group)).map((f) => f.data));
        images.push({ label: `From ${group[0].toFixed(2)} s to ${group[group.length - 1].toFixed(2)} s (four moments a quarter of a second apart: top left, top right, bottom left, bottom right):`, data: grid.data, mime: grid.mime });
      }
    } else {
      const f = await visionImage(await fs.promises.readFile(row.file));
      images = [{ label: "The storyboard picture:", data: f.data, mime: f.mime }];
    }
  } catch (e) {
    return skip(`Couldn't read the ${clip ? "video" : "picture"}: ${(e as Error).message}`);
  }

  const shape: Record<string, z.ZodType> = {};
  for (const id of ids) shape[id] = VERDICT;
  shape.fix = z.string();
  try {
    const answer = await visionJson({
      prompt: SHOT_CHECK,
      text: [
        clip
          ? `Check this ${seconds ?? shot.seconds}-second video clip against its shot: ${images.length} pictures in time order, each a grid of four moments a quarter of a second apart. Compare the moments with each other too: a thing that disappears, appears or changes between two of them is a problem.`
          : "Check this storyboard picture against its shot.",
        dataBlock("The shot", checkBrief(film.plan, shot)),
        `Answer these checks only: ${ids.join(", ")}. Then fix.`,
      ].join("\n\n"),
      images,
      schema: z.object(shape) as z.ZodType<Record<string, unknown>>,
      purpose: "other",
      agent: "critic",
      // a reasoning model compares up to 12 grids (48 moments) with the shot: room to think (2000 was cut off), and
      // pictures sharp enough to see a card in a hand
      maxTokens: 12_000,
      detail: "high",
    });
    const verdict = checkVerdict(answer, ids);
    await saveCheck(row.id, verdict);
    return verdict;
  } catch (e) {
    if (e instanceof VisionUnavailableError) return skip("No AI that can look at pictures is selected: choose Claude or ChatGPT in the model settings.");
    return skip(`The check couldn't run: ${(e as Error).message}`);
  }
}
