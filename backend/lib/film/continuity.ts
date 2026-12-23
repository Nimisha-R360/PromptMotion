import "server-only";
import fs from "node:fs";
import { z } from "zod";
import { visionJson, VisionUnavailableError } from "@agents/gateway/vision";
import { dataBlock, DATA_RULE } from "@agents/injection";
import { definePrompt } from "@agents/prompts";
import { framesAt, visionImage } from "@/lib/media-frames";
import { chosenItem, type FilmItemRow } from "./data";
import { checkBrief } from "./plan";
import { isGraphicShot, isScreenShot, type Film, type FilmCharacter, type FilmContinuityIssue, type FilmPlan, type FilmShot } from "./types";

/**
 * The continuity tool of AI videos (only films: not pictures, not the slide studio). Video models drift: a face, a
 * jacket's colour or a product changes between shots, a card in her hand in one shot is gone in the next. Three parts:
 *
 *  1. continuitySheet() · before anything is made, no model: what each shot must keep from the shot before (the same
 *     people with the same face and clothes, the same products), who is NOT in it, how many people act. Added to every
 *     storyboard picture's and video's prompt (generate.ts), so it works with the local model too.
 *  2. checkPhase() · after a whole phase is made (every storyboard picture, then every video): ONE look at all the shots
 *     together, with the characters' pictures as the reference, for drift between shots and, in videos, how each shot
 *     ends and flows into the next. generate.ts makes each flagged shot once more with the fix, looks again, then the
 *     flow moves on (problems left are only reported).
 *  3. checkFinal() · after the film is put together (export.ts): the critic looks at the finished video, one moment of
 *     each shot, and its findings come with the export.
 *
 * Looking needs a model that can see (Claude or ChatGPT, the critic's vision model): without one, parts 2 and 3 are
 * skipped and say so; nothing is ever blocked by the tool itself.
 */

// ───────────── 1 · the continuity sheet (no model) ─────────────

const filmed = (s: FilmShot) => !isScreenShot(s) && !isGraphicShot(s);
const who = (plan: FilmPlan, ids: string[]) => ids.map((id) => plan.characters.find((c) => c.id === id)).filter((c): c is FilmCharacter => !!c && c.kind !== "place");

/** the filmed shot before this one (app screens and graphics are skipped: nothing carries over through them) */
export function shotBefore(plan: FilmPlan, shotId: string): FilmShot | null {
  const i = plan.shots.findIndex((s) => s.id === shotId);
  for (let j = i - 1; j >= 0; j--) if (filmed(plan.shots[j])) return plan.shots[j];
  return null;
}

/** What a shot must keep from the shot before, and who must not be in it: plain sentences for the image / video model. */
export function continuitySheet(plan: FilmPlan, shot: FilmShot): string {
  const here = who(plan, shot.cast);
  const people = here.filter((c) => c.kind === "person" || c.kind === "character");
  const lines: string[] = [];
  if (people.length) lines.push(`Exactly ${people.length === 1 ? "one person acts" : `${people.length} people act`} in this shot: ${people.map((c) => c.name).join(", ")}; nobody else takes part.`);
  const prev = shotBefore(plan, shot.id);
  if (prev) {
    const before = new Set(prev.cast);
    const stay = here.filter((c) => before.has(c.id));
    const gone = who(plan, prev.cast).filter((c) => !shot.cast.includes(c.id));
    const samePeople = stay.filter((c) => c.kind !== "product");
    const sameThings = stay.filter((c) => c.kind === "product");
    if (samePeople.length)
      lines.push(`${samePeople.map((c) => c.name).join(" and ")} ${samePeople.length === 1 ? "looks" : "look"} exactly as in the shot before: the same face, hair, body, clothes and colours.`);
    for (const c of sameThings) lines.push(`The ${c.name} is the same object as in the shot before: the same shape, size, colours and material.`);
    if (gone.length) lines.push(`Not in this shot: ${gone.map((c) => c.name).join(", ")}.`);
    if (prev.place && prev.place === shot.place) lines.push("The same place as the shot before: the room, furniture and light are unchanged.");
  }
  return lines.join(" ");
}

// ───────────── 2 · the look at a whole phase ─────────────

