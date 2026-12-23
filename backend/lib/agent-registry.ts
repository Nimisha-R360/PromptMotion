/**
 * Every agent of the app, placed where the production architecture puts it (agent-service.png):
 *
 *   App (character page · video studio) → API (auth · moderation · quota) → jobs
 *     → SERVICES        character service: make_prompt → image → critic (portrait) → user picks → new version
 *                       video service:     director → shot writer → scene agents → critic (scene) → approve → export
 *     → SHARED SUBAGENTS image · video · animation · critic   (stateless, no project logic)
 *     → MODEL GATEWAY → Kie.ai · LLM
 *   MEMORY: run state · project memory · user memory · result cache · asset store
 *
 * Pure data, shared by the agents (routing, tracing), the admin API and the admin console (Agents tab).
 */

export const AGENT_IDS = [
  // API
  "moderator",
  // character service
  "character-designer",
  // video service
  "director",
  "planner",
  "narrator",
  "style-bible",
  "shot-writer",
  "continuity",
  "endplay",
  // AI video / pictures
  "improve",
  "film-director",
  // shared subagents
  "image",
  "video",
  "animation",
  "critic",
  // memory
  "memory",
] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/**
 * llm: writes text/JSON · vision: looks at pictures (Claude or ChatGPT only) · image / video: makes media (Kie.ai) ·
 * step: a pipeline stage with no model of its own.
 */
export type AgentKind = "llm" | "vision" | "image" | "video" | "step";

/** The architecture layer the agent lives in. */
export type AgentLayer = "api" | "service" | "subagent" | "memory";

/** The service an agent belongs to (service layer only): video = the slide studio · film = AI videos and pictures. */
export type AgentService = "character" | "video" | "film";

/**
 * What runs when the admin hasn't chosen a model for the agent:
 * selected: the agents' model (API keys tab) · aux: that provider's cheaper model · vision: the cheaper model of
 * Claude / ChatGPT · media: the project's (or the user's) pick, else the app default · none: no model.
 */
export type AgentDefault = "selected" | "aux" | "vision" | "media" | "none";

export interface AgentDef {
  id: AgentId;
  name: string;
  kind: AgentKind;
  layer: AgentLayer;
  service?: AgentService;
  /** one line: what it does */
  role: string;
  defaultModel: AgentDefault;
  /** the agents it hands its work to */
  next: AgentId[];
}

export const AGENTS: readonly AgentDef[] = [
  { id: "moderator", name: "Moderation", kind: "llm", layer: "api", role: "Checks every request, compiled prompt and final text before it is used (rules first, then the model).", defaultModel: "aux", next: [] },

  { id: "character-designer", name: "make_prompt", kind: "llm", layer: "service", service: "character", role: "Character service: writes the character's spec and prompt from a theme or the user's description.", defaultModel: "selected", next: ["image"] },

  { id: "director", name: "Director", kind: "llm", layer: "service", service: "video", role: "Video service: reads the chat and decides the next step (plan, design, generate, approve, export).", defaultModel: "selected", next: ["planner", "narrator", "shot-writer", "animation"] },
  { id: "planner", name: "Planner", kind: "llm", layer: "service", service: "video", role: "Video service (helps the director): turns the request into an outline of scenes.", defaultModel: "selected", next: ["animation"] },
  { id: "narrator", name: "Narrator", kind: "llm", layer: "service", service: "video", role: "Video service (helps the director): writes the voice-over line for each scene.", defaultModel: "selected", next: [] },
  { id: "style-bible", name: "Style bible", kind: "llm", layer: "service", service: "video", role: "Video service (helps the shot writer): the look every shot shares: palette, lighting, lens, grade.", defaultModel: "selected", next: ["shot-writer"] },
  { id: "shot-writer", name: "Shot writer", kind: "llm", layer: "service", service: "video", role: "Video service: a structured shot spec per scene; the compiler turns it into the media model's prompt. @character = pinned version.", defaultModel: "selected", next: ["image", "video"] },
  { id: "continuity", name: "Continuity", kind: "vision", layer: "service", service: "video", role: "Video service (helps the export): looks across all scenes for breaks in look and character (advisory).", defaultModel: "vision", next: ["endplay"] },
  { id: "endplay", name: "Export (endplay)", kind: "step", layer: "service", service: "video", role: "Video service: the final output: gate, assemble, continuity, safety, render, save.", defaultModel: "none", next: [] },

  { id: "improve", name: "Improve", kind: "llm", layer: "service", service: "film", role: "AI video: the prompt box's Improve button turns a short idea into a fuller brief (keeps the facts, uses the brand kit).", defaultModel: "selected", next: ["film-director"] },
  { id: "film-director", name: "Film director", kind: "llm", layer: "service", service: "film", role: "AI video and pictures: writes and changes the shot list (characters, places, shots, graphics, voice-over, end screen).", defaultModel: "selected", next: ["critic"] },

  { id: "image", name: "Image agent", kind: "image", layer: "subagent", role: "Shared subagent: prompt + refs → image (scenes and character takes).", defaultModel: "media", next: ["critic"] },
  { id: "video", name: "Video agent", kind: "video", layer: "subagent", role: "Shared subagent: prompt + refs → clip.", defaultModel: "media", next: ["critic"] },
  { id: "animation", name: "Animation agent", kind: "llm", layer: "subagent", role: "Shared subagent: scene → animated slide (layout, words, motion).", defaultModel: "selected", next: [] },
  { id: "critic", name: "Critic", kind: "vision", layer: "subagent", role: "Shared subagent: checks every take with a profile (portrait · scene): file, safety, no text, likeness. Also the AI video checker and continuity tool.", defaultModel: "vision", next: [] },

  { id: "memory", name: "Memory agent", kind: "llm", layer: "memory", role: "Extracts and summarizes what to remember: project memory and long-term user memory.", defaultModel: "aux", next: [] },
];

export const agentDef = (id: string): AgentDef | undefined => AGENTS.find((a) => a.id === id);
export const isAgentId = (id: string): id is AgentId => (AGENT_IDS as readonly string[]).includes(id);
