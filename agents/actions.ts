import "server-only";
import { addMessage, deleteSlideAt, getProject, insertSlideAfter, moveSlideTo, patchSlideSpec, replaceSlides, saveSlideSpec, setSlideStatus, updateProject, updateSlideBrief } from "@backend/lib/data/projects";
import { generateOutline, KEEP_RE, themeFromFeedback } from "@agents/designer";
import { putComponent } from "@agents/designer/library";
import { DESIGNER_SYSTEM, slotsFor } from "@agents/designer/schema";
import { isWarm, type LlmPhase } from "@agents/llm";
import { getComponent } from "@backend/runtime/registry";
import { isChartId, isCounterId, isTextRevealId } from "@backend/runtime/cards";
import { assetInfo, deleteAsset, deleteBackdropAsset, saveAsset } from "@backend/lib/assets";
import { voiceCoversText, voiceoverLanguageOk } from "@backend/lib/voice/voices";
import { ELEVEN_OUTAGE_MS, elevenOutage, speakSlide } from "@agents/voiceover";
import { writeNarration } from "@agents/narration";
import { getTheme } from "@backend/runtime/themes";
import { SLOT_CATEGORY, STYLES, type Backdrop, type Layout, type SlideSpec, type Slot } from "@backend/runtime/types";
import { getStockSettings, normalizeQuery, PROVIDER_NAME, StockError, stockBackdrop, type StockProvider } from "@backend/lib/stock";
import type { Project, SlideBrief } from "@backend/lib/types";
import { recordSignals } from "@backend/lib/data/memory";
import { designerMemory } from "@agents/memory/context";
import { ActionError } from "@agents/actions-error";
import { CancelledError, throwIfCancelled } from "@agents/cancel";
import { assertSafe, slideWords } from "@agents/moderation";
import { leaksPrompt, sanitize } from "@agents/injection";
import { ensureCoverage, keepCopyForStyleFeedback, markUngrounded, userText } from "@agents/grounding";
import { mediaStatus, type MediaKind } from "@agents/generate";
import { runAnimationAgent } from "@agents/subagents";
import { generateSceneMedia, shotApproved, type SceneBackdrop } from "@agents/services/video";
import { projectOwnerId } from "@backend/lib/access";

const LEAKED = "I stopped before saving: the generated text repeated my internal instructions instead of your content. Nothing was changed — please try again.";

/**
 * Project actions shared by the REST routes (buttons) and the Director agent's tools,
 * so both paths behave identically. Every design-changing action leaves the slide in
 * "review" — the human-in-the-loop gate — and posts a review card in the chat.
 */
export interface Reporter {
  status: (phase: LlmPhase, text: string) => void;
  progress?: (tokens: number) => void;
}
export { ActionError };

/** feedback about the slide's motion ("change the title animation", "a different effect") */
const ASKS_FOR_MOTION = /\b(animat\w*|effects?|motion|decod\w*|count(?:er|ing|s)?|scrambl\w*|reveal\w*)\b/i;

const COLD = " (first run: the model is loading its design guide, ~40s extra)";
const need = async (id: string): Promise<Project> => {
  const p = await getProject(id);
  if (!p) throw new ActionError("Project not found");
  return p;
};

/** The component ids a design uses (for the approve / reject signals). */
const componentsOf = (spec: SlideSpec | null | undefined) => (spec ? slotsFor(spec.layout).map((s) => spec.animations[s]).filter((x): x is string => !!x) : []);

async function reviewCard(projectId: string, index: number, note: string, extra: Record<string, unknown> = {}) {
  const spec = (await getProject(projectId))!.slides[index].spec!;
  const components = slotsFor(spec.layout).map((s) => ({ slot: s, id: spec.animations[s], name: getComponent(spec.animations[s] ?? "")?.name }));
  await addMessage(projectId, "assistant", "slide_review", note, { index, layout: spec.layout, components, ...extra });
}

// ─────────────── planning ───────────────

export async function planOutline(projectId: string, feedback: string | undefined, r: Reporter) {
  const project = await need(projectId);
  if (project.mode !== "prompt") throw new ActionError("Uploaded projects use their own slides as the outline.");
  if (project.stage !== "outline" && project.stage !== "outline_review") throw new ActionError("The outline is already approved; redesign individual slides instead.");
  // before an outline exists, the request itself is the input — there is nothing to revise yet
  if (project.stage === "outline" || !project.slides.length) feedback = undefined;
  // content safety: the request first (the video prompt, or the revision feedback) …
  await assertSafe(feedback ?? project.prompt, "request");
  r.status(feedback ? "revising" : "planning", (feedback ? "Revising the outline with your feedback…" : "Planning the video outline…") + ((await isWarm(DESIGNER_SYSTEM)) ? "" : COLD));
  const memory = await designerMemory({ projectId, userId: (await projectOwnerId(projectId)) ?? null });
  // with a stock-video key (Pixabay / Pexels) and auto-pick on, the plan also says which stock video plays behind each slide
  const stock = await getStockSettings().catch(() => null);
  const out = await generateOutline(
    project,
    feedback,
    ({ tokens }) => {
      r.progress?.(tokens);
      r.status("validating", "Checking the outline…");
    },
    memory,
    { footage: !!stock?.apiKey && stock.auto },
  );
  // … then what the model wrote, before anything is saved
  throwIfCancelled();
  // grounding (2.9): every figure / name from the request is somewhere in the outline, and figures the model made up
  // are marked as examples
  const sources = userText(project, feedback);
  out.briefs = ensureCoverage(out.briefs, sanitize(`${project.prompt}\n${feedback ?? ""}`)).briefs.map((b) => (b.locked ? b : markUngrounded(b, sources).slide));
  const outlineWords = [out.title, ...out.briefs.map((b) => slideWords(null, b))].join("\n");
  await assertSafe(outlineWords, "slide");
  if (leaksPrompt(outlineWords, DESIGNER_SYSTEM)) throw new ActionError(LEAKED);
  await replaceSlides(projectId, out.briefs);
  await updateProject(projectId, { title: out.title, theme: out.theme, mood: out.mood, stage: "outline_review", currentIndex: 0 });
  await addMessage(
    projectId,
    "assistant",
    "outline",
    `Here's the plan for **${out.title}**: ${out.briefs.length} slides, ${getTheme(out.theme).name} theme, ${out.mood} mood. Approve it to start designing slide 1, or tell me what to change.`,
    { slides: out.briefs.map((b) => ({ layout: b.layout, title: b.title, goal: b.goal, footage: b.footage })), usedLlm: out.usedLlm, warning: out.warning },
  );
  return { slides: out.briefs.length, title: out.title, theme: out.theme, mood: out.mood };
}

