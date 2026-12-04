import type { Item, Layout, SlideSpec, Stat } from "../runtime/types";
import type { StartOptions } from "./start-options";
import type { VoiceSettings } from "./voice/voices";

export type ProjectMode = "prompt" | "upload";
export type ProjectStage = "outline" | "outline_review" | "designing" | "complete";
export type SlideStatus = "pending" | "review" | "approved";
export type Mood = "calm" | "energetic" | "playful" | "elegant" | "techy" | "bold";
export const MOODS: Mood[] = ["energetic", "calm", "playful", "elegant", "techy", "bold"];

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
  kind: "text" | "outline" | "slide_review" | "complete" | "error" | "status" | "question";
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
  /** voiceover settings */
  voiceover: VoiceSettings;
  createdAt: string;
  updatedAt: string;
  slides: Slide[];
  messages: Message[];
  /** uploaded images / video clips */
  media: MediaAsset[];
}
