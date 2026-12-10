import "server-only";
import {
  AfterInvocationEvent,
  AfterToolCallEvent,
  BeforeModelCallEvent,
  BeforeToolCallEvent,
  InterventionHandler,
  type LocalAgent,
  type Plugin,
} from "@strands-agents/sdk";
import { getProject } from "@backend/lib/data/projects";
import type { LlmPhase } from "@agents/llm";
import type { Project } from "@backend/lib/types";
import { ALL_COMPONENTS } from "@backend/runtime/registry";
import { SLOT_CATEGORY, type Slot } from "@backend/runtime/types";
import type { ModelTurn } from "./model";
import { leaksPrompt, looksLikeInjection, sanitize } from "@agents/injection";

/**
 * Strands harness for the Director agent — everything around the model that makes its tool use reliable and the
 * conversation interactive, built on the SDK's extension points:
 *
 *  - Tool gating  (`toolsFor`)         only the tools that make sense in the current stage are offered, so a small
 *                                      model chooses among a few options instead of ten.
 *  - Intervention (`DirectorGuard`)    checks every tool call before it runs: denies repeats, wrong slide numbers,
 *                                      approvals the user didn't give and actions the stage doesn't allow — the
 *                                      reason goes back to the model so it can choose again (within the turn limit).
 *                                      Feedback arguments are grounded in what the user actually said.
 *  - Plugin       (`DirectorHarness`)  hooks for live status, a record of every tool result, and a trace line.
 *  - Reply        (`composeReply`)     after the actions, one conversational message: the model's reply (or a
 *                                      template when it is unusable) + one-click suggestions for the next step.
 */

/** Everything the harness learns during one chat turn. */
export interface TurnState {
  projectId: string;
  message: string;
  /** latest conversational output of the model (reasoning, reply, suggestions) */
  thought: string;
  reply: string;
  suggestions: string[];
  /** tool calls that ran (or were denied) this turn, in order */
  calls: { name: string; input: Record<string, unknown>; ok: boolean; result?: Record<string, unknown>; error?: string }[];
  /** a tool already posted the conversational answer (answer_question / ask_user) */
  answered: boolean;
  modelCalls: number;
  startedAt: number;
  /** system prompts a reply must never quote (output filter) */
  prompts?: string[];
}

export function newTurn(projectId: string, message: string): TurnState {
  return { projectId, message, thought: "", reply: "", suggestions: [], calls: [], answered: false, modelCalls: 0, startedAt: Date.now() };
}

/** Wire the model's conversational output into the turn (passed to LocalGrammarModel as `onTurn`). */
export const recordModelTurn = (turn: TurnState) => (t: ModelTurn) => {
  turn.thought = t.thought;
  turn.reply = t.reply;
  turn.suggestions = t.suggestions;
};

// ───────────────────────── shared intent rules ─────────────────────────

/** the message says (somewhere) that the user accepts what they see — never an approval itself: only the Approve buttons approve */
export const APPROVAL_INTENT = /\b(approve[sd]?|yes|yep|yeah|ok|okay|looks? (?:good|great|fine)|lgtm|perfect|great|nice|love it|ship it|go ahead|move on|next slide|proceed|continue)\b|👍|✅/i;

/**
 * A genuine information question ("why is…?", "what effect…?") — not a polite request ("can you make…?", "how about…?").
 * For these the agent is offered only answer_question, so the grammar forces a real answer (a 3B model otherwise tends
 * to echo the question back via ask_user).
 */
export const isInfoQuestion = (m: string) =>
  /\?\s*$/.test(m.trim()) && /^\s*(why|what|which|who|when|where|is|are|does|do|did|was|were|how (?!about)\w+)\b/i.test(m) && !/^\s*(can|could|would|will) you\b/i.test(m);

/**
 * The prompt the project was created from, before any outline exists: it is the video's topic even when phrased as a
 * question ("How credit score works?"). Decided by the message's role, not its wording — later questions about the
 * project, its slides or the app still go to answer_question.
 */
export const isOpeningPrompt = (p: Project, m: string) => {
  const norm = (t: string) => t.trim().replace(/\s+/g, " ").toLowerCase();
  return p.mode === "prompt" && p.stage === "outline" && !p.slides.length && !!norm(m) && norm(sanitize(p.prompt ?? "")) === norm(m);
};

/**
 * The feedback a design tool acts on must come from what the user just said. A 3B model sometimes copies older text
 * from its history (e.g. the original video request) into `feedback`; keep the model's wording only when it is drawn
 * from the current message (e.g. "more energetic" out of "switch to sunset and make slide 2 more energetic").
 */
export function groundFeedback(modelFeedback: string | undefined, userMessage: string): string {
  const words = (t: string) => t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const fb = words(modelFeedback ?? "");
  // whichever text is forwarded, injected orders are removed first (agents/injection.ts)
  if (!fb.length) return sanitize(userMessage);
  const said = new Set(words(userMessage));
  const overlap = fb.filter((w) => said.has(w)).length / fb.length;
  return overlap >= 0.6 ? sanitize(modelFeedback) : sanitize(userMessage);
}

// ───────────────────────── vague requests ─────────────────────────