export async function approveOutline(projectId: string) {
  const project = await need(projectId);
  if (project.stage !== "outline_review") throw new ActionError("There is no outline waiting for approval.");
  if (!project.slides.length) throw new ActionError("The outline is empty.");
  await updateProject(projectId, { stage: "designing", currentIndex: 0 });
}

// ─────────────── slide design ───────────────

/**
 * Design one slide with the slide designer (the animation agent and its component libraries).
 * `opts.background`: Image / Video output: a slide's first design also gets a generated image / video clip behind it
 * (the image / video agent), and so does a redesign of a slide that never got one (the first try failed or was
 * stopped, or Image / Video was picked after it was designed); a redesign keeps the background it has (a new one is
 * made with generateMedia), and a generated background the user removed stays removed.
 */
export async function designSlide(projectId: string, index: number, feedback: string | undefined, r: Reporter, opts: { background?: MediaKind; description?: string; early?: boolean } = {}) {
  let project = await need(projectId);
  if (!project.slides[index]) throw new ActionError(`Slide ${index + 1} does not exist (the video has ${project.slides.length} slides).`);
  if (project.stage !== "designing" && project.stage !== "complete") throw new ActionError("Approve the outline first.");
  // an AI film shot (lib/film/project-link.ts): it shows the shot's picture or clip, made in its AI shot panel
  if (project.slides[index].brief.film) throw new ActionError(`Slide ${index + 1} is an AI film shot: make or change its picture and clip in the AI shot panel.`);
  await assertSafe(feedback, "request");
  if (feedback) {
    const theme = themeFromFeedback(feedback);
    if (theme && theme !== project.theme) {
      await updateProject(projectId, { theme });
      project = await need(projectId);
    }
  }
  const of = `slide ${index + 1} of ${project.slides.length}`;
  r.status(feedback ? "redesigning" : "designing", (feedback ? `Redesigning ${of} with your feedback…` : `Designing ${of}…`) + ((await isWarm(DESIGNER_SYSTEM)) ? "" : COLD));
  const memory = await designerMemory({ projectId, userId: (await projectOwnerId(projectId)) ?? null });
  // the animation agent designs the scene; this workflow checks and saves it
  // a redesign keeps its background; a first design in Image / Video output gets a generated one: the designer
  // knows, so it doesn't spend the background slot on an effect the picture covers
  const prevBackdrop = project.slides[index].spec?.backdrop;
  // no background yet: made on the first design, or on a redesign when none was ever made for this slide (brief.shot
  // is set once one is, and stays when the user removes it)
  const needsBackground = !prevBackdrop && !!opts.background && (!project.slides[index].spec || !project.slides[index].brief.shot);
  const backdrop = prevBackdrop?.src ? (prevBackdrop.kind ?? "video") : needsBackground ? opts.background : undefined;
  // Slides output (`opts.early`): the environment is generated while the designer works, laid out for the outline's layout
  const slideId = project.slides[index].id;
  const early =
    needsBackground && opts.background && opts.early
      ? earlyBackdrop(projectId, slideId, index, opts.background, opts.description, { layout: project.slides[index].brief.layout ?? "hero" }, r)
      : undefined;
  const res = await runAnimationAgent({
    context: project,
    index,
    feedback,
    memory,
    backdrop,
    onProgress: ({ tokens }) => {
      r.progress?.(tokens);
      r.status("validating", `Checking and composing ${of}…`);
    },
  });
  // content safety: the slide's words (and voiceover script) are checked before the design is saved
  throwIfCancelled();
  // grounding (2.9): look-only feedback keeps the slide's words; figures nobody gave us are marked as examples
  res.spec = keepCopyForStyleFeedback(project.slides[index].spec, res.spec, feedback);
  res.spec = markUngrounded(res.spec, userText(project, feedback)).slide;
  await assertSafe(slideWords(res.spec, res.brief), "slide");
  if (leaksPrompt(slideWords(res.spec, res.brief), DESIGNER_SYSTEM)) throw new ActionError(LEAKED);
  // the early environment is finished before the brief is saved, so the shot record it wrote to the brief is kept
  const earlyMade = early ? await early : undefined;
  if (early) EARLY.delete(slideId);
  if (res.brief) await updateSlideBrief(projectId, index, early ? { ...res.brief, shot: (await need(projectId)).slides[index].brief.shot ?? res.brief.shot } : res.brief);
  // an Onda card the user added stays when the AI redesigns the slide
  const prevCard = project.slides[index].spec?.card;
  if (prevCard && !res.spec.card) res.spec.card = prevCard;
  // … and so does an Onda chart, while the slide is still a chart
  const prevChart = project.slides[index].spec?.animations.chart;
  if (isChartId(prevChart) && res.spec.layout === "chart") res.spec.animations = { ...res.spec.animations, chart: prevChart };
  // … and an Onda title effect or counter, unless the feedback asks for different motion
  const prev = project.slides[index].spec?.animations;
  if (prev && !(feedback && ASKS_FOR_MOTION.test(feedback))) {
    if (isTextRevealId(prev.title)) res.spec.animations = { ...res.spec.animations, title: prev.title };
    if (isCounterId(prev.number) && slotsFor(res.spec.layout).includes("number")) res.spec.animations = { ...res.spec.animations, number: prev.number };
  }
  // the voiceover script the user typed stays; an AI-written one is rewritten for the new design (below)
  const prevSpec = project.slides[index].spec;
  if (prevSpec?.narrationEdited && prevSpec.narration) {
    res.spec.narration = prevSpec.narration;
    res.spec.narrationEdited = true;
  }
  // the background stays when the slide is redesigned; a slide without one gets a generated one (Image / Video
  // output, see needsBackground), else on its first design the stock video its outline asked for
  if (prevSpec?.backdrop) res.spec.backdrop = prevSpec.backdrop;
  else if (early) res.spec.backdrop = earlyMade;
  else if (needsBackground && opts.background) res.spec.backdrop = await generatedBackdrop(projectId, index, opts.background, opts.description, res.spec, r);
  else if (!prevSpec) res.spec.backdrop = await autoBackdrop(project, index, res.spec, r);
  // a generated video background: the slide lasts as long as its clip
  if (res.spec.backdrop) res.spec.duration = clipDuration(res.spec.backdrop, res.spec.duration);
  // a Flow-style shot (Video output) stays full-frame, at the clip's length, when it is redesigned with the same clip
  if (prevSpec?.fullFrame && res.spec.image && res.spec.image === prevSpec.image) {
    res.spec.fullFrame = true;
    res.spec.duration = prevSpec.duration;
  }
  await saveSlideSpec(projectId, index, res.spec, feedback);
  // learned signal: a redesign requested with feedback rejects the previous design's effects (same rule as the designer)
  if (prevSpec && feedback && !KEEP_RE.test(feedback)) await recordSignals(projectId, componentsOf(prevSpec), "rejected").catch(() => {});
  // the old recording belongs to the old design
  await deleteAsset(projectId, prevSpec?.voice?.src);
  // voiceover on: write and record this slide's voiceover too (a failure leaves the slide designed, just silent)
  if (project.voiceover.on && voiceoverLanguageOk(project.options.language)) {
    try {
      await voiceSlide(projectId, index, r);
    } catch (e) {
      await addMessage(projectId, "assistant", "error", `Slide ${index + 1} is designed, but its voiceover couldn't be recorded: ${(e as Error).message}`, { index });
    }
  }
  if (project.stage === "complete") await updateProject(projectId, { stage: "designing" });
  await updateProject(projectId, { currentIndex: index });
  await reviewCard(projectId, index, res.spec.note || `Slide ${index + 1} is ready.`, { usedLlm: res.usedLlm, warning: res.warning });
  return { slide: index + 1, layout: res.spec.layout, style: res.spec.style, title: res.spec.title, usedLlm: res.usedLlm };
}

