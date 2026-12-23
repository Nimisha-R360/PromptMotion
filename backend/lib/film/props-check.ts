import "server-only";
import fs from "node:fs";
import sharp from "sharp";
import { z } from "zod";
import { visionJson } from "@agents/gateway/vision";
import { dataBlock } from "@agents/injection";
import { PROPS_COUNT, PROPS_SPOTS } from "@agents/prompts/library";
import { framesAt, visionImage } from "@/lib/media-frames";
import { withGrid } from "./framing";
import { checkBrief, propThings, propsVerdict, SHARED_THINGS, spotBox, withoutColours, type FramingBox, type PropsMoment, type PropThing } from "./plan";
import type { Film, FilmShot } from "./types";

/**
 * The checker's props look: each person's things (FilmShot.props) counted in a storyboard picture or a video, and
 * the things on the tables and shelves that are nobody's own (found by the area that holds them, then counted alike).
 *
 * The other looks see the whole frame shrunk to 1024 px, where a person at the back of a wide office shot is about
 * 60 px tall: a pen or hands typing on papers can't be seen. So: the vision model first finds each person's spot in
 * the first picture (on a grid, PROPS_SPOTS), each spot is cut out of the full-size picture or moments and enlarged,
 * and the vision model counts each person's listed things in their own close-ups (PROPS_COUNT). The code compares the
 * counts (propsVerdict). A camera that moves: the spots would drift, so the whole frame is used for everyone.
 *
 * Two vision calls, no kie.ai credits. null when there's nothing to count or the look couldn't run (the other checks
 * still count).
 */

/** frames as big as this, to cut each spot from (a video is 1280 wide; a storyboard picture can be bigger) */
const FULL_SIDE = 2048;
/** a close-up's width: one moment in a 2 × 2 grid, the grid as wide as the vision model sees */
const CELL_WIDTH = 512;
/** a clip's moments: one a second, at most 8 (two grids a person) */
const MAX_MOMENTS = 8;
const MOVING = /\b(pan|pans|panning|push(es)?|pull(s)?|dolly|track(s|ing)?|zoom(s|ing)?|follow(s|ing)?|orbit(s|ing)?|tilt(s|ing)?|crane|handheld|moves|moving|sweeps?)\b/i;

const SPOTS = z.object({ spots: z.array(z.object({ who: z.string(), left: z.number(), top: z.number(), right: z.number(), bottom: z.number() })) });
// flat rows: nested four deep (person → moment → thing), the cheap vision model answered with the schema itself
const COUNTS = z.object({
  counts: z.array(z.object({ who: z.string(), second: z.number(), thing: z.string(), seen: z.number(), colour: z.string() })),
  others: z.array(z.object({ who: z.string(), second: z.number(), extra: z.string(), mimes: z.string() })),
});

/** the flat rows as each person's moments, in the order of `at` (a row goes to the moment nearest its second) */
export function countsByPerson(rows: z.infer<typeof COUNTS>, names: string[], at: number[]): { who: string; moments: PropsMoment[] }[] {
  const near = (second: number) => at.reduce((best, t, i) => (Math.abs(t - second) < Math.abs(at[best] - second) ? i : best), 0);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  return names.map((who) => ({
    who,
    moments: at.map((_, i) => {
      const other = rows.others.find((r) => same(r.who, who) && near(r.second) === i);
      return {
        things: rows.counts.filter((r) => same(r.who, who) && near(r.second) === i).map((r) => ({ thing: r.thing, seen: r.seen, colour: r.colour })),
        extra: other?.extra ?? "",
        mimes: other?.mimes ?? "",
      };
    }),
  }));
}

type Source = { kind: "picture"; file: string } | { kind: "clip"; file: string; seconds: number | null };

/** a clip's moments for the props look: one a second, inside the clip, at most MAX_MOMENTS spread over it */
export function propsMoments(seconds: number | null): number[] {
  const len = seconds && seconds > 0 ? seconds : 4;
  const last = Math.max(0.1, len - 0.15);
  const n = Math.min(MAX_MOMENTS, Math.max(2, Math.floor(last - 0.1) + 1));
  return Array.from({ length: n }, (_, i) => Math.round((0.1 + (i * (last - 0.1)) / (n - 1)) * 100) / 100);
}