export const FILM_CONTINUITY = definePrompt({
  id: "film-continuity",
  version: 1,
  system: `You are the continuity supervisor of an AI video. You see the REFERENCE PICTURES of the film's characters, products and places, then every SHOT of the film in order (a storyboard picture, or the START and END moments of a video clip), each labelled with its shot id, and what each shot should show. Video models drift between shots: find where they did. Report only what a viewer would notice; never invent problems; when unsure, pass.

Check, shot by shot:
- identity: every person or character looks like their reference picture and like themselves in the other shots: the same face, hair, body, clothes and colours.
- objects: every product or object looks like its reference and stays the same object from shot to shot (shape, size, colour, material); nothing a shot needs is missing; nothing that should be gone (or in someone else's hand) is still there.
- people: nobody is missing, nobody extra takes part, no extra or missing limbs.
- flow (video clips): a shot's START continues from the END of the shot before when the shot says it follows on: the same place, light, clothes, and things where they were left. Within one clip, START and END show the same people and objects (one may move, none may change into something else).

Ignore: small background details, screens or lights changing what they show, tiny print, camera framing changing between shots, the action itself moving on.

Answer issues: one entry per shot with a real problem (at most one per shot), each { shot: its id, note: what is wrong in at most 20 words, fix: ONE sentence telling the image or video model what the corrected shot must show, written positively as what IS there }. Return no issues when the film is consistent.
${DATA_RULE}`,
});

const ANSWER = z.object({ issues: z.array(z.object({ shot: z.string(), note: z.string(), fix: z.string() })) });

/** at most this many shots in one look (the pictures of more would be too small to judge faces) */
const MAX_SHOTS = 10;
/** at most this many reference pictures (characters, products and places) */
const MAX_REFS = 6;

export interface PhaseResult {
  status: "passed" | "failed" | "skipped";
  issues: FilmContinuityIssue[];
  note: string | null;
}

type Image = { label: string; data: Buffer; mime: string };

/** the reference pictures: each character's, product's and place's chosen picture (people first) */
async function references(film: Film, shots: FilmShot[]): Promise<{ images: Image[]; text: string[] }> {
  const plan = film.plan!;
  const ids = [...new Set(shots.flatMap((s) => [...s.cast, ...(s.place ? [s.place] : [])]))];
  const order = { person: 0, character: 0, product: 1, place: 2 } as const;
  const chars = ids
    .map((id) => plan.characters.find((c) => c.id === id))
    .filter((c): c is FilmCharacter => !!c)
    .sort((a, b) => order[a.kind] - order[b.kind]);
  const images: Image[] = [];
  const text: string[] = [];
  for (const c of chars) {
    if (images.length >= MAX_REFS) break;
    const look = await chosenItem(film.id, "look", c.id);
    if (!look?.file || !fs.existsSync(look.file)) continue;
    const f = await visionImage(await fs.promises.readFile(look.file));
    images.push({ label: `REFERENCE · ${c.name} (${c.kind}):`, data: f.data, mime: f.mime });
    text.push(`${c.name} (${c.kind}): ${c.look || c.kind}`);
  }
  return { images, text };
}

/** the moments of a clip the look uses: just after it starts, and just before it ends */
export const clipEnds = (seconds: number | null): [number, number] => {
  const len = seconds && seconds > 0 ? seconds : 4;
  return [0.1, Math.max(0.2, Math.round((len - 0.15) * 100) / 100)];
};

/**
 * Look at a whole phase: every filmed shot's chosen storyboard picture ("frame"), or the start and end of every
 * chosen video ("clip"), against the reference pictures. Shots made as practice stand-ins aren't looked at.
 */
