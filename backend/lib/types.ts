import type { Item, Layout, SlideSpec, Stat } from "../runtime/types";
import type { StartOptions } from "./start-options";
import type { VoiceSettings } from "./voice/voices";
import type { MediaModels } from "./media-models";

export type ProjectMode = "prompt" | "upload";
export type ProjectStage = "outline" | "outline_review" | "designing" | "complete";
export type SlideStatus = "pending" | "review" | "approved";
export type Mood = "calm" | "energetic" | "playful" | "elegant" | "techy" | "bold";
export const MOODS: Mood[] = ["energetic", "calm", "playful", "elegant", "techy", "bold"];

/**
 * What each slide (scene) is made of, chosen in the chat. Kept separate:
 *  - "slides": animated slides only, by the slide designer (with its component libraries); no generated media
 *  - "image" / "video": the animated slide over a generated image or video clip as its background (the image / video
 *    agents, agents/generate.ts)
 * A project without a saved choice reads as "slides".
 */
export const OUTPUT_MODES = ["slides", "image", "video"] as const;
export type OutputMode = (typeof OUTPUT_MODES)[number];

/** What a slide should say — from the LLM outline (prompt mode) or parsed from an upload. */
export interface SlideBrief {
  layout?: Layout;
  title: string;
  goal?: string;
  subtitle?: string;
  body?: string;
  bullets?: string[];
  items?: Item[];
  stats?: Stat[];
  /** `asset:<id>` */
  image?: string;
  /** every uploaded picture/clip for this slide (`asset:<id>`; `image` is the first) */
  images?: string[];
  /** true when content is fixed (uploaded slides): the designer must not rewrite it */
  locked?: boolean;
  /** a few words for a stock video behind this slide (from the outline), e.g. "solar panels on a roof" */
  footage?: string;
  /**
   * An AI film's shot shown as this slide (studio ↔ films link, lib/film/project-link.ts): the slide plays the shot's
   * chosen clip (or shows its chosen picture); the film keeps the shot's data. `item`: the film item now shown,
   * `poster`: a still for thumbnails (`asset:<id>`), `voice`: the narration recording now used as its voiceover.
   */
  film?: { filmId: string; shotId: string; item?: string; poster?: string; voice?: string };
  /** the latest generated image / clip for this slide: its prompt (regenerating with feedback starts from it) */
  shot?: { kind: "image" | "video"; prompt: string; provider: string; model: string; ref: string; promptVersion?: string };
}

/** Text edits typed by the user (click-to-edit). Each field present replaces the slide's text exactly. */
export interface SlideTextPatch {
  title?: string;
  subtitle?: string;
  body?: string;
  bullets?: string[];
  items?: Item[];
  stats?: Stat[];
  /** the voiceover script */
  narration?: string;
}

export interface Slide {
  id: number;
  index: number;
  status: SlideStatus;
  brief: SlideBrief;
  spec: SlideSpec | null;
  revision: number;
  updatedAt: string;
}

export interface Message {
  id: number;
  role: "user" | "assistant";
  kind: "text" | "outline" | "slide_review" | "complete" | "error" | "status" | "question" | "confirm";
  content: string;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  mode: ProjectMode;
  stage: ProjectStage;
  theme: string;
  slideCount: number;
  approvedCount: number;
  updatedAt: string;
}

/** A deleted video waiting in the Bin: restorable until `purgeAt`, then removed for good. */
export interface BinItem extends ProjectSummary {
  deletedAt: string;
  purgeAt: string;
}

/** An image or video clip the user uploaded to a project, for the agent to place on slides. */
export interface MediaAsset {
  /** `asset:<id>` — what slides store */
  ref: string;
  name: string;
  mime: string;
  kind: "image" | "video";
  bytes: number;
}

export interface Project {
  id: string;
  title: string;
  mode: ProjectMode;
  prompt: string;
  theme: string;
  mood: Mood;
  stage: ProjectStage;
  currentIndex: number;
  sourceName: string | null;
  /** start-screen options: template, audience, slide count, mood, language */
  options: StartOptions;
  /** what each slide is made of: slides only, or a generated image / video per slide (chosen in the chat) */
  output: OutputMode;
  /** the image / video model used when slides get a generated image or clip (chosen in the chat) */
  mediaModels: MediaModels;
  /** voiceover settings */
  voiceover: VoiceSettings;
  createdAt: string;
  updatedAt: string;
  slides: Slide[];
  messages: Message[];
  /** uploaded images / video clips */
  media: MediaAsset[];
}
