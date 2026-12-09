/**
 * Shots and takes (AgentDesign/05): shared by the API, the agents and the studio (types only, no server code).
 * A shot is one thing to generate; a take is one result. Takes are never overwritten: regenerating adds takes and the
 * user chooses one.
 */

export type ShotMediaKind = "image" | "video";
/** text → video / image · frames: video from a first (and optional last) frame · edit: change a given picture */
export type ShotMode = "text" | "frames" | "edit";
export type ShotQuality = "fast" | "quality";
export type ShotStatus = "draft" | "queued" | "generating" | "review" | "approved" | "failed";
export type ShotAspect = "16:9" | "9:16" | "1:1";

export interface ShotCamera {
  move: string;
  framing?: string;
  angle?: string;
  speed?: string;
}

/** The expanded spec (ShotSpec v2), as the inspector shows and edits it. */
export interface ShotSpecView {
  subject: string;
  action: string;
  setting: string;
  composition: string;
  camera: string;
  cameraSpec?: ShotCamera;
  lighting: string;
  mood: string;
  cast: string[];
  avoid: string[];
}

export interface Take {
  id: string;
  shotId: string;
  /** "asset:ID": served at /api/projects/:id/media/:ID */
  ref: string;
  url: string;
  mime: string | null;
  seed: number | null;
  provider: string | null;
  model: string | null;
  seconds: number | null;
  /** the compiled prompt it was made from */
  prompt: string | null;
  credits: number;
  /** true: the provider didn't report a price, this is the list price */
  creditsEstimated: boolean;
  critic: { profile: string; checks: string[]; safe: boolean } | null;
  createdAt: string;
}

export interface Shot {
  id: string;
  /** 1-based, in the project's shot list (how the chat refers to it: "shot 2") */
  number: number;
  kind: ShotMediaKind;
  mode: ShotMode;
  rawPrompt: string;
  exact: boolean;
  spec: ShotSpecView | null;
  specSource: "llm" | "rule" | "user" | null;
  compiledPrompt: string | null;
  firstFrame: string | null;
  lastFrame: string | null;
  seconds: number | null;
  aspect: ShotAspect;
  /** the model it uses (the project's model for its kind when not set on the shot) */
  model: string;
  modelIsDefault: boolean;
  quality: ShotQuality;
  status: ShotStatus;
  chosenTakeId: string | null;
  lastError: string | null;
  /** the generation job running for it, if any */
  jobId: string | null;
  takes: Take[];
  /** credits spent on its takes so far */
  spent: number;
  /** credits one more take would cost (null: no price known for the model) */
  estimatePerTake: number | null;
  createdAt: string;
}

export interface ShotCapabilities {
  frames: boolean;
  lastFrame: boolean;
  edit: boolean;
  qualityTier: boolean;
  seconds?: { min: number; max: number; only?: number[] };
}
