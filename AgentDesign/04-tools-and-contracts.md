# 04. Tools and contracts

## Orchestrator tool catalog

Every tool has a zod input schema (as the director's tools do today). **Cost** decides whether the guard asks for
confirmation: `free` runs at once, `paid` needs a confirm card unless the user asked for that exact action in this
message, `destructive` always confirms.

| Tool | Input (summary) | Cost | Stages | Ends turn |
|---|---|---|---|---|
| `plan_storyboard` | `brief`, `aspect?`, `seconds?`, `style?` | free (LLM) | empty, storyboard_review | yes |
| `revise_storyboard` | `feedback` | free | storyboard_review | yes |
| `add_ingredient` | `kind`, `name`, `description?`, `fromAsset?` | paid (pictures) | any but exporting | yes |
| `update_ingredient` | `ingredient`, `change` | paid | production | yes |
| `generate_image` | `prompt`, `variations 1–4`, `aspect?`, `ingredients?` | paid | empty, production | yes |
| `edit_image` | `asset`, `instruction`, `mask?` | paid | production | yes |
| `generate_shot` | `shot?`, `prompt?`, `mode`, `frames?`, `ingredients?`, `camera?`, `seconds?`, `audio?`, `variations 1–4`, `quality: fast\|quality` | paid | empty, production | yes |
| `regenerate_shot` | `shot`, `feedback` | paid | production | yes |
| `extend_shot` | `shot`, `take?`, `whatHappensNext`, `seconds?` | paid | production | yes |
| `jump_to` | `shot`, `where?`, `action` | paid | production | yes |
| `edit_shot` | `shot`, `op: insert\|remove`, `what` | paid | production | yes |
| `upscale_take` | `take`, `to: 1080p` | paid | production | yes |
| `choose_take` | `shot`, `take` | free | production | no |
| `add_to_timeline` | `take`, `at?` | free | production | no |
| `trim_item` | `item`, `inS`, `outS` | free | production | no |
| `move_item` | `item`, `to` | free | production | no |
| `remove_item` | `items[]` | destructive | production | yes |
| `set_transition` | `between`, `component` | free | production | no |
| `add_overlay` | `item`, `intent`, `text?`, `data?`, `component?` | free (LLM) | production | yes |
| `edit_overlay` | `overlay`, `change` | free | production | no |
| `remove_overlay` | `overlay` | free | production | no |
| `add_motion_scene` | `brief`, `at?` | free (LLM) | any | yes |
| `set_audio` | `kind: voiceover\|music\|sfx`, `item?`, `text?`, `mood?` | paid | production | yes |
| `set_camera` | `shot`, `camera` | free (spec only) | production | no |
| `set_style` | `change` | free (rewrites bible) | any | yes |
| `check_continuity` | — | paid (vision) | production | yes |
| `export` | `format: mp4\|gif\|html`, `resolution?` | free / paid upscale | production | yes |
| `cancel_job` | `job?` | free | generating, exporting | yes |
| `answer_question` | `answer` | free | any | yes |
| `ask_user` | `question`, `options?` | free | any | yes |

Approving a storyboard, a shot, a take or a spend is **never** a tool. Those are buttons with their own routes.

### Tool gating

The guard offers only the tools that fit the stage and the project (e.g. `extend_shot` only when a shot has a take,
`edit_shot` only if the chosen model supports edits). Fewer choices mean better routing on any model and much better
on the local dev model.

### Guard checks (before every call)

1. Tool allowed in this stage.
2. References exist and belong to the project (shot numbers, takes, ingredients, assets).
3. Not a repeat of a call already run this turn.
4. Feedback and prompts grounded in what the user actually wrote (existing `grounding.ts`).
5. Paid: estimate cost → check user quota and project budget → confirm card unless explicitly requested.
6. Destructive: always confirm.
7. Model capability: mode, aspect, duration, audio supported by the chosen model.

A denial goes back to the model as a short reason so it can choose again within the turn limit.

## Typed contracts

Shapes shared between service, workers and gateway. Written in TypeScript; versioned with a `v` field so stored
records can be migrated.

```ts
// ---------- shared ----------
type Aspect = "16:9" | "9:16" | "1:1" | "4:5";
type MediaKind = "image" | "video" | "audio";
type ShotMode = "text" | "frames" | "ingredients" | "extend" | "jump";
type Quality = "fast" | "quality";

interface AssetRef { assetId: string; kind: MediaKind; mime: string; width?: number; height?: number; durationS?: number }
interface IngredientRef { ingredientId: string; version: number; handle: string } // "@Maya"

interface Camera {
  move: "static" | "dolly-in" | "dolly-out" | "pan-left" | "pan-right" | "tilt-up" | "tilt-down"
      | "orbit" | "crane-up" | "crane-down" | "zoom-in" | "zoom-out" | "handheld" | "tracking";
  framing?: "extreme-wide" | "wide" | "medium" | "close-up" | "extreme-close-up" | "over-shoulder" | "pov";
  angle?: "eye-level" | "low" | "high" | "top-down" | "dutch";
  speed?: "slow" | "normal" | "fast";
}

// ---------- planner ----------
interface Storyboard {
  v: 1;
  title: string;
  aspect: Aspect;
  seconds: number;
  styleId: string;
  ingredients: { handle: string; kind: "character" | "object" | "place" | "style"; look: string; voice?: string }[];
  scenes: {
    title: string;
    shots: {
      intent: string;
      action: string;          // present tense, step by step
      place: string;           // ingredient handle of kind place
      cast: string[];          // handles
      camera: Camera;
      seconds: 4 | 6 | 8;
      continuity: string;      // "" for the first shot
      dialogue: { speaker: string; line: string }[];
      narration: string;
      overlays: { intent: "title" | "caption" | "lower-third" | "stat" | "chart" | "logo" | "callout"; text?: string }[];
    }[];
  }[];
}

// ---------- shot spec (LLM output, input to the compiler) ----------
interface ShotSpec {
  v: 2;
  subject: string; action: string; setting: string;
  composition: string; camera: Camera; lighting: string; mood: string;
  cast: string[];            // handles
  avoid: string[];
  audio?: { dialogue?: { speaker: string; line: string }[]; ambience?: string; sfx?: string[] };
}

// ---------- compiler output = worker input ----------
interface MediaRequest {
  kind: MediaKind;
  mode: ShotMode | "generate" | "edit" | "compose" | "upscale";
  model: string;
  prompt: string;
  negativePrompt?: string;
  references?: AssetRef[];   // ingredient pictures
  firstFrame?: AssetRef;
  lastFrame?: AssetRef;
  source?: AssetRef;         // edit / extend / upscale
  mask?: AssetRef;
  aspect: Aspect;
  durationS?: number;
  audio?: boolean;
  seed?: number;
  variations: 1 | 2 | 3 | 4;
  quality: Quality;
  meta: { compilerVersion: string; promptVersions: Record<string, string>; idempotencyKey: string };
}

// ---------- worker result ----------
interface Take {
  takeId: string;
  asset: AssetRef;
  thumbnail: AssetRef;
  seed: number;
  model: string;
  request: MediaRequest;     // exactly what was sent
  critic: { profile: string; passed: boolean; checks: Record<string, "ok" | string>; attempts: number };
  cost: { credits: number; usd: number };
  createdAt: string;
}

// ---------- motion graphics ----------
interface OverlaySpec {
  v: 1;
  overlayId: string;
  component: string;          // registry id, e.g. "gsap.text.split-reveal"
  slot: "title" | "body" | "items" | "number" | "chart" | "decor" | "transition";
  text?: string;
  items?: string[];
  data?: { label: string; value: number }[];
  placement: "top" | "center" | "bottom" | "lower-third" | "full";
  startS: number; endS: number;  // relative to the timeline item
  theme: string;                  // colours and fonts from the project theme
}

// ---------- job events (streamed to the client) ----------
type JobEvent =
  | { type: "job.queued"; jobId: string; position: number }
  | { type: "job.started"; jobId: string }
  | { type: "step.progress"; jobId: string; step: string; label: string; percent?: number; attempt?: number }
  | { type: "take.ready"; jobId: string; shotId: string; take: Take }
  | { type: "take.rejected"; jobId: string; shotId: string; reason: string; attempt: number }
  | { type: "job.done"; jobId: string; spent: { credits: number } }
  | { type: "job.failed"; jobId: string; error: string; retryable: boolean; keptResults: string[] }
  | { type: "job.cancelled"; jobId: string; keptResults: string[] };
```

## Worker interface

Every worker exports the same shape, so the service can call, trace, cancel and test them alike:

```ts
interface Worker<In, Out> {
  id: AgentId;                          // registered in backend/lib/agent-registry.ts
  version: string;                      // bumped when behaviour changes
  run(input: In, ctx: WorkerContext): Promise<Out>;
}

interface WorkerContext {
  signal: AbortSignal;                  // Stop reaches every call (agents/cancel.ts)
  usage: { userId: string; projectId?: string; service: string; jobId: string }; // agents/usage.ts withUsage
  trace: { traceId: string; spanId: string };
  progress(label: string, percent?: number): void;
  checkpoint<T>(step: string, fn: () => Promise<T>): Promise<T>; // run-state: resume instead of redo
}
```

Rules: workers never read or write project tables, never call a provider except through the gateway, and must be
idempotent for the same `idempotencyKey`.