export async function checkPhase(film: Film, phase: "frame" | "clip"): Promise<PhaseResult> {
  const plan = film.plan;
  if (!plan) return { status: "skipped", issues: [], note: "There's no shot list." };
  const made: { shot: FilmShot; row: FilmItemRow }[] = [];
  for (const shot of plan.shots.filter(filmed)) {
    const row = await chosenItem(film.id, phase, shot.id);
    if (row?.status === "done" && row.file && row.source === "kie" && fs.existsSync(row.file)) made.push({ shot, row });
  }
  if (made.length < 1) return { status: "skipped", issues: [], note: "Nothing made by an AI model to look at (practice stand-ins and graphic shots are skipped)." };
  const shots = made.slice(0, MAX_SHOTS);
  let images: Image[];
  let refText: string[];
  try {
    const refs = await references(film, shots.map((m) => m.shot));
    images = [...refs.images];
    refText = refs.text;
    for (const { shot, row } of shots) {
      if (phase === "frame") {
        const f = await visionImage(await fs.promises.readFile(row.file!));
        images.push({ label: `SHOT ${shot.id} · storyboard picture:`, data: f.data, mime: f.mime });
      } else {
        const [start, end] = await framesAt(row.file!, clipEnds(row.seconds === null ? null : Number(row.seconds)));
        images.push({ label: `SHOT ${shot.id} · START of the video:`, data: start.data, mime: start.mime });
        images.push({ label: `SHOT ${shot.id} · END of the video:`, data: end.data, mime: end.mime });
      }
    }
  } catch (e) {
    return { status: "skipped", issues: [], note: `Couldn't read the ${phase === "frame" ? "pictures" : "videos"}: ${(e as Error).message}` };
  }
  const briefs = shots.map(({ shot }) => `SHOT ${shot.id}:\n${checkBrief(plan, shot)}`).join("\n\n");
  const ask = [
    phase === "frame" ? "Check the storyboard pictures of this film for drift between shots." : "Check the video clips of this film (the START and END of each) for drift between shots and how each shot flows into the next.",
    refText.length ? `The reference pictures show: ${refText.join("; ")}.` : "There are no reference pictures: compare the shots with each other.",
    dataBlock("The shots", briefs),
    made.length > shots.length ? `(Only the first ${shots.length} of ${made.length} shots are shown.)` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return look(ask, images, new Set(shots.map((m) => m.shot.id)));
}

async function look(text: string, images: Image[], shotIds: Set<string>): Promise<PhaseResult> {
  try {
    const answer = await visionJson({ prompt: FILM_CONTINUITY, text, images, schema: ANSWER, purpose: "other", agent: "critic", maxTokens: 8_000, detail: "high" });
    return verdictOf(answer, shotIds);
  } catch (e) {
    if (e instanceof VisionUnavailableError)
      return { status: "skipped", issues: [], note: "no AI that can look at pictures is selected. Choose Claude or ChatGPT for the critic in the admin console." };
    return { status: "skipped", issues: [], note: `The check couldn't run: ${(e as Error).message}` };
  }
}

/** the model's answer as a result: only issues about shots it was shown, one per shot, trimmed */
export function verdictOf(answer: z.infer<typeof ANSWER>, shotIds: Set<string>): PhaseResult {
  const seen = new Set<string>();
  const issues: FilmContinuityIssue[] = [];
  for (const i of answer.issues ?? []) {
    const shot = i.shot.trim().replace(/^shot\s+/i, "");
    if (!shotIds.has(shot) || seen.has(shot) || !i.note.trim()) continue;
    seen.add(shot);
    issues.push({ shot, note: i.note.trim().slice(0, 200), fix: i.fix.trim().slice(0, 400) || i.note.trim().slice(0, 400) });
  }
  return issues.length ? { status: "failed", issues, note: null } : { status: "passed", issues: [], note: null };
}

// ───────────── 3 · the critic's look at the finished film ─────────────

/**
 * The finished video: one moment from the middle of each shot (its place on the film's timeline), checked the same
 * way against the reference pictures. `moments`: the shot id and the second of the film to look at.
 */
export async function checkFinal(film: Film, file: string, moments: { shot: string; at: number }[]): Promise<PhaseResult> {
  const plan = film.plan;
  if (!plan) return { status: "skipped", issues: [], note: "There's no shot list." };
  const shown = moments.filter((m) => {
    const s = plan.shots.find((x) => x.id === m.shot);
    return !!s && filmed(s);
  }).slice(0, MAX_SHOTS);
  if (!shown.length) return { status: "skipped", issues: [], note: "No filmed shots to look at." };
  let images: Image[];
  let refText: string[];
  try {
    const refs = await references(film, shown.map((m) => plan.shots.find((s) => s.id === m.shot)!));
    images = [...refs.images];
    refText = refs.text;
    const frames = await framesAt(file, shown.map((m) => m.at));
    shown.forEach((m, i) => images.push({ label: `SHOT ${m.shot} · from the finished video (${m.at.toFixed(1)} s):`, data: frames[i].data, mime: frames[i].mime }));
  } catch (e) {
    return { status: "skipped", issues: [], note: `Couldn't read the finished video: ${(e as Error).message}` };
  }
  const briefs = shown.map((m) => `SHOT ${m.shot}:\n${checkBrief(plan, plan.shots.find((s) => s.id === m.shot)!)}`).join("\n\n");
  return look(
    [
      "This is the FINISHED film, one moment of each shot. Check it for drift between shots: the same people with the same face and clothes, the same objects, and nobody missing or extra.",
      refText.length ? `The reference pictures show: ${refText.join("; ")}.` : "There are no reference pictures: compare the shots with each other.",
      dataBlock("The shots", briefs),
    ].join("\n\n"),
    images,
    new Set(shown.map((m) => m.shot)),
  );
}