export async function propsLook(film: Film, shot: FilmShot, source: Source, opts: { model?: string } = {}): Promise<{ props: { ok: boolean; reason: string }; fix: string } | null> {
  if (!film.plan) return null;
  // each person with their things, and the shot's place for the things on its tables and shelves that are nobody's
  // own (SHARED_THINGS: found and counted the same way, by the area that holds them)
  const people: { id: string; name: string; look: string; shared: boolean; things: PropThing[] }[] = [];
  for (const p of shot.props ?? []) {
    const c = film.plan.characters.find((x) => x.id === p.who);
    const things = propThings(p.things);
    if (!c || !things.length) continue;
    const shared = c.kind === "place";
    people.push({ id: c.id, name: shared ? SHARED_THINGS : c.name, look: shared ? `the area of the tables, counters or shelves that holds these things: ${p.things}` : c.look, shared, things });
  }
  if (!people.length) return null;
  try {
    const at = source.kind === "clip" ? propsMoments(source.seconds) : [0];
    const pictures =
      source.kind === "clip" ? (await framesAt(source.file, at, undefined, FULL_SIDE)).map((f) => f.data) : [await sharp(await fs.promises.readFile(source.file)).rotate().resize({ width: FULL_SIDE, height: FULL_SIDE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer()];

    // 1. each person's spot in the first picture (the whole picture when the camera moves, or they weren't found)
    const whole: FramingBox = { left: 0, top: 0, size: 1 };
    const boxes = new Map<string, FramingBox>();
    if (!(source.kind === "clip" && MOVING.test(shot.camera))) {
      const grid = await withGrid((await visionImage(pictures[0])).data);
      const answer = await visionJson({
        prompt: PROPS_SPOTS,
        text: ["Find each person's box.", dataBlock("People", people.map((p) => `${p.name}: ${p.look}`).join("\n"))].join("\n\n"),
        images: [{ label: "The picture, with the grid:", data: grid, mime: "image/jpeg" }],
        schema: SPOTS,
        purpose: "other",
        agent: "critic",
        maxTokens: 4_000,
        detail: "high",
        model: opts.model,
      });
      for (const s of answer.spots) {
        const p = people.find((x) => x.name.toLowerCase() === s.who.trim().toLowerCase());
        const box = p ? spotBox(s) : null;
        if (p && box) boxes.set(p.id, box);
      }
    }

    // 2. each person's close-ups: a picture's spot, or a clip's moments in 2 × 2 grids
    const imagesOf = async (p: (typeof people)[number]) => {
      const box = boxes.get(p.id) ?? whole;
      const cells = await Promise.all(pictures.map((pic) => closeUp(pic, box)));
      if (source.kind === "picture") return [{ label: `${p.name}:`, data: cells[0], mime: "image/jpeg" }];
      const out: { label: string; data: Buffer; mime: string }[] = [];
      for (let i = 0; i < cells.length; i += 4) {
        const group = at.slice(i, i + 4);
        out.push({
          label: `${p.name}, at ${group.map((t) => `${t.toFixed(1)} s`).join(", ")} (left to right, top to bottom):`,
          data: await sheet(cells.slice(i, i + 4)),
          mime: "image/jpeg",
        });
      }
      return out;
    };

    // 3. their things counted, then compared here. The things nobody owns are counted on their own, from their own
    // close-ups only: asked with everyone's views (some the whole picture) and the shot's words, the cheap model gave
    // a teal box on the table the colour of a brown box on a shelf, 2 times in 4
    // the model is told each thing without its colour (withoutColours), so it says the colour it sees; the code
    // compares that with the list (propsVerdict). Two things told apart only by colour keep theirs.
    const key = (s: string) => s.trim().toLowerCase();
    const blind = new Map(
      people.map((p) => {
        const names = p.things.map((t) => withoutColours(t.thing));
        return [p.name, p.things.map((t, i) => (names.filter((n) => key(n) === key(names[i])).length > 1 ? t.thing : names[i]))];
      }),
    );
    const listOf = (p: (typeof people)[number]) => {
      const things = p.things.map((t, i) => {
        const notes = [t.count === null ? "" : `planned ${t.count}`, t.where ? `starts ${t.where}` : "", t.inside ? `starts inside the ${withoutColours(t.inside)}` : ""].filter(Boolean);
        return `"${blind.get(p.name)![i]}"${notes.length ? ` (${notes.join(", ")})` : ""}`;
      });
      return `${p.name}${p.shared ? " (on the tables and shelves, nobody's own)" : ""}: ${things.join(", ")}`;
    };
    const countGroup = async (group: typeof people, own: boolean) => {
      if (!group.length) return { counts: [], others: [] };
      const images = (await Promise.all(group.map(imagesOf))).flat();
      return visionJson({
        prompt: PROPS_COUNT,
        text: [
          source.kind === "clip"
            ? `Count ${own ? "each person's things" : "the shared things"} in each of the ${at.length} moments: ${at.map((t) => `${t.toFixed(1)} s`).join(", ")} (use these seconds).`
            : `Count ${own ? "each person's things" : "the shared things"} in this storyboard picture (second 0).`,
          dataBlock(own ? "Each person's list" : "The list", group.map(listOf).join("\n")),
          own ? dataBlock("The shot", checkBrief(film.plan!, shot)) : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        images,
        schema: COUNTS,
        purpose: "other",
        agent: "critic",
        maxTokens: 10_000,
        detail: "high",
        model: opts.model,
      });
    };
    const [own, shared] = await Promise.all([
      countGroup(
        people.filter((p) => !p.shared),
        true,
      ),
      countGroup(
        people.filter((p) => p.shared),
        false,
      ),
    ]);
    // each answer's thing back to its listed words
    const listed = (who: string, thing: string) => {
      const p = people.find((x) => key(x.name) === key(who));
      const i = p ? blind.get(p.name)!.findIndex((n) => key(n) === key(thing)) : -1;
      return p && i >= 0 ? p.things[i].thing : thing;
    };
    // each answer only for whom it was asked: the people's answer also made up a "Shared things" row from the shot's
    // words ("brown cardboard"), which came first and hid the real one
    const isShared = (who: string) => key(who) === key(SHARED_THINGS);
    const rows = <T extends { who: string }>(a: T[], b: T[]) => [...a.filter((r) => !isShared(r.who)), ...b.filter((r) => isShared(r.who))];
    const counted = { counts: rows(own.counts, shared.counts).map((r) => ({ ...r, thing: listed(r.who, r.thing) })), others: rows(own.others, shared.others) };
    const names = people.map((p) => p.name);
    return propsVerdict(
      people.map((p) => ({ name: p.name, things: p.things, shared: p.shared })),
      countsByPerson(counted, names, at),
      at,
    );
  } catch (e) {
    console.warn(`[check] the props look at ${source.kind} ${shot.id} couldn't run: ${(e as Error).message}`);
    return null;
  }
}

/** `box` of `picture`, CELL_WIDTH wide (a picture's close-up: twice that) */
async function closeUp(picture: Buffer, box: FramingBox): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(picture).metadata();
  if (!width || !height) throw new Error("a picture can't be read");
  const w = Math.max(1, Math.round(box.size * width));
  const h = Math.max(1, Math.round(box.size * height));
  const left = Math.min(width - w, Math.max(0, Math.round(box.left * width)));
  const top = Math.min(height - h, Math.max(0, Math.round(box.top * height)));
  return sharp(picture)
    .extract({ left, top, width: w, height: h })
    .resize({ width: CELL_WIDTH * 2, kernel: "lanczos3" })
    .jpeg({ quality: 88 })
    .toBuffer();
}

/** up to four close-ups as one 2 × 2 grid, each CELL_WIDTH wide */
async function sheet(cells: Buffer[]): Promise<Buffer> {
  const tiles = await Promise.all(cells.map((c) => sharp(c).resize({ width: CELL_WIDTH }).toBuffer({ resolveWithObject: true })));
  const h = tiles[0].info.height;
  return sharp({ create: { width: CELL_WIDTH * 2, height: h * 2, channels: 3, background: "#000000" } })
    .composite(tiles.map((t, i) => ({ input: t.data, left: (i % 2) * CELL_WIDTH, top: Math.floor(i / 2) * h })))
    .jpeg({ quality: 85 })
    .toBuffer();
}
