import "server-only";
import type { VideoSpec } from "@/runtime/types";
import type { Project } from "@/lib/types";
import { resolveAssets } from "@/lib/assets";

/**
 * Assemble the VideoSpec for preview/export.
 *  - scope "slide": slides up to `index` that have a design, focused (looping) on `index`
 *  - scope "all": every designed slide (approved + in review)
 *  - scope "approved": only approved slides (export)
 */
export async function buildVideoSpec(
  project: Project,
  scope: "slide" | "all" | "approved",
  index = 0,
  format: "video" | "web" = "video",
  /** linkVideo: background videos stream from this server instead of being inlined (studio preview) */
  opts: { editable?: boolean; linkVideo?: boolean; bare?: boolean; controls?: boolean } = {},
): Promise<VideoSpec | null> {
  // a web page always shows every designed section; the selected slide is scrolled into view
  if (format === "web" && scope === "slide") scope = "all";
  const pick = project.slides.filter((s) => {
    if (!s.spec) return false;
    if (scope === "approved") return s.status === "approved";
    if (scope === "slide") return s.index <= index;
    return true;
  });
  if (!pick.length) return null;
  // voiceover plays in the video player (the web page doesn't speak yet); off → the slides play silently
  const voice = project.voiceover.on && format === "video";
  // an AI film shot's narration is part of the shot (lib/film/project-link.ts): it plays even with the voiceover off
  const speaks = (s: (typeof pick)[number]) => voice || (!!s.brief.film && format === "video");
  // why the free voice stood in for ElevenLabs is for the Studio only: not part of an exported page
  const spoken = (spec: NonNullable<(typeof pick)[number]["spec"]>) => (spec.voice?.fallback ? { ...spec, voice: { ...spec.voice, fallback: undefined } } : spec);
  const slides = await Promise.all(pick.map((s) => resolveAssets(speaks(s) ? spoken(s.spec!) : { ...s.spec!, voice: undefined }, project.id, { linkVideo: opts.linkVideo })));
  const focus = scope === "slide" || format === "web" ? pick.findIndex((s) => s.index === index) : undefined;
  return {
    format,
    title: project.title,
    theme: project.theme,
    slides,
    autoplay: true,
    loop: scope === "slide",
    focus: focus != null && focus >= 0 ? focus : undefined,
    captions: voice && project.voiceover.captions,
    // studio preview: clicking a text opens the text editor for that slide
    ...(opts.editable ? { editable: true, refs: pick.map((s) => s.index) } : {}),
    ...(opts.bare ? { bare: true } : {}),
    ...(opts.controls === false ? { controls: false } : {}),
  };
}