// ─────────────── voiceover ───────────────

/**
 * Slide `index`'s voiceover: write its narration (when it has none, or `rewrite`) and record it with the project's
 * voice (ElevenLabs, or the free voice standing in when ElevenLabs can't: agents/voiceover.ts). A recording that
 * already matches the narration, voice and speed is kept, and so is the free voice's stand-in while ElevenLabs is
 * still failing, unless `retry` (Record pressed on this slide) asks ElevenLabs again.
 */
export async function voiceSlide(projectId: string, index: number, r: Reporter, opts: { rewrite?: boolean; retry?: boolean } = {}) {
  const project = await need(projectId);
  const slide = project.slides[index];
  if (!slide?.spec) throw new ActionError(`Slide ${index + 1} has no design yet.`);
  if (!voiceoverLanguageOk(project.options.language)) throw new ActionError(`The voice speaks English only, and this video is in ${project.options.language}.`);
  const n = index + 1;
  const { engine, voice, speed } = project.voiceover;
  let spec = slide.spec;
  if (opts.rewrite || !spec.narration?.trim()) {
    r.status("narrating", `Writing the voiceover for slide ${n}…`);
    const { text } = await writeNarration(project, index, spec);
    throwIfCancelled();
    await assertSafe(text, "slide");
    spec = { ...spec, narration: text, narrationEdited: undefined };
    await patchSlideSpec(projectId, index, spec);
  }
  const text = spec.narration!.trim();
  const old = spec.voice;
  const sameVoice = old && (old.voice === voice || (old.fallback?.for === voice && !opts.retry && !!elevenOutage()));
  if (old && sameVoice && old.text === text && old.speed === speed && voiceCoversText(old)) return { slide: n, seconds: old.duration, upToDate: true, credits: 0 };
  const eleven = engine === "elevenlabs" && (opts.retry || !elevenOutage());
  r.status("recording", `Recording the voiceover for slide ${n}${eleven ? " with ElevenLabs" : ""}…`);
  const speech = await speakSlide(text, project.voiceover, {
    retry: opts.retry,
    onFallback: () => r.status("recording", `ElevenLabs couldn't record it: the free voice is reading slide ${n}…`),
  });
  throwIfCancelled(); // a stop during recording keeps the old voiceover
  const src = await saveAsset(projectId, speech.mp3, "audio/mpeg", `voiceover-slide-${n}.mp3`);
  // the slide may have changed while recording (e.g. its narration was edited): store on top of the latest design
  const latest = (await need(projectId)).slides[index].spec ?? spec;
  const recorded = { src, duration: speech.duration, text, voice: speech.voice, speed, captions: speech.captions, ...(speech.fallback ? { fallback: speech.fallback } : {}) };
  await patchSlideSpec(projectId, index, { ...latest, voice: recorded });
  await deleteAsset(projectId, old?.src);
  // said once, when ElevenLabs starts failing (the slides read meanwhile show it in the Voice panel)
  if (speech.outageStarted && speech.fallback) {
    const why = /[.!?]$/.test(speech.fallback.reason) ? speech.fallback.reason : `${speech.fallback.reason}.`;
    await addMessage(
      projectId,
      "assistant",
      "text",
      `ElevenLabs couldn't record the voiceover: ${why} The free voice read slide ${n} instead, and reads new recordings for the next ${ELEVEN_OUTAGE_MS / 60_000} minutes. To try ElevenLabs again on a slide, press Record in the Voice panel.`,
      { index },
    );
  }
  return { slide: n, seconds: speech.duration, upToDate: false, credits: speech.credits, ...(speech.fallback ? { fallback: speech.fallback.reason } : {}) };
}

