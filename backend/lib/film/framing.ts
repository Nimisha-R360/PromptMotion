import "server-only";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { visionJson } from "@agents/gateway/vision";
import { dataBlock } from "@agents/injection";
import { LAYOUT_FROM_PICTURE, SHOT_FRAMING } from "@agents/prompts/library";
import { visionImage } from "@/lib/media-frames";
import { chosenItem, filmDir, getFilm, updateFilm, type FilmItemRow } from "./data";
import { checkBrief, framingBox, type FramingBox } from "./plan";
import type { Film, FilmShot } from "./types";

/**
 * Keeping a place the same in every storyboard picture made there. Each picture is made separately, and asked to copy
 * a room from a reference, the image model copies it well at the same framing but invents a new room for a closer
 * view (an office's one long shared desk became separate desks in rows for the medium shots). So:
 *
 *  - matchLayout: the director writes a place's floor plan before the place's picture exists, and the picture model
 *    draws the furniture its own way. The vision model rewrites the floor plan to describe the picture (who sits where
 *    stays), once per picture, so the words and the picture never describe two different rooms.
 *  - framingFor: a later shot in the place is cut out of the scene's first picture (the vision model chooses the part
 *    this shot shows) and the image model redraws that part with the people changed, so the furniture can't move.
 *
 * Both use the vision model the checker uses (the active provider's cheaper model; no kie.ai credits). When it can't
 * run, pictures are made as before, from references.
 */

declare global {
  /** per film: changes to its plan made here, one at a time (kept across dev-server reloads) */
  var __pmFilmFraming: Map<string, Promise<unknown>> | undefined;
}
const queues = (globalThis.__pmFilmFraming ??= new Map());
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(key, next);
  void next.finally(() => queues.get(key) === next && queues.delete(key)).catch(() => {});
  return next;
}

const names = (text: string, people: string[]) => people.filter((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text));

/**
 * Make a place's floor plan describe its chosen picture (once per picture: `layoutFrom` remembers which). Changes
 * `film.plan` in place, so the next pictures of the same run use it, and saves it. A floor plan the person changed
 * meanwhile is left alone; one that would lose a name keeps the director's words.
 */
export async function matchLayout(film: Film, placeId: string): Promise<void> {
  const place = film.plan?.characters.find((c) => c.id === placeId && c.kind === "place");
  if (!place?.layout) return;
  const look = await chosenItem(film.id, "look", place.id);
  if (!look?.file || look.status !== "done" || place.layoutFrom === look.id) return;
  await serial(film.id, async () => {
    // another shot of this place matched it while this one waited
    if (place.layoutFrom === look.id) return;
    const planned = place.layout!;
    let layout = "";
    try {
      const picture = await visionImage(await fs.promises.readFile(look.file!));
      const answer = await visionJson({
        prompt: LAYOUT_FROM_PICTURE,
        text: ["Rewrite this place's floor plan so it describes its picture.", dataBlock("The place", `${place.name}: ${place.look}`), dataBlock("Planned floor plan", planned)].join("\n\n"),
        images: [{ label: `The picture of ${place.name}:`, data: picture.data, mime: picture.mime }],
        schema: z.object({ layout: z.string() }),
        purpose: "other",
        agent: "continuity",
        maxTokens: 6_000,
        detail: "high",
      });
      layout = answer.layout.replace(/\s+/g, " ").trim().slice(0, 600);
    } catch (e) {
      // pictures are made from the director's floor plan, as before; tried again next time
      console.warn(`[film] couldn't match ${place.name}'s floor plan to its picture: ${(e as Error).message}`);
      return;
    }
    const people = (film.plan?.characters ?? []).filter((c) => c.kind === "person" || c.kind === "character").map((c) => c.name);
    const lost = names(planned, people).filter((n) => !names(layout, [n]).length);
    if (!layout || lost.length) {
      console.warn(`[film] ${place.name}'s floor plan from its picture ${layout ? `left out ${lost.join(", ")}` : "was empty"}: the director's is kept`);
      layout = planned;
    }
    // saved on the freshest plan: the chat may have changed something else meanwhile
    const fresh = await getFilm(film.id);
    const target = fresh?.plan?.characters.find((c) => c.id === place.id && c.kind === "place");
    if (!fresh?.plan || !target || target.layout !== planned) return;
    target.layout = layout;
    target.layoutFrom = look.id;
    await updateFilm(film.id, { plan: fresh.plan });
    place.layout = layout;
    place.layoutFrom = look.id;
  });
}

