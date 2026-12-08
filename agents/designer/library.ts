import { compatibleLayouts, engineForIndex, normalizeSpec, pickAnimations } from "./normalize";
import { getComponent } from "@backend/runtime/registry";
import { isOnSlide } from "@backend/runtime/layouts";
import { SLOT_CATEGORY, type Layout, type SlideSpec, type Slot } from "@backend/runtime/types";
import type { Mood, SlideBrief } from "@backend/lib/types";

/**
 * Library components put on a slide by hand ("Use it") or through the chat, and taken off again. The slide remembers
 * what the component replaced (`spec.replaced`), so Remove brings back exactly that: the effect, and for a scene or a
 * chart the slide's layout too. The words, voiceover, card and background video are never touched.
 */

export const slotOf = (componentId: string): Slot | undefined => {
  const category = getComponent(componentId)?.category;
  return (Object.keys(SLOT_CATEGORY) as Slot[]).find((s) => SLOT_CATEGORY[s] === category);
};

/** Put a component on a slot. A scene is the whole slide (showcase layout); a chart may come with the chart layout. */
export function putComponent(spec: SlideSpec, slot: Slot, id: string, layout: Layout = slot === "scene" ? "showcase" : spec.layout): SlideSpec {
  const current = spec.animations[slot];
  if (current === id && layout === spec.layout) return spec;
  const shown = !!current && isOnSlide(spec, slot, current);
  // trying several components in a row still goes back to what the slide had before the first one
  const was = (shown && spec.replaced?.[slot]) || { id: shown || slot !== "scene" ? current : undefined, layout: spec.layout };
  const replaced = { ...spec.replaced };
  if (was.id === id && was.layout === layout) delete replaced[slot];
  else replaced[slot] = was;
  return { ...spec, layout, animations: { ...spec.animations, [slot]: id }, replaced: Object.keys(replaced).length ? replaced : undefined };
}

interface SlideContext {
  brief: SlideBrief;
  index: number;
  total: number;
  mood: Mood;
  /** the slide's uploaded media is a video clip */
  video?: boolean;
}

/** The layout for a slide whose scene goes away and that doesn't remember an earlier one. */
function layoutWithoutScene(spec: SlideSpec, { brief, index, total }: SlideContext): Layout {
  if (brief.image) return "split-image"; // keeps showing the user's picture
  if (brief.locked) return compatibleLayouts(brief, index, total).find((l) => l !== "showcase") ?? "title-bullets";
  if (brief.layout && brief.layout !== "showcase") return brief.layout;
  if (spec.items?.length) return "cards";
  if (spec.stats?.length) return "stats";
  if (spec.bullets?.length) return "title-bullets";
  return index > 0 && index === total - 1 ? "closing" : "hero";
}

/** Take a component off the slide. Returns the same spec when it isn't on it (e.g. Remove pressed twice). */
export function takeOffComponent(spec: SlideSpec, id: string, ctx: SlideContext): SlideSpec {
  const slot = slotOf(id);
  if (!slot || !isOnSlide(spec, slot, id)) return spec;
  const was = spec.replaced?.[slot];
  const replaced = { ...spec.replaced };
  delete replaced[slot];
  const base: SlideSpec = { ...spec, replaced: Object.keys(replaced).length ? replaced : undefined };

  if (slot !== "scene") {
    // nothing remembered (the AI's own pick, or put on before slides remembered): a plain effect that suits the mood
    const back = was?.id && getComponent(was.id) ? was.id : pickAnimations({ mood: ctx.mood, seed: ctx.index * 131 + 7, prefer: engineForIndex(ctx.index), avoid: [id] })[slot];
    return { ...base, layout: slot === "chart" && was ? was.layout : spec.layout, animations: { ...spec.animations, [slot]: back } };
  }

  const animations = { ...spec.animations };
  delete animations.scene;
  // the scene replaced another scene: that one comes back
  if (was?.id && getComponent(was.id)) return { ...base, layout: was.layout, animations: { ...animations, scene: was.id } };
  if (was && was.layout !== "showcase") return { ...base, layout: was.layout, animations };
  // not remembered: the slide's content laid out again, keeping the user's words and everything else on the slide
  const layout = layoutWithoutScene(spec, ctx);
  const next = normalizeSpec({ ...base, layout, animations } as never, { ...ctx.brief, ...(ctx.brief.locked ? {} : { layout }) }, { index: ctx.index, mood: ctx.mood, video: ctx.video });
  const words = ctx.brief.locked ? {} : { title: spec.title, subtitle: spec.subtitle, body: spec.body, bullets: spec.bullets, items: spec.items, stats: spec.stats };
  return { ...base, ...next, ...words, animations: { ...next.animations, ...animations }, style: spec.style, duration: spec.duration, note: spec.note };
}