/** Voiceover for every designed slide (writes missing narrations, records missing or out-of-date ones). */
export async function voiceVideo(projectId: string, r: Reporter) {
  const todo = (await need(projectId)).slides.filter((s) => s.spec).map((s) => s.index);
  if (!todo.length) throw new ActionError("Design a slide first.");
  let recorded = 0;
  let credits = 0;
  for (const i of todo) {
    const done = await voiceSlide(projectId, i, r);
    if (!done.upToDate) recorded++;
    credits += done.credits;
  }
  return { slides: todo.length, recorded, credits: Math.round(credits * 100) / 100 };
}

/** Approve a slide; returns the next slide that still needs work (or null when the video is complete). */
export async function approveSlide(projectId: string, index: number) {
  const project = await need(projectId);
  const slide = project.slides[index];
  if (!slide) throw new ActionError(`Slide ${index + 1} does not exist.`);
  if (!slide.spec) throw new ActionError(`Slide ${index + 1} has not been designed yet.`);
  await setSlideStatus(projectId, index, "approved");
  // learned signal: the user accepted these effects (and, for a generated image / clip, its look)
  await recordSignals(projectId, componentsOf(slide.spec), "approved").catch(() => {});
  await shotApproved(project, index).catch(() => {});
  const next = (await need(projectId)).slides.find((s) => s.status !== "approved");
  if (next) {
    await updateProject(projectId, { currentIndex: next.index, stage: "designing" });
    return { next: next.index, needsDesign: !next.spec };
  }
  await updateProject(projectId, { stage: "complete", currentIndex: index });
  await addMessage(projectId, "assistant", "complete", `All ${project.slides.length} slides are approved 🎬 Your video is ready — play it in the preview or export the standalone HTML.`);
  return { next: null, needsDesign: false };
}

// ─────────────── direct edits (no LLM: instant, exact) ───────────────

const designed = async (projectId: string, index: number) => {
  const project = await need(projectId);
  const slide = project.slides[index];
  if (!slide) throw new ActionError(`Slide ${index + 1} does not exist (the video has ${project.slides.length} slides).`);
  if (!slide.spec) throw new ActionError(`Slide ${index + 1} has not been designed yet — design it first.`);
  return { project, slide, spec: slide.spec };
};

// ─────────────── background video (free stock footage from Pixabay / Pexels, or the user's own clip) ───────────────

/** Layouts that don't get a video behind them automatically: their media block, scene or chart fills the slide. */
const NO_AUTO_BACKDROP = new Set<Layout>(["showcase", "split-image", "chart"]);

/** The clips from `provider` already behind the video's other slides (a clip isn't used twice). */
const backdropIds = (p: Project, except: number, provider: StockProvider) =>
  p.slides.filter((s) => s.index !== except && s.spec?.backdrop?.source === provider).map((s) => s.spec!.backdrop!.id);

/**
 * A new slide's background video: the one its outline asked for ("footage" words), when the app has a stock-video key and
 * auto-pick is on. Never blocks the design: no key, no match or the library down → the slide simply has none.
 */
async function autoBackdrop(project: Project, index: number, spec: SlideSpec, r: Reporter): Promise<Backdrop | undefined> {
  const brief = project.slides[index].brief;
  if (!brief.footage || brief.image || spec.image || NO_AUTO_BACKDROP.has(spec.layout)) return undefined;
  const settings = await getStockSettings().catch(() => null);
  if (!settings?.apiKey || !settings.provider || !settings.auto) return undefined;
  const provider = settings.provider;
  r.status("designing", `Finding a background video for slide ${index + 1}: “${brief.footage}”…`);
  try {
    const found = await stockBackdrop(project.id, brief.footage, { provider, apiKey: settings.apiKey, exclude: backdropIds(project, index, provider), minSeconds: spec.duration });
    return found ?? undefined;
  } catch (e) {
    console.warn(`[stock] slide ${index + 1}: no background video (${(e as Error).message})`);
    return undefined;
  }
}

/** Delete a background video's file once no slide plays it any more (never the user's own media: see deleteBackdropAsset). */
async function releaseBackdrop(projectId: string, src: string | undefined) {
  if (!src) return;
  const p = await getProject(projectId);
  if (p?.slides.some((s) => s.spec?.backdrop?.src === src)) return;
  await deleteBackdropAsset(projectId, src);
}

/**
 * Put a stock video behind slide `index`: found with `query` (default: the slide's outline words, else its title),
 * or `shuffle`: the next video for the same words. The slide goes back to review, like any design change.
 */