/** a later shot that couldn't be cut from the scene's first picture: made from references instead, and why */
export interface Skipped {
  skipped: string;
}

export interface Framing {
  box: FramingBox;
  /** what the box shows (the vision model's words) */
  reason: string;
  /** the cut-out part, the same size as the first picture; null: the whole first picture */
  file: string | null;
}

/**
 * The part of the scene's first picture (`first`) that `shot` shows, cut out and enlarged to the first picture's size
 * (saved as `framing-<itemId>.jpg` in the film's folder). `{ skipped }` when the shot can't be cut from it (it looks at
 * another side of the place) or the vision model couldn't answer (tried twice): the picture is then made from references.
 */
export async function framingFor(film: Film, shot: FilmShot, first: Pick<FilmItemRow, "id" | "file">, itemId: string): Promise<Framing | Skipped> {
  if (!film.plan || !first.file) return { skipped: "the scene's first picture is missing" };
  try {
    const picture = await withGrid((await visionImage(await fs.promises.readFile(first.file))).data);
    // one more try: a failed call here quietly made the picture from references, the way a room drifts
    const ask = () =>
      visionJson({
        prompt: SHOT_FRAMING,
        text: ["Choose the box in the first shot's picture that this later shot shows.", dataBlock("The later shot", checkBrief(film.plan!, shot))].join("\n\n"),
        images: [{ label: "The first shot of the scene, with the grid:", data: picture, mime: "image/jpeg" }],
        schema: z.object({ spots: z.string(), fits: z.boolean(), left: z.number(), top: z.number(), size: z.number(), reason: z.string() }),
        purpose: "other",
        agent: "continuity",
        maxTokens: 6_000,
        detail: "high",
      });
    const answer = await ask().catch(() => ask());
    const box = framingBox(answer);
    if (!box) return { skipped: `this shot looks at another side of the place${answer.reason ? `: ${answer.reason.replace(/\s+/g, " ").trim().slice(0, 160)}` : ""}` };
    const reason = answer.reason.replace(/\s+/g, " ").trim().slice(0, 200);
    if (box.size === 1) return { box, reason, file: null };
    const file = path.join(filmDir(film.id), `framing-${itemId}.jpg`);
    await cutOut(first.file, box, file);
    return { box, reason, file };
  } catch (e) {
    console.warn(`[film] couldn't frame ${shot.id} from the scene's first picture: ${(e as Error).message}`);
    return { skipped: `the check of where it sits in the first picture failed (${(e as Error).message.slice(0, 120)})` };
  }
}

/**
 * A picture with a light grid drawn over it, lines at every tenth of its width and height labelled 0.1 to 0.9 along
 * the top and left edges: the vision model reads positions from it instead of guessing them.
 */
export async function withGrid(jpeg: Buffer): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(jpeg).metadata();
  if (!width || !height) throw new Error("the picture can't be read");
  const font = Math.max(12, Math.round(height / 32));
  const parts: string[] = [];
  for (let i = 1; i < 10; i++) {
    const x = Math.round((width * i) / 10);
    const y = Math.round((height * i) / 10);
    const label = `0.${i}`;
    parts.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${height}"/><line x1="0" y1="${y}" x2="${width}" y2="${y}"/>`,
      `<text x="${x + 3}" y="${font + 2}">${label}</text><text x="3" y="${y - 4}">${label}</text>`,
    );
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g stroke="#ffff00" stroke-opacity="0.55" stroke-width="1.5" fill="#ffff00" font-family="sans-serif" font-weight="bold" font-size="${font}" paint-order="stroke">${parts.join("")}</g></svg>`;
  return sharp(jpeg).composite([{ input: Buffer.from(svg), left: 0, top: 0 }]).jpeg({ quality: 85 }).toBuffer();
}

/** `box` of the picture `src`, enlarged back to the picture's size, as a JPEG at `out` */
export async function cutOut(src: string, box: FramingBox, out: string): Promise<void> {
  const { width = 0, height = 0 } = await sharp(src).metadata();
  if (!width || !height) throw new Error("the first picture can't be read");
  const w = Math.max(1, Math.round(box.size * width));
  const h = Math.max(1, Math.round(box.size * height));
  const left = Math.min(width - w, Math.max(0, Math.round(box.left * width)));
  const top = Math.min(height - h, Math.max(0, Math.round(box.top * height)));
  await fs.promises.mkdir(path.dirname(out), { recursive: true });
  await sharp(src).extract({ left, top, width: w, height: h }).resize(width, height, { kernel: "lanczos3" }).jpeg({ quality: 92 }).toFile(out);
}