/** words that carry no request on their own ("can you change it please") */
const FILLER = new Set(
  "a an the it its this that these those them me my i you we us our your please pls can could would will should just maybe now again also some something anything thing stuff do does did make made change changes changed fix edit update modify tweak improve better one bit little more less lot really very so too ok okay hmm hm meh idk huh well um uh like what how not sure know dont don't let lets let's go see".split(" "),
);
/**
 * A request too vague to act on ("change it", "hmm", "make it better", "something else"): no content word at all.
 * For these the agent is offered only ask_user, so it asks instead of guessing a redesign.
 */
export function isVague(message: string): boolean {
  const w = message.toLowerCase().match(/[a-z']+|\d+/g) ?? [];
  if (!w.length) return true;
  return w.every((x) => FILLER.has(x));
}

/** Words that name where an effect goes ("headline", "transition"…) → the slide slot. */
const SLOT_WORDS: [RegExp, Slot][] = [
  [/\b(title|headline|heading)\b/i, "title"],
  [/\btransitions?\b/i, "transition"],
  [/\b(background|backdrop)\b/i, "background"],
  [/\b(list|bullets?|items)\b/i, "items"],
  [/\b(counters?|numbers?|stats?)\b/i, "number"],
  [/\b(chart|graph)\b/i, "chart"],
  [/\b(icons?|ornaments?|decor)\b/i, "decor"],
];
const GENERIC = new Set(["effect", "effects", "animation", "animate", "slide", "title", "headline", "heading", "background", "transition", "text", "make", "more", "less", "with", "from", "into", "that", "this", "use", "the", "and", "for"]);

/**
 * The user named a specific effect for a specific part of the slide ("typewriter effect for the headline", "iris
 * transition") — a word of the message is a component name in that slot's category. That is apply_component's job:
 * design_slide would let the designer pick something else.
 */
export function namedEffect(message: string): { slot: Slot; effect: string } | null {
  const msg = message.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const [re, slot] of SLOT_WORDS) {
    if (!re.test(message)) continue;
    const pool = ALL_COMPONENTS.filter((c) => c.category === SLOT_CATEGORY[slot]);
    for (const w of msg) {
      if (w.length < 4 || GENERIC.has(w)) continue;
      if (pool.some((c) => (c.name.toLowerCase().match(/[a-z0-9]+/g) ?? ([] as string[])).includes(w))) return { slot, effect: w };
    }
  }
  return null;
}

// ───────────────────────── slide order: remove / move / swap ─────────────────────────

/** the user asks to remove a slide (the guard refuses delete_slide without it) */
export const DELETE_INTENT = /\b(remove|delete|drop|discard|erase|get rid of|take (?:it|this|that|them|those|these|(?:the\s+)?slides?(?:\s*#?\d{1,2})?)\s+out|take out|cut|(?:don'?t|do not|no longer) need)\b/i;
/** parts of a slide: "remove the subtitle on slide 2" removes a part (edit_text / apply_component), not the slide */
const SLIDE_PART = /\b(title|subtitle|heading|headline|text|body|bullets?|points?|words?|lines?|images?|pictures?|photos?|logo|icons?|background|animations?|effects?|transitions?|charts?|graphs?|numbers?|stats?|captions?|cards?|buttons?|links?|emojis?|narration|voice(?:over)?|music|videos?|clips?|footage)\b/i;

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** slides the message names by title ("I don't need the What Users Say slide") → 1-based numbers */
export function slidesNamed(message: string, p: Project): number[] {
  const m = ` ${norm(message)} `;
  return p.slides
    .map((s, i) => ({ n: i + 1, t: norm(s.spec?.title ?? s.brief.title ?? "") }))
    .filter((x) => x.t.length >= 4 && m.includes(` ${x.t} `))
    .map((x) => x.n);
}
/** the message with the named slide titles taken out (so a title like "Key Stats" isn't read as a slide part) */
const withoutTitles = (message: string, p: Project) =>
  p.slides.reduce((m, s) => {
    const t = norm(s.spec?.title ?? s.brief.title ?? "");
    return t.length >= 4 ? m.replace(new RegExp(`\\b${t.replace(/ /g, "\\W+")}\\b`, "gi"), " ") : m;
  }, message);
/** the user asks to change the order (the guard refuses move_slide without it) */
/** The user wants an ADDITIONAL slide ("put this image on a new slide", "add a slide about pricing after slide 3"). */
export const NEW_SLIDE_INTENT = /\b(?:new|another|extra|additional|separate|fresh)\s+slides?\b|\b(?:add|insert|create|make)\s+(?:a|one|1)?\s*slides?\b(?!\s*#?\s*\d)/i;
export const MOVE_INTENT = /\b(move|put|place|shift|bring|reorder|re-order|rearrange|swap|switch|exchange|order|before|after|first|last|end|start|beginning)\b/i;

const ORDINAL: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
/** "slide 2", "slide #2", "2nd slide", "second slide", "last slide", "this slide" */
const SLIDE_REF = String.raw`(?:slide\s*#?\s*\d{1,2}|\d{1,2}(?:st|nd|rd|th)\s+slide|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|final)\s+slide|(?:this|current)\s+slide)`;
const LEAD = String.raw`^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:(?:just|now|also)\s+)?`;
const TAIL = String.raw`(?:\s+(?:from|in|out of)\s+(?:the\s+|my\s+)?(?:slides|video|deck|presentation))?\s*(?:,?\s*please)?\s*[.!?]*$`;

/** a slide reference → 0-based index (null when it can't be read) */
function slideIndex(ref: string, count: number, inView: number): number | null {
  const r = ref.toLowerCase();
  if (/\b(this|current)\b/.test(r)) return inView;
  if (/\b(last|final)\b/.test(r)) return count - 1;
  const word = r.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/)?.[1];
  if (word) return ORDINAL[word] - 1;
  const n = Number(r.match(/\d{1,2}/)?.[0]);
  return n >= 1 ? n - 1 : null;
}

export type SlideOrderCommand = { op: "delete"; slides: number[] } | { op: "move"; from: number; to: number } | { op: "swap"; a: number; b: number };

/**
 * A clear "remove slide 2" / "move slide 1 after slide 4" / "swap slides 2 and 3" command, parsed without the model
 * (fast and exact; anything less clear goes to the model, which has delete_slide / move_slide). The whole message must
 * be the command, so "remove the subtitle from slide 2" stays an edit. Indices are 0-based; `to` is the final position.
 */
export function parseSlideOrder(message: string, count: number, inView: number): SlideOrderCommand | null {
  const m = message.trim().replace(/\s+/g, " ");

  // remove slide 2 · delete slides 2 and 4 · get rid of the last slide · drop slide 3 from the video
  const del = m.match(new RegExp(String.raw`${LEAD}(?:remove|delete|drop|discard|erase|get rid of|take out|cut)\s+(?:the\s+)?(${SLIDE_REF}|slides\s*#?\s*\d{1,2}(?:\s*(?:,|and|&)\s*(?:slide\s*)?#?\s*\d{1,2})+)${TAIL}`, "i"));
  if (del) {
    const ref = del[1];
    const slides = /^slides\b/i.test(ref)
      ? [...ref.matchAll(/\d{1,2}/g)].map((x) => Number(x[0]) - 1)
      : [slideIndex(ref, count, inView)].filter((x): x is number => x !== null);
    return slides.length ? { op: "delete", slides } : null;
  }

  // swap slides 2 and 3 · switch slide 1 with slide 4
  const swap = m.match(new RegExp(String.raw`${LEAD}(?:swap|switch|exchange)\s+(?:the\s+)?(?:slides?\s*)?#?\s*(\d{1,2})\s*(?:and|with|&|,)\s*(?:slide\s*)?#?\s*(\d{1,2})${TAIL}`, "i"));
  if (swap) return { op: "swap", a: Number(swap[1]) - 1, b: Number(swap[2]) - 1 };

  // move slide 1 after slide 4 · put the last slide before slide 2
  const rel = m.match(
    new RegExp(String.raw`${LEAD}(?:move|put|place|shift|bring)\s+(?:the\s+)?(${SLIDE_REF})\s+(?:to\s+(?:be\s+)?|so\s+(?:that\s+)?it(?:'s|\s+is|\s+comes)\s+)?(?:right\s+|just\s+|directly\s+)?(before|after|ahead of|in front of|behind)\s+(?:the\s+)?(${SLIDE_REF}|\d{1,2}(?:st|nd|rd|th)?|first|last)${TAIL}`, "i"),
  );
  if (rel) {
    const from = slideIndex(rel[1], count, inView);
    const target = /^\d/.test(rel[3]) ? Number(rel[3].match(/\d+/)![0]) - 1 : slideIndex(/slide/i.test(rel[3]) ? rel[3] : `${rel[3]} slide`, count, inView);
    if (from === null || target === null) return null;
    const after = /after|behind/i.test(rel[2]);
    const to = after ? (from < target ? target : target + 1) : from < target ? target - 1 : target;
    return { op: "move", from, to };
  }

  // move slide 3 to the end / to the start / to position 2 / to slide 2 · make slide 4 the first slide
  const abs =
    m.match(new RegExp(String.raw`${LEAD}(?:move|put|place|shift|bring)\s+(?:the\s+)?(${SLIDE_REF})\s+(?:to|at|into)\s+(?:the\s+)?(end|back|start|beginning|front|top|first|last|(?:position|place|spot|slide)\s*#?\s*\d{1,2}|\d{1,2}(?:st|nd|rd|th)?)(?:\s+(?:position|place|spot|slide))?${TAIL}`, "i")) ??
    m.match(new RegExp(String.raw`${LEAD}make\s+(?:the\s+)?(${SLIDE_REF})\s+(?:the\s+)?(first|last|\d{1,2}(?:st|nd|rd|th))\s+(?:slide|one)${TAIL}`, "i"));
  if (abs) {
    const from = slideIndex(abs[1], count, inView);
    const where = abs[2].toLowerCase();
    const to = /^(end|back|last)$/.test(where) ? count - 1 : /^(start|beginning|front|top|first)$/.test(where) ? 0 : Number(where.match(/\d+/)?.[0]) - 1;
    return from === null || !Number.isInteger(to) ? null : { op: "move", from, to };
  }
  return null;
}

// ───────────────────────── tool gating ─────────────────────────

/** Tools offered this turn — fewer, relevant choices make a small model pick the right one. */
/** What the gating needs to know about the project's shots (Shots panel). */
export interface ShotsSummary {
  count: number;
  /** shots with at least one take */
  withTakes: number;
  /** image shots with at least one take (can be edited / used as a first frame) */
  pictures: number;
}

/** The user is talking about shots / takes / variations (the Shots panel), not about a slide. */
export const SHOT_INTENT = /\b(shots?|takes?|variations?|versions?|first[- ]frame|last[- ]frame|start(?:ing)?[- ]frame|keyframes?|frames? to video)\b|\b(?:\d|two|three|four)\s+(?:images|pictures|photos|stills|clips|videos)\b/i;
const EDIT_PICTURE = /\b(edit|change|fix|remove|replace|add|recolou?r|retouch)\b/i;

export function toolsFor<T extends { name: string }>(project: Project, message: string, all: T[], shots?: ShotsSummary): T[] {
  if (isInfoQuestion(message)) return all.filter((t) => t.name === "answer_question");
  // too vague to act on: ask, don't guess (a 3B model otherwise redesigns on "hmm" or "change it")
  if (project.stage !== "outline" && project.slides.length && isVague(message)) return all.filter((t) => t.name === "ask_user");
  const designing = project.stage === "designing" || project.stage === "complete";
  const allowed = new Set<string>(["answer_question", "ask_user", "change_theme"]);
  // outline feedback revises the outline: in review, a clear message is acted on with plan_outline, not a question
  if (project.stage === "outline_review" && project.mode === "prompt") allowed.delete("ask_user");
  if (!designing && project.mode === "prompt") allowed.add("plan_outline");
  // no approval tool: the outline and slides are approved only with the user's Approve buttons
  if (designing) allowed.add("design_slide");
  if (designing && project.slides.some((s) => s.spec)) ["edit_text", "apply_component", "split_slide", "background_video"].forEach((t) => allowed.add(t));
  if (designing && project.media.length) allowed.add("place_media");
  // a new slide (with the user's image / clip, or about a topic): only when they ask for one
  if (designing && NEW_SLIDE_INTENT.test(message)) allowed.add("add_slide");
  // the image / video agents: a generated picture or clip for a slide
  if (designing) allowed.add("generate_media");
  // removing / reordering slides works on the outline and on designed slides alike
  if (project.stage !== "outline" && project.slides.length) ["delete_slide", "move_slide"].forEach((t) => allowed.add(t));
  // shots and takes (Phase 1): offered only when the user talks about shots / takes / variations, so slide requests
  // keep their small, focused tool set
  if (SHOT_INTENT.test(message)) {
    ["generate_shot", "generate_image"].forEach((t) => allowed.add(t));
    if (shots?.count) allowed.add("regenerate_shot");
    if (shots?.withTakes) allowed.add("choose_take");
    if (shots?.pictures && EDIT_PICTURE.test(message)) allowed.add("edit_image");
  }
  return all.filter((t) => allowed.has(t.name));
}

// ───────────────────────── intervention: check each call before it runs ─────────────────────────

const SLIDE_TOOLS = new Set(["design_slide", "edit_text", "apply_component", "place_media", "split_slide", "background_video", "generate_media"]);
const NEEDS_DESIGN = new Set(["edit_text", "apply_component", "split_slide", "background_video"]);
const GROUNDED = new Set(["plan_outline", "design_slide", "place_media"]);

const callKey = (name: string, input: unknown) => `${name}:${JSON.stringify(input ?? {})}`;

export class DirectorGuard extends InterventionHandler {
  readonly name = "prompt-motion:director-guard";
  // a bug in a check must not block the user's request: the actions validate again (ActionError)
  override readonly onError = "proceed" as const;

  constructor(private turn: TurnState) {
    super();
  }

  override async beforeToolCall(event: BeforeToolCallEvent) {
    const name = event.toolUse.name;
    const input = (event.toolUse.input ?? {}) as Record<string, unknown>;
    const p = await getProject(this.turn.projectId);
    if (!p) return { type: "proceed" as const };

    // efficiency: never run the same call twice in one turn
    if (this.turn.calls.some((c) => c.ok && callKey(c.name, c.input) === callKey(name, input)))
      return { type: "deny" as const, reason: `${name} with these arguments already ran this turn. Do not repeat it.` };

    if (SLIDE_TOOLS.has(name)) {
      const n = Number(input.slide);
      if (!p.slides.length) return { type: "deny" as const, reason: "There are no slides yet — plan the outline first (plan_outline)." };
      if (!Number.isInteger(n) || n < 1 || n > p.slides.length)
        return { type: "deny" as const, reason: `The video has ${p.slides.length} slides — use a slide number from 1 to ${p.slides.length} (slide in view: ${p.currentIndex + 1}).` };
      if (NEEDS_DESIGN.has(name) && !p.slides[n - 1].spec)
        return { type: "deny" as const, reason: `Slide ${n} has not been designed yet — use design_slide for it first.` };
    }

    if (name === "design_slide") {
      // "looks good, next slide" — moving on needs the slide in review approved, which only the user's Approve button does
      const inReview = p.slides.find((s) => s.status === "review");
      if (inReview && Number(input.slide) !== inReview.index + 1 && APPROVAL_INTENT.test(this.turn.message))
        return { type: "deny" as const, reason: `Slide ${inReview.index + 1} is waiting for approval, which only the user's Approve button gives — ask_user to press Approve on slide ${inReview.index + 1}.` };
      const named = namedEffect(this.turn.message);
      if (named)
        return {
          type: "deny" as const,
          reason: `The user named a specific effect — use apply_component with slot "${named.slot}" and effect "${named.effect}" (slide ${Number(input.slide) || p.currentIndex + 1}), not design_slide.`,
        };
    }

    if (name === "delete_slide") {
      const list = Array.isArray(input.slides) ? input.slides.map(Number) : [];
      // destructive: only when the user asked to remove something, never on a model's own initiative
      if (!DELETE_INTENT.test(this.turn.message)) return { type: "deny" as const, reason: "The user did not ask to remove a slide. Act on what they asked." };
      // "remove the subtitle on slide 2" removes part of a slide, never the whole slide
      const rest = withoutTitles(this.turn.message, p);
      if (SLIDE_PART.test(rest) && !/\b(whole|entire|full)\s+slides?\b/i.test(rest))
        return {
          type: "deny" as const,
          reason: `The user wants to remove the ${rest.match(SLIDE_PART)![0]} from a slide, not the slide itself — use edit_text (text) or apply_component (effects), or ask_user if unsure.`,
        };
      // slides named by title are the ones to remove: a small model often picks a neighbouring number, so the call is
      // corrected to exactly the slides the user named (unambiguous: their titles are in the message)
      const named = slidesNamed(this.turn.message, p);
      if (named.length && !named.every((n) => list.includes(n))) {
        // keep any slide numbers the user also typed ("remove slide 2 and the What Users Say slide")
        const typed = [...this.turn.message.matchAll(/\bslides?\s*#?\s*(\d{1,2}(?:\s*(?:,|and|&)\s*\d{1,2})*)/gi)].flatMap((m) => [...m[1].matchAll(/\d{1,2}/g)].map((d) => Number(d[0])));
        const slides = [...new Set([...typed.filter((n) => n >= 1 && n <= p.slides.length), ...named])].sort((a, b) => a - b);
        return { type: "transform" as const, apply: () => void (event.toolUse.input = { ...input, slides }), reason: "slides grounded in the titles the user named" };
      }
      if (!list.length || list.some((n) => !Number.isInteger(n) || n < 1 || n > p.slides.length))
        return { type: "deny" as const, reason: `The video has ${p.slides.length} slides — use slide numbers from 1 to ${p.slides.length}.` };
      if (new Set(list).size >= p.slides.length) return { type: "deny" as const, reason: "A video needs at least one slide — don't remove all of them." };
    }

    if (name === "move_slide") {
      const n = Number(input.slide);
      const t = Number(input.target);
      if (NEW_SLIDE_INTENT.test(this.turn.message)) return { type: "deny" as const, reason: "The user wants a NEW slide, not a different order — use add_slide." };
      if (!MOVE_INTENT.test(this.turn.message)) return { type: "deny" as const, reason: "The user did not ask to change the slide order. Act on what they asked." };
      // slides named by title must be the ones involved (moved, or the one it goes before / after)
      const named = slidesNamed(this.turn.message, p);
      if (named.length && !named.every((x) => x === n || x === t))
        return { type: "deny" as const, reason: `The user named ${named.map((x) => `slide ${x} “${p.slides[x - 1].spec?.title ?? p.slides[x - 1].brief.title}”`).join(" and ")} — use those slide numbers.` };
      if ([n, t].some((x) => !Number.isInteger(x) || x < 1 || x > p.slides.length))
        return { type: "deny" as const, reason: `The video has ${p.slides.length} slides — use slide numbers from 1 to ${p.slides.length}.` };
    }

    if (name === "edit_text") {
      // a named effect ("typewriter effect for the headline") is apply_component's job, not a wording change
      const named = /\b(effects?|animat\w*|transitions?|reveal\w*|motion)\b/i.test(this.turn.message) ? namedEffect(this.turn.message) : null;
      if (named)
        return {
          type: "deny" as const,
          reason: `The user asked for an effect, not new words — use apply_component with slot "${named.slot}" and effect "${named.effect}" (slide ${Number(input.slide) || p.currentIndex + 1}).`,
        };
      // exact words go onto the slide verbatim: injected orders in them are removed first
      const text = typeof input.text === "string" ? input.text : "";
      if (looksLikeInjection(text)) {
        const clean = sanitize(text);
        if (!clean) return { type: "deny" as const, reason: "That text only contained instructions to you, not words for the slide. Ask the user what the slide should say." };
        return { type: "transform" as const, apply: () => void (event.toolUse.input = { ...input, text: clean }), reason: "instructions removed from the slide text" };
      }
    }

    // the agent can never approve: only the user's Approve buttons (their own API routes) do
    if (name === "approve_step") return { type: "deny" as const, reason: "Only the user's Approve button approves — ask_user to press Approve, or act on what they asked." };

    // designing a slide would accept the outline: never from chat — the outline is approved only with the Approve button
    if ((name === "design_slide" || name === "place_media") && p.stage === "outline_review")
      return {
        type: "deny" as const,
        reason:
          p.mode === "prompt"
            ? "The outline is still waiting for approval — this is feedback on the outline: use plan_outline with it, or ask_user if it is too vague."
            : "The outline is still waiting for approval — ask_user to press Approve on the outline, or what to change.",
      };

    if (name === "plan_outline" && (p.stage === "designing" || p.stage === "complete"))
      return { type: "deny" as const, reason: "The outline is already approved — change slides with design_slide or edit_text." };

    // what a generated image / clip shows must come from what the user said (and never carries injected orders)
    if (name === "generate_media" && typeof input.description === "string") {
      const description = groundFeedback(input.description, this.turn.message);
      if (description !== input.description)
        return { type: "transform" as const, apply: () => void (event.toolUse.input = { ...input, description }), reason: "description grounded in the user's message" };
    }

    if (GROUNDED.has(name)) {
      const feedback = groundFeedback(typeof input.feedback === "string" ? input.feedback : undefined, this.turn.message);
      if (feedback !== input.feedback)
        return { type: "transform" as const, apply: () => void (event.toolUse.input = { ...input, feedback }), reason: "feedback grounded in the user's message" };
    }
    return { type: "proceed" as const };
  }
}

// ───────────────────────── plugin: status, results, trace ─────────────────────────

/** Tool results come back as text or JSON blocks — read them as an object. */
function readResult(e: AfterToolCallEvent): Record<string, unknown> {
  for (const c of e.result.content ?? []) {
    const block = c as { type?: string; json?: unknown; text?: string };
    if (block.type === "jsonBlock" && block.json && typeof block.json === "object") return block.json as Record<string, unknown>;
    if (block.type === "textBlock" && block.text) {
      try {
        const v = JSON.parse(block.text);
        if (v && typeof v === "object") return v as Record<string, unknown>;
      } catch {
        return { ok: e.result.status !== "error", error: e.result.status === "error" ? block.text : undefined, text: block.text };
      }
    }
  }
  return { ok: e.result.status !== "error" };
}

export class DirectorHarness implements Plugin {
  readonly name = "prompt-motion:director-harness";

  constructor(
    private turn: TurnState,
    private status: (phase: LlmPhase, text: string) => void,
  ) {}

  initAgent(agent: LocalAgent) {
    agent.addHook(BeforeModelCallEvent, () => {
      this.turn.modelCalls++;
      this.status("thinking", this.turn.modelCalls === 1 ? "Understanding your request…" : "Choosing a better action…");
    });

    agent.addHook(AfterToolCallEvent, (e) => {
      const result = readResult(e);
      const ok = e.result.status !== "error" && !e.error && result.ok !== false;
      this.turn.calls.push({
        name: e.toolUse.name,
        input: (e.toolUse.input ?? {}) as Record<string, unknown>,
        ok,
        result,
        error: ok ? undefined : String(result.error ?? e.error?.message ?? "failed"),
      });
    });

    agent.addHook(AfterInvocationEvent, () => {
      const t = this.turn;
      const calls = t.calls.map((c) => `${c.name}${c.ok ? "" : "✗"}`).join(",") || "none";
      console.info(`[director] ${Date.now() - t.startedAt}ms model×${t.modelCalls} tools=${calls} thought="${t.thought.slice(0, 120)}"`);
    });
  }
}

// ───────────────────────── reply + suggestions ─────────────────────────

const words = (t: string) => t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const TOOL_NAMES = /\b(plan_outline|add_slide|approve_step|design_slide|edit_text|apply_component|place_media|background_video|generate_media|change_theme|split_slide|delete_slide|move_slide|generate_shot|generate_image|regenerate_shot|edit_image|choose_take|answer_question|ask_user)\b/;

/** tools whose reply is built from the action's result (what was removed / the new order) */
const STRUCTURAL = new Set(["delete_slide", "move_slide", "swap_slides"]);

/** A usable model reply: a real sentence for the user, not JSON, tool names, the instructions or the user's message echoed back. */
function cleanReply(reply: string, message: string, prompts: string[] = []): string | null {
  const r = reply.replace(/\s+/g, " ").trim();
  if (r.length < 8 || /[{}[\]]/.test(r) || TOOL_NAMES.test(r)) return null;
  if (prompts.length && leaksPrompt(r, ...prompts)) return null;
  const said = new Set(words(message));
  const w = words(r);
  if (w.length && w.filter((x) => said.has(x)).length / w.length > 0.85) return null;
  return r;
}

/**
 * Truthful replies: the model's free text may only say what the project state confirms after the actions ran.
 * It is rejected (and a template built from the state is used) when it
 *  - claims an approval or moving on: the agent never approves, only the user's Approve button does;
 *  - says the video is finished while it isn't;
 *  - names a slide number that no action touched and that isn't the slide in view;
 *  - claims a change to every slide when only one slide was changed (only a theme change applies to all).
 */
export function replyMatchesState(reply: string, p: Project, calls: TurnState["calls"]): boolean {
  const r = reply.toLowerCase();
  if (/\b(?:approved|approving|approve[sd]? (?:it|this|that|the|slide)|moving on to|move on to|on to slide|next up is slide|let'?s go to slide)\b/.test(r)) return false;
  if (/\b(?:(?:video|presentation|deck) is (?:now )?(?:ready|complete|finished|done)|all (?:slides )?(?:are )?(?:done|finished|complete)|everything is (?:done|ready))\b/.test(r) && p.stage !== "complete") return false;
  const done = calls.filter((c) => c.ok);
  const touched = new Set<number>([p.currentIndex + 1]);
  for (const c of done) {
    for (const k of ["slide", "target", "to", "from"]) if (Number.isInteger(Number(c.input[k]))) touched.add(Number(c.input[k]));
    for (const k of ["slides"]) if (Array.isArray(c.input[k])) (c.input[k] as unknown[]).forEach((x) => touched.add(Number(x)));
    for (const k of ["slide", "newSlide", "from", "to"]) if (Number.isInteger(Number(c.result?.[k]))) touched.add(Number(c.result![k]));
  }
  for (const m of r.matchAll(/\bslides?\s*#?\s*(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s+slide\b/g)) {
    const n = Number(m[1] ?? m[2]);
    if (!touched.has(n)) return false;
  }
  if (/\b(?:all|every|each)\s+(?:of\s+)?(?:the\s+|your\s+)?slides?\b|\b(?:whole|entire)\s+video\b/.test(r) && !done.some((c) => c.name === "change_theme")) return false;
  return true;
}

/** Suggestions are what the user might say next: short, distinct, not questions, not what they just said. */
function cleanSuggestions(list: string[], message: string): string[] {
  const seen = new Set([message.trim().toLowerCase()]);
  const out: string[] = [];
  for (const raw of list) {
    const s = raw.replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");
    const key = s.toLowerCase();
    if (s.length < 3 || s.length > 48 || s.endsWith("?") || /[{}[\]]/.test(s) || TOOL_NAMES.test(s) || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out.slice(0, 3);
}

/** Next steps when the model's suggestions are unusable — based on where the project is now. */
function defaultSuggestions(p: Project): string[] {
  if (p.stage === "outline") return ["Plan a 5-slide video", "Make it playful and colourful"];
  if (p.stage === "outline_review") return ["Make it shorter", "Add a closing call to action"];
  const review = p.slides.find((s) => s.status === "review");
  if (review) return ["Make it more energetic", "Try a different layout"];
  if (p.stage === "complete") return ["Make slide 1 punchier", "Switch to the sunset theme", "Add a typewriter title on slide 1"];
  return [`Design slide ${p.currentIndex + 1}`];
}

/** No approval chips: a chip is sent as a chat message, and approval happens only with the Approve buttons. */
function withoutApprove(list: string[]): string[] {
  return list.filter((s) => !APPROVAL_INTENT.test(s)).slice(0, 3);
}

/** Conversational fallback for each action, when the model's own reply is unusable. */
function templateReply(c: TurnState["calls"][number], p: Project): string {
  const n = Number(c.input.slide);
  const r = c.result ?? {};
  // waiting for the user's Confirm button: nothing was done yet
  if (r.pending && typeof r.message === "string") return r.message;
  switch (c.name) {
    case "plan_outline":
      return "I've sketched the story for your video. Want a slide added, removed or reordered before we design?";
    case "design_slide":
      return `I reworked slide ${n} following your note. How does it feel now?`;
    case "edit_text":
      return `Done — the ${String(c.input.field ?? "text")} on slide ${n} now says exactly what you asked.`;
    case "apply_component":
      return `I put that effect on slide ${n}. Want to try a different one, or keep it?`;
    case "place_media":
      return `I built slide ${n} around ${r.media ? String(r.media) : "your file"}. Should it be bigger, or paired with different text?`;
    case "background_video":
      return r.removed
        ? `Slide ${n} is back on its animated background. Want a different video instead?`
        : r.source === "upload"
          ? `Your video “${String(r.query ?? "clip")}” now plays behind slide ${n}. Want it on another slide too?`
          : `Slide ${n} now has “${String(r.query ?? "a stock video")}” playing behind it, by ${String(r.by ?? "a stock creator")} on ${r.source === "pexels" ? "Pexels" : "Pixabay"}. Want another one?`;
    case "generate_media":
      return `I made a new ${c.input.kind === "image" ? "image" : "video clip"} for slide ${n} and laid the slide out around it. Keep it, or should I try another take?`;
    case "generate_shot":
    case "generate_image":
    case "regenerate_shot":
    case "edit_image": {
      const takes = Number(r.takes) || 1;
      const cost = typeof r.estimate === "number" ? ` (about ${r.estimate} credits)` : "";
      return `Generating ${takes} take${takes > 1 ? "s" : ""} of shot ${r.shot}${cost}. They'll appear in the Shots panel as they finish: pick the one you like.`;
    }
    case "choose_take":
      return `Shot ${r.shot} now uses take ${r.chosen}. Press Approve in the Shots panel when it's final.`;
    case "change_theme":
      return "The whole video now uses the new theme. Want to compare it with another one?";
    case "add_slide": {
      const at = Number(r.added ?? r.slide);
      return r.media
        ? `I added a new slide ${at} built around ${String(r.media)}. Want different text on it, or should it sit somewhere else?`
        : `I added a new slide ${at}. What should it say — or should I move it somewhere else?`;
    }
    case "split_slide":
      return `Slide ${n} was too full, so it's now two slides (${n} and ${n + 1}).`;
    case "delete_slide": {
      const titles = (r.titles as string[] | undefined) ?? [];
      const left = Number(r.remaining);
      const what = titles.length ? titles.join(" and ") : Array.isArray(c.input.slides) ? `slide${c.input.slides.length > 1 ? "s" : ""} ${(c.input.slides as number[]).join(" and ")}` : "the slide";
      return `Removed ${what}.${Number.isFinite(left) ? ` The video now has ${left} slide${left === 1 ? "" : "s"}.` : ""}`;
    }
    case "move_slide":
    case "swap_slides": {
      const order = ((r.order as string[] | undefined) ?? []).map((t, i) => `${i + 1}. ${t}`).join(" · ");
      const what = c.name === "swap_slides" ? `Swapped slides ${(r.swapped as number[])[0]} and ${(r.swapped as number[])[1]}.` : `Moved “${String(r.moved)}” from slide ${r.from} to slide ${r.to}.`;
      return order ? `${what} New order: ${order}` : what;
    }
    default:
      return "Done. What would you like to change next?";
  }
}

/**
 * A guard / action refusal is written for the model ("DENIED: The user did not ask … — use add_slide"). For the user it
 * becomes a question: the part of the reason that is about them, in their words, and an invitation to say more.
 */
export function clarifyingQuestion(error: string): string {
  const reason = error
    .replace(/^\s*(?:Error:\s*)?DENIED:\s*/i, "")
    .replace(/\s*Do not repeat it\.?/gi, "")
    .split(/(?<=[.!?])\s+|\s+—\s+/)
    .filter((part) => part && !TOOL_NAMES.test(part) && !/^(?:act on what|use those slide numbers|use slide numbers)/i.test(part.trim()))
    .join(" ")
    .replace(/\bThe user (?:did not|didn't) ask\b/gi, "it doesn't look like you asked")
    .replace(/\bthe user's\b/gi, "your")
    .replace(/\bThe user (wants|named|needs)\b/gi, (_, v: string) => `you ${v === "wants" ? "want" : v === "needs" ? "need" : v}`)
    .replace(/\bthe user\b/gi, "you")
    .replace(/[.\s]+$/, "")
    .trim();
  const lead = reason ? `I want to get this right before I change anything: ${reason[0].toLowerCase()}${reason.slice(1)}.` : "I want to get this right before I change anything.";
  return `${lead} What would you like me to do?`;
}

/** Answers to a clarifying question: the model's own ideas for this message first, then ones that fit the request and the project. */
function clarifyingOptions(turn: TurnState, p: Project): string[] {
  const view = p.currentIndex + 1;
  const fromRequest: string[] = [];
  if (/\b(images?|pictures?|photos?|clips?|videos?|media|files?)\b/i.test(turn.message) && p.media.length) fromRequest.push("Add it as a new slide", `Put it on slide ${view}`);
  else if (NEW_SLIDE_INTENT.test(turn.message)) fromRequest.push(`Add a new slide after slide ${view}`);
  return withoutApprove([...cleanSuggestions([...turn.suggestions, ...fromRequest], turn.message), ...defaultSuggestions(p)]).filter((s, i, all) => all.indexOf(s) === i).slice(0, 3);
}

/**
 * The agent's conversational message for the turn, or null when a tool already answered (answer_question /
 * ask_user). Facts are on the review cards the actions post; this adds the human side: what was done and why,
 * plus clickable next steps.
 */
export async function composeReply(turn: TurnState): Promise<{ content: string; meta: Record<string, unknown>; kind?: "question" } | null> {
  const p = await getProject(turn.projectId);
  if (!p || turn.answered) return null;
  const done = turn.calls.filter((c) => c.ok);
  const failed = turn.calls.filter((c) => !c.ok);
  const suggestions = withoutApprove(cleanSuggestions(turn.suggestions, turn.message).length ? cleanSuggestions(turn.suggestions, turn.message) : defaultSuggestions(p));
  // shown to the user under "Why this": drop the "-> tool_name" part the model writes for itself
  const reasoning =
    turn.thought
      .replace(/\s*(?:-+>|—\s*use\b).*$/, "")
      .replace(new RegExp(TOOL_NAMES.source, "g"), (t) => t.replace("_", " "))
      .trim() || undefined;

  if (!done.length) {
    if (!failed.length) return null; // the caller posts its own "not sure" question
    // every attempt was refused: don't end the conversation on an internal reason — ask the user what they meant,
    // with answers they can click (the conversation goes on from their reply)
    return { kind: "question", content: clarifyingQuestion(failed[failed.length - 1].error ?? ""), meta: { suggestions: clarifyingOptions(turn, p) } };
  }
  // slide removal / reordering: the reply states exactly what changed (from the action's result), never the model's guess
  const last = done[done.length - 1];
  const factual = STRUCTURAL.has(last.name);
  // the model's own words only when they match the post-action state (2.10); otherwise a template built from that state
  const modelReply = factual ? null : cleanReply(turn.reply, turn.message, turn.prompts);
  const content = (modelReply && replyMatchesState(modelReply, p, turn.calls) ? modelReply : null) ?? (factual ? done.filter((c) => STRUCTURAL.has(c.name)).map((c) => templateReply(c, p)).join("\n") : templateReply(last, p));
  return { content, meta: { suggestions, ...(reasoning ? { reasoning } : {}), tools: done.map((c) => c.name) } };
}

/** Suggestions for a message a tool posts itself (answer_question / ask_user). */
export async function turnSuggestions(turn: TurnState, extra: string[] = []): Promise<string[]> {
  const p = await getProject(turn.projectId);
  const list = cleanSuggestions([...extra, ...turn.suggestions], turn.message);
  return withoutApprove(p && !list.length ? defaultSuggestions(p) : list);
}

/** For turns handled without the model (attachments, image feedback, offline fallback): the same reply + chips. */
export function directTurn(projectId: string, message: string, name: string, input: Record<string, unknown>, result: Record<string, unknown> = {}): TurnState {
  const turn = newTurn(projectId, message);
  turn.calls.push({ name, input, ok: true, result });
  return turn;
}