export async function setBackdrop(projectId: string, index: number, opts: { query?: string; shuffle?: boolean }, r: Reporter) {
  const { project, slide, spec } = await designed(projectId, index);
  const settings = await getStockSettings();
  if (!settings.apiKey || !settings.provider)
    throw new ActionError("Finding stock videos needs a free Pixabay API key: add it in the Footage panel (left side). You can also upload your own video there.");
  const provider = settings.provider;
  const query = (opts.query?.trim() || (opts.shuffle && spec.backdrop?.source !== "upload" ? spec.backdrop?.query : undefined) || slide.brief.footage || spec.title).slice(0, 80);
  const after = opts.shuffle && spec.backdrop?.source === provider && spec.backdrop.query === normalizeQuery(query) ? spec.backdrop.id : undefined;
  r.status("designing", `${after != null ? "Finding another" : "Finding a"} background video for slide ${index + 1}: “${query}”…`);
  let backdrop: Backdrop | null;
  try {
    backdrop = await stockBackdrop(projectId, query, { provider, apiKey: settings.apiKey, exclude: backdropIds(project, index, provider), after, minSeconds: spec.duration });
  } catch (e) {
    if (e instanceof StockError) throw new ActionError(e.message);
    throw e;
  }
  if (!backdrop) throw new ActionError(`${PROVIDER_NAME[provider]} has no ${after != null ? "other " : ""}video for “${query}”. Try different words.`);
  const old = spec.backdrop?.src;
  await patchSlideSpec(projectId, index, { ...spec, backdrop });
  await releaseBackdrop(projectId, old);
  await setSlideStatus(projectId, index, "review");
  await updateProject(projectId, { currentIndex: index });
  await reviewCard(projectId, index, `Slide ${index + 1} now plays “${backdrop.query}” behind its text: a video by ${backdrop.by} on ${PROVIDER_NAME[provider]}.`);
  return { slide: index + 1, query: backdrop.query, by: backdrop.by, source: provider };
}

/**
 * Play one of the user's own video clips behind slide `index`: a file uploaded in the Footage panel, or a clip
 * attached in the chat ("use this as the background of slide 2"). `ref` is the clip's `asset:` in the project.
 */
export async function setClipBackdrop(projectId: string, index: number, ref: string, opts: { duration?: number } = {}) {
  const { spec } = await designed(projectId, index);
  const file = await assetInfo(projectId, ref);
  if (!file?.mime.startsWith("video/")) throw new ActionError("That file isn't a video clip: use an .mp4, .webm or .mov file.");
  const name = file.name || "your video";
  const duration = opts.duration && Number.isFinite(opts.duration) && opts.duration > 0 ? Math.round(opts.duration * 10) / 10 : 0;
  const backdrop: Backdrop = { src: ref, source: "upload", id: 0, query: name, duration };
  const old = spec.backdrop?.src;
  await patchSlideSpec(projectId, index, { ...spec, backdrop });
  if (old !== ref) await releaseBackdrop(projectId, old);
  await setSlideStatus(projectId, index, "review");
  await updateProject(projectId, { currentIndex: index });
  await reviewCard(projectId, index, `Slide ${index + 1} now plays your video “${name}” behind its text.`);
  return { slide: index + 1, query: name, source: "upload" };
}

/** Take the background video off slide `index`. */
export async function removeBackdrop(projectId: string, index: number) {
  const { spec } = await designed(projectId, index);
  if (!spec.backdrop) throw new ActionError(`Slide ${index + 1} has no background video.`);
  const { backdrop, ...rest } = spec;
  await patchSlideSpec(projectId, index, rest);
  await releaseBackdrop(projectId, backdrop.src);
  await setSlideStatus(projectId, index, "review");
  await updateProject(projectId, { currentIndex: index });
  await reviewCard(projectId, index, `Removed the background video from slide ${index + 1}.`);
  return { slide: index + 1, removed: true };
}

export type TextField = "title" | "subtitle" | "body" | "bullets";

/** Exact wording change requested by the user — applied verbatim to the design and the slide content. */
export async function editText(projectId: string, index: number, field: TextField, text: string, mode: "replace" | "add", r: Reporter) {
  const { slide, spec } = await designed(projectId, index);
  r.status("editing", `Editing the ${field} of slide ${index + 1}…`);
  const clean = text.replace(/\s+/g, " ").trim();
  await assertSafe(clean, "request");
  const next: SlideSpec = { ...spec };
  const brief: SlideBrief = { ...slide.brief };
  if (field === "bullets") {
    const items = clean.split(/\s*[;\n•]\s*|\s+\|\s+/).map((s) => s.trim()).filter(Boolean);
    const list = mode === "add" ? [...(spec.bullets ?? []), ...items] : items;
    next.bullets = list.slice(0, 6);
    brief.bullets = next.bullets;
    // bullets only render on list-style layouts
    if (!["title-bullets", "split-image", "hero", "closing"].includes(next.layout) && !next.items?.length) next.layout = next.image ? "split-image" : "title-bullets";
  } else {
    const value = mode === "add" && spec[field] ? `${spec[field]} ${clean}` : clean;
    if (field === "title") {
      next.title = value || spec.title; // a slide always keeps a title
      brief.title = next.title;
    } else {
      next[field] = value || undefined;
      brief[field] = value || undefined;
    }
  }
  await patchSlideSpec(projectId, index, next);
  await updateSlideBrief(projectId, index, brief);
  await setSlideStatus(projectId, index, "review");
  await updateProject(projectId, { currentIndex: index });
  await reviewCard(projectId, index, `Updated the ${field} of slide ${index + 1}: “${clean.slice(0, 80)}”.`);
  return { slide: index + 1, field, value: field === "bullets" ? next.bullets : next[field] };
}

