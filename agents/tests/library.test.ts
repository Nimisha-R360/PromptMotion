// Library components put on a slide ("Use it") can be taken off again: the slide goes back to what it had.
import { test } from "node:test";
import assert from "node:assert/strict";
import { putComponent, takeOffComponent } from "@agents/designer/library";
import { pickAnimations } from "@agents/designer/normalize";
import { ALL_COMPONENTS } from "@backend/runtime/registry";
import type { Category, SlideSpec } from "@backend/runtime/types";
import type { SlideBrief } from "@backend/lib/types";

const remocn = (category: Category, n = 0) => ALL_COMPONENTS.filter((c) => c.framework === "remocn" && c.category === category)[n].id;
const [sceneA, sceneB, text, background] = [remocn("scene"), remocn("scene", 1), remocn("text"), remocn("background")];

const spec: SlideSpec = {
  layout: "stats",
  // longer than the designer's own limits: words the user typed must come back whole
  title: "A title the user typed that is quite a bit longer than the ninety characters the designer allows itself",
  subtitle: "Sub",
  stats: [{ value: "1,234 of 5,678", label: "Users" }, { value: "35%", label: "Fewer" }],
  animations: pickAnimations({ mood: "calm", seed: 3 }),
  style: "glass" as SlideSpec["style"],
  narration: "Hello there",
  narrationEdited: true,
  voice: { src: "asset:v", duration: 3, text: "Hello there", voice: "af_heart", speed: 1, captions: [] },
  backdrop: { src: "asset:b", source: "pixabay", id: 7, query: "sea", duration: 9 },
  duration: 18,
};
const brief: SlideBrief = { title: "T", layout: "stats" };
const ctx = { brief, index: 1, total: 4, mood: "calm" as const };
/** as stored: JSON drops undefined keys */
const stored = (s: SlideSpec): SlideSpec => JSON.parse(JSON.stringify(s));

test("a scene put on a slide keeps its words and voiceover, and Remove restores the slide exactly", () => {
  const on = stored(putComponent(spec, "scene", sceneA));
  assert.equal(on.layout, "showcase");
  assert.equal(on.animations.scene, sceneA);
  assert.deepEqual(on.voice, spec.voice);
  assert.deepEqual(stored(takeOffComponent(on, sceneA, ctx)), stored(spec));
});

test("after trying several components, Remove goes back to what was there before the first", () => {
  const on = stored(putComponent(putComponent(spec, "scene", sceneA), "scene", sceneB));
  assert.deepEqual(stored(takeOffComponent(on, sceneB, ctx)), stored(spec));
  const titles = stored(putComponent(putComponent(spec, "title", text), "title", remocn("text", 1)));
  assert.deepEqual(stored(takeOffComponent(titles, remocn("text", 1), ctx)), stored(spec));
});

test("other changes made meanwhile stay", () => {
  const on = { ...putComponent(putComponent(spec, "scene", sceneA), "background", background), title: "New title" };
  const off = takeOffComponent(stored(on), sceneA, ctx);
  assert.equal(off.layout, "stats");
  assert.equal(off.title, "New title");
  assert.equal(off.animations.background, background);
  assert.equal(takeOffComponent(off, background, ctx).animations.background, spec.animations.background);
});

test("a scene swapped in for the AI's own scene brings that one back", () => {
  const ai = { ...spec, layout: "showcase" as const, animations: { ...spec.animations, scene: sceneA } };
  const off = takeOffComponent(stored(putComponent(ai, "scene", sceneB)), sceneB, ctx);
  assert.equal(off.animations.scene, sceneA);
  assert.equal(off.layout, "showcase");
});

test("a chart that turned the slide into a chart slide gives the old layout back", () => {
  const chart = ALL_COMPONENTS.find((c) => c.category === "chart" && c.id !== spec.animations.chart)!.id;
  const on = stored(putComponent(spec, "chart", chart, "chart"));
  assert.equal(on.layout, "chart");
  assert.deepEqual(stored(takeOffComponent(on, chart, ctx)), stored(spec));
});

test("slides changed before they remembered: the planned layout, and the same words", () => {
  const old = stored({ ...spec, layout: "showcase", animations: { ...spec.animations, scene: sceneA } });
  const off = stored(takeOffComponent(old, sceneA, ctx));
  assert.equal(off.layout, "stats");
  assert.equal(off.animations.scene, undefined);
  for (const k of ["title", "subtitle", "stats", "narration", "voice", "backdrop", "style", "duration"] as const) assert.deepEqual(off[k], stored(spec)[k], k);
  // an effect without a memory becomes a plain one
  const t = takeOffComponent({ ...spec, animations: { ...spec.animations, title: text } }, text, ctx);
  assert.ok(t.animations.title && !t.animations.title.startsWith("remocn."));
});

test("a scene the AI planned can be removed too; a slide with the user's picture keeps showing it", () => {
  const planned = { ...spec, layout: "showcase" as const, stats: undefined, animations: { ...spec.animations, scene: sceneA } };
  assert.equal(takeOffComponent(planned, sceneA, { ...ctx, brief: { title: "T", layout: "showcase" } }).layout, "hero");
  const pic = takeOffComponent({ ...planned, image: "asset:p" }, sceneA, { ...ctx, brief: { title: "T", layout: "showcase", image: "asset:p" } });
  assert.equal(pic.layout, "split-image");
  assert.equal(pic.image, "asset:p");
});

test("an uploaded slide gets its own content back", () => {
  const locked: SlideBrief = { title: "Deck", bullets: ["First point of the deck", "Second point of the deck"], locked: true };
  const old: SlideSpec = { layout: "showcase", title: "Deck", animations: { ...spec.animations, scene: sceneA }, duration: 6 };
  const off = takeOffComponent(old, sceneA, { ...ctx, brief: locked });
  assert.notEqual(off.layout, "showcase");
  assert.ok((off.bullets ?? off.items ?? []).length === 2);
});

test("removing something that isn't on the slide changes nothing", () => {
  assert.equal(takeOffComponent(spec, sceneA, ctx), spec);
  assert.equal(takeOffComponent(spec, "no.such.component", ctx), spec);
  // a leftover scene on a slide that no longer shows one
  const left = { ...spec, animations: { ...spec.animations, scene: sceneA } };
  assert.equal(takeOffComponent(left, sceneA, ctx), left);
  assert.equal(putComponent(left, "scene", sceneA).layout, "showcase");
});