/** Put a specific library component on a slide; the slot is derived from the component's category. */
export async function applyComponent(projectId: string, index: number, componentId: string, r: Reporter) {
  const { spec } = await designed(projectId, index);
  const meta = getComponent(componentId);
  if (!meta) throw new ActionError(`Unknown component ${componentId}.`);
  if (meta.category === "card") {
    // Onda cards are content blocks, not an animation slot
    await patchSlideSpec(projectId, index, { ...spec, card: componentId });
    await setSlideStatus(projectId, index, "review");
    await updateProject(projectId, { currentIndex: index });
    await reviewCard(projectId, index, `Added the Onda ${meta.name} to slide ${index + 1}.`);
    return { slide: index + 1, slot: "card", component: componentId };
  }
  const slot = (Object.keys(SLOT_CATEGORY) as Slot[]).find((s) => SLOT_CATEGORY[s] === meta.category)!;
  // a chart needs a chart slide: a slide with numbers becomes one
  const toChart = slot === "chart" && spec.layout !== "chart" && !!spec.stats?.length;
  r.status("applying", `Applying ${meta.name} (${meta.framework}) to slide ${index + 1}…`);
  // a remocn scene is the whole slide (showcase layout); a chart on a slide with numbers makes it a chart slide;
  // the slide remembers what the component replaced, so it can be removed again in the studio
  await patchSlideSpec(projectId, index, putComponent(spec, slot, componentId, toChart ? "chart" : undefined));
  await setSlideStatus(projectId, index, "review");
  await updateProject(projectId, { currentIndex: index });
  await reviewCard(projectId, index, `Applied ${meta.name} to the ${slot} of slide ${index + 1}${toChart ? " (it is now a chart slide)" : ""}.`);
  return { slide: index + 1, slot, component: componentId };
}

/**
 * Put the user's uploaded image(s) / video clip on a slide and (re)design it around them: pictures go into a remocn
 * scene that shows them (showcase layout), a clip plays in the split-image media block; the text is written from the
 * user's request. `refs` are `asset:<id>` of the project's media.
 */
export async function placeMedia(projectId: string, index: number, refs: string[], feedback: string | undefined, r: Reporter) {
  const project = await need(projectId);
  const slide = project.slides[index];
  if (!slide) throw new ActionError(`Slide ${index + 1} does not exist (the video has ${project.slides.length} slides).`);
  if (project.stage !== "designing" && project.stage !== "complete") throw new ActionError("Approve the outline first.");
  const media = refs.map((ref) => project.media.find((m) => m.ref === ref)).filter((m): m is NonNullable<typeof m> => !!m);
  if (!media.length) throw new ActionError("That media file was not found — attach it again.");
  // one clip, or a set of pictures (a clip can't share a scene with pictures)
  const pick = media[0].kind === "video" ? [media[0]] : media.filter((m) => m.kind === "image");
  await updateSlideBrief(projectId, index, { ...slide.brief, image: pick[0].ref, images: pick.length > 1 ? pick.map((m) => m.ref) : undefined });
  const names = pick.map((m) => m.name).join(", ");
  return { ...(await designSlide(projectId, index, feedback?.trim() || `Present the uploaded ${pick[0].kind === "video" ? "clip" : "image"} ${names} with an animated scene.`, r)), media: names };
}

/**
 * Add a NEW slide right after `afterIndex` (-1: as the first slide) and design it: around the user's uploaded image(s) /
 * clip when `refs` are given, else about `topic`. It is left in review like every design. If the design fails, the
 * empty slide is taken out again, so the video never keeps a blank slide.
 */
export async function addSlide(projectId: string, afterIndex: number, opts: { refs?: string[]; topic?: string; feedback?: string }, r: Reporter) {
  const project = await need(projectId);
  if (project.stage !== "designing" && project.stage !== "complete") throw new ActionError("Approve the outline first.");
  const after = Math.min(Math.max(-1, afterIndex), project.slides.length - 1);
  const media = (opts.refs ?? []).map((ref) => project.media.find((m) => m.ref === ref)).filter((m): m is NonNullable<typeof m> => !!m);
  if (opts.refs?.length && !media.length) throw new ActionError("That media file was not found — attach it again.");
  // one clip, or a set of pictures (a clip can't share a scene with pictures)
  const pick = media.length ? (media[0].kind === "video" ? [media[0]] : media.filter((m) => m.kind === "image")) : [];
  const topic = sanitize(opts.topic ?? "").trim();
  await assertSafe(`${topic}\n${opts.feedback ?? ""}`, "request");
  const title = topic || (pick.length ? pick[0].name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim() : "") || "New slide";
  const brief: SlideBrief = {
    title: title.slice(0, 120),
    goal: opts.feedback?.trim() || topic || undefined,
    ...(pick.length ? { layout: pick[0].kind === "video" ? "split-image" : "showcase", image: pick[0].ref, images: pick.length > 1 ? pick.map((m) => m.ref) : undefined } : {}),
  };
  r.status("designing", `Adding a new slide ${after + 2}…`);
  await insertSlideAfter(projectId, after, brief, null);
  const index = after + 1;
  const names = pick.map((m) => m.name).join(", ");
  const feedback =
    opts.feedback?.trim() || (pick.length ? `Present the uploaded ${pick[0].kind === "video" ? "clip" : "image"} ${names} with an animated scene.` : `A new slide about ${title}.`);
  try {
    const res = await designSlide(projectId, index, feedback, r);
    return { ...res, added: index + 1, ...(names ? { media: names } : {}) };
  } catch (e) {
    await deleteSlideAt(projectId, index).catch(() => {});
    throw e;
  }
}

/** A generated video background sets the slide's length (at least 3 s); anything else keeps `duration`. */
const clipDuration = (b: Backdrop, duration: number) => (b.source === "generated" && b.kind === "video" && b.duration > 0 ? Math.max(3, b.duration) : duration);

/**
 * A slide's first background (Image / Video output). Never blocks the design: when it can't be made (no Kie.ai key,
 * no credits, failed checks) the slide keeps its animated background and the chat says why; Stop still stops.
 */
async function generatedBackdrop(projectId: string, index: number, kind: MediaKind, description: string | undefined, design: Pick<SlideSpec, "layout" | "style">, r: Reporter): Promise<Backdrop | undefined> {
  try {
    // the design isn't saved yet: its layout and style tell the image / video model where the words will sit
    return (await generateSceneMedia(projectId, index, kind, { description, layout: design.layout, style: design.style }, r)).backdrop;
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    const what = kind === "video" ? "video" : "image";
    await addMessage(projectId, "assistant", "error", `Slide ${index + 1}'s background ${what} couldn't be made: ${(e as Error).message} The slide is designed without it; use New background to try again.`, { index });
    return undefined;
  }
}

/**
 * Environments started early (Slides output), by slide id: one that is still running or finished when its slide's
 * design failed is reused by the next design of that slide, so it isn't generated (and paid for) twice. A stopped or
 * failed run is dropped.
 */
const EARLY = new Map<number, { kind: MediaKind; made: Promise<Backdrop | undefined> }>();

function earlyBackdrop(projectId: string, slideId: number, index: number, kind: MediaKind, description: string | undefined, design: Pick<SlideSpec, "layout">, r: Reporter): Promise<Backdrop | undefined> {
  const kept = EARLY.get(slideId);
  if (kept?.kind === kind) return kept.made;
  const made = generatedBackdrop(projectId, index, kind, description, design, r);
  EARLY.set(slideId, { kind, made });
  // nothing made (or stopped): the next design tries again; also no unhandled rejection when the design failed first
  const drop = () => EARLY.get(slideId)?.made === made && EARLY.delete(slideId);
  made.then((b) => b || drop(), drop);
  return made;
}

/** Slides output: layouts whose environment is a video clip (opening and closing); every other slide gets a picture. */
const VIDEO_ENVIRONMENT = new Set<Layout>(["hero", "closing"]);

/**
 * The environment behind a slide in Slides output: a generated picture (the renderer moves it with a slow push-in);
 * a video clip for the opening and closing slides; none when media generation isn't set up.
 */
async function environmentKind(layout: Layout | undefined): Promise<MediaKind | undefined> {
  const status = await mediaStatus().catch(() => null);
  if (layout && VIDEO_ENVIRONMENT.has(layout) && status?.video.ready) return "video";
  if (status?.image.ready) return "image";
  return status?.video.ready ? "video" : undefined;
}

/**
 * A new background for a slide (the "New background" button, the agent's generate_media): a generated image or video
 * clip behind the slide's animated design, by the video service (agents/services/video): style bible → cast → shot
 * spec → compiler → image / video agent (gateway + critic) → project asset. Only the background changes (the slide's
 * words and design stay); a video background sets the slide's length. A slide not designed yet is designed with it.
 * `description`: what the user wants to see (optional). `feedback`: changes to the previous background. Only the user
 * approves.
 */
export async function generateMedia(projectId: string, index: number, kind: MediaKind, opts: { description?: string; feedback?: string }, r: Reporter) {
  const project = await need(projectId);
  if (!project.slides[index]) throw new ActionError(`Slide ${index + 1} does not exist (the video has ${project.slides.length} slides).`);
  if (!project.slides[index].spec) return designSlide(projectId, index, undefined, r, { background: kind, description: opts.description });
  const made: SceneBackdrop = await generateSceneMedia(projectId, index, kind, opts, r);
  throwIfCancelled();
  const { spec } = await designed(projectId, index);
  const old = spec.backdrop?.src;
  await patchSlideSpec(projectId, index, { ...spec, backdrop: made.backdrop, duration: clipDuration(made.backdrop, spec.duration) });
  if (old !== made.backdrop.src) await releaseBackdrop(projectId, old);
  await setSlideStatus(projectId, index, "review");
  await updateProject(projectId, { currentIndex: index });
  await reviewCard(projectId, index, `Slide ${index + 1} has a new background ${kind === "video" ? "video" : "image"}.`);
  return { slide: index + 1, kind, prompt: made.prompt, provider: made.provider, model: made.model, generationSeconds: made.generationSeconds };
}

/** A video background for a slide (kept for the /clip route's default). */
export const generateClip = (projectId: string, index: number, prompt: string | undefined, r: Reporter) => generateMedia(projectId, index, "video", { description: prompt }, r);

/**
 * Design a slide (scene) for the project's output mode (the chat's Slides / Image / Video selector). The slide designer
 * makes the animated slide (words, layout, charts, effects from its libraries); on its first design the video service
 * makes the story background behind it (style bible + story world → shot writer → image / video agent), so the
 * backgrounds tell the deck's story from slide to slide:
 *   slides → a generated environment (see environmentKind: a picture, a video clip on the opening / closing slide),
 *            made while the slide is designed; without media generation the slide is designed as before (no error:
 *            its outline's stock footage, if any)
 *   image / video → an image / a video clip (an error in the chat when it can't be made)
 * `feedback` redesigns the slide and keeps its background.
 */
export async function designScene(projectId: string, index: number, feedback: string | undefined, r: Reporter) {
  const project = await need(projectId);
  if (project.output === "slides") {
    const slide = project.slides[index];
    const kind = slide ? await environmentKind(slide.spec?.layout ?? slide.brief.layout) : undefined;
    return designSlide(projectId, index, feedback, r, kind ? { background: kind, early: true } : {});
  }
  return designSlide(projectId, index, feedback, r, { background: project.output });
}

export async function changeTheme(projectId: string, theme: string, r: Reporter) {
  const project = await need(projectId);
  const t = getTheme(theme);
  if (t.id !== theme) throw new ActionError(`Unknown theme ${theme}.`);
  r.status("theming", `Switching the video to the ${t.name} theme…`);
  await updateProject(projectId, { theme });
  const index = project.currentIndex;
  if (project.slides[index]?.spec) {
    await setSlideStatus(projectId, index, "review");
    await reviewCard(projectId, index, `Switched the whole video to the ${t.name} theme — here is slide ${index + 1} with it.`);
  } else await addMessage(projectId, "assistant", "text", `Switched the whole video to the **${t.name}** theme.`);
  return { theme, applied: "all slides" };
}

/** Split an overloaded slide: its list content is divided across this slide and a new one right after it. */
export async function splitSlide(projectId: string, index: number, r: Reporter) {
  const { slide, spec } = await designed(projectId, index);
  const key = spec.items?.length && spec.items.length > 1 ? "items" : spec.stats?.length && spec.stats.length > 1 ? "stats" : spec.bullets?.length && spec.bullets.length > 1 ? "bullets" : null;
  if (!key) throw new ActionError(`Slide ${index + 1} has no list content to split.`);
  r.status("splitting", `Splitting slide ${index + 1} into two slides…`);
  const list = spec[key] as unknown[];
  const half = Math.ceil(list.length / 2);
  const first = { ...spec, [key]: list.slice(0, half) } as SlideSpec;
  const nextStyle = STYLES[(STYLES.indexOf(spec.style ?? STYLES[0]) + 1) % STYLES.length];
  const second = { ...spec, [key]: list.slice(half), title: `${spec.title} (continued)`, subtitle: undefined, body: undefined, style: nextStyle } as SlideSpec;
  const briefList = (slide.brief[key as "bullets"] as unknown[] | undefined) ?? list;
  const bHalf = Math.ceil(briefList.length / 2);
  await updateSlideBrief(projectId, index, { ...slide.brief, [key]: briefList.slice(0, bHalf) });
  await patchSlideSpec(projectId, index, first);
  await setSlideStatus(projectId, index, "review");
  await insertSlideAfter(projectId, index, { ...slide.brief, title: second.title, subtitle: undefined, body: undefined, [key]: briefList.slice(bHalf) }, second);
  await updateProject(projectId, { currentIndex: index, stage: "designing" });
  await reviewCard(projectId, index, `Split slide ${index + 1}: the first ${half} ${key} stay here, the rest moved to a new slide ${index + 2}.`);
  return { slide: index + 1, newSlide: index + 2, moved: list.length - half };
}

// ─────────────── slide order: remove / move ───────────────

const titleOf = (p: Project, i: number) => p.slides[i]?.spec?.title ?? p.slides[i]?.brief.title ?? `slide ${i + 1}`;
const canRestructure = (p: Project) => p.stage !== "outline" && p.slides.length > 0;
/** the slide titles in their current order (for the agent's reply) */
const slideOrder = async (projectId: string) => {
  const p = await need(projectId);
  return p.slides.map((_, i) => titleOf(p, i));
};

/** Remove slides (1 or more, 0-based indices). The rest close up; approvals are kept. */
export async function deleteSlides(projectId: string, indices: number[], r: Reporter) {
  const p = await need(projectId);
  if (!canRestructure(p)) throw new ActionError("There are no slides yet — plan the outline first.");
  const list = [...new Set(indices)].sort((a, b) => b - a); // from the end, so earlier indices stay valid
  const bad = list.find((i) => i < 0 || i >= p.slides.length);
  if (bad !== undefined) throw new ActionError(`The video has ${p.slides.length} slides — slide ${bad + 1} doesn't exist.`);
  if (list.length >= p.slides.length) throw new ActionError("A video needs at least one slide, so I can't remove all of them.");
  const titles = [...list].reverse().map((i) => `slide ${i + 1} “${titleOf(p, i)}”`);
  r.status("editing", list.length > 1 ? `Removing ${list.length} slides…` : `Removing slide ${list[0] + 1}…`);
  for (const i of list) await deleteSlideAt(projectId, i);
  const after = await need(projectId);
  // keep the same slide in view when it still exists; otherwise the slide that took the removed one's place
  const current = Math.min(after.slides.length - 1, Math.max(0, p.currentIndex - list.filter((i) => i < p.currentIndex).length));
  const allApproved = after.slides.every((s) => s.status === "approved");
  await updateProject(projectId, { currentIndex: current, ...(p.stage === "designing" && allApproved ? { stage: "complete" as const } : {}) });
  return { removed: list.map((i) => i + 1).reverse(), titles, remaining: after.slides.length };
}

/** Move the slide at `from` so it ends up at position `to` (0-based). Designs and approvals travel with it. */
export async function moveSlide(projectId: string, from: number, to: number, r: Reporter) {
  const p = await need(projectId);
  if (!canRestructure(p)) throw new ActionError("There are no slides yet — plan the outline first.");
  const n = p.slides.length;
  if (from < 0 || from >= n) throw new ActionError(`The video has ${n} slides — slide ${from + 1} doesn't exist.`);
  const dest = Math.min(n - 1, Math.max(0, to));
  if (dest === from) throw new ActionError(`Slide ${from + 1} is already in that position.`);
  r.status("editing", `Moving slide ${from + 1} to position ${dest + 1}…`);
  const title = titleOf(p, from);
  await moveSlideTo(projectId, from, dest);
  await updateProject(projectId, { currentIndex: dest });
  return { moved: title, from: from + 1, to: dest + 1, order: await slideOrder(projectId) };
}

/** Exchange two slides' positions. */
export async function swapSlides(projectId: string, a: number, b: number, r: Reporter) {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  if (lo === hi) throw new ActionError("Pick two different slides to swap.");
  const p = await need(projectId);
  if (!canRestructure(p)) throw new ActionError("There are no slides yet — plan the outline first.");
  if (lo < 0 || hi >= p.slides.length) throw new ActionError(`The video has ${p.slides.length} slides — use slide numbers from 1 to ${p.slides.length}.`);
  r.status("editing", `Swapping slides ${lo + 1} and ${hi + 1}…`);
  // hi → lo's place (lo shifts to lo+1), then that one → hi
  await moveSlideTo(projectId, hi, lo);
  await moveSlideTo(projectId, lo + 1, hi);
  await updateProject(projectId, { currentIndex: lo });
  return { swapped: [lo + 1, hi + 1], order: await slideOrder(projectId) };
}
