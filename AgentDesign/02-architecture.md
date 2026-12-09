# 02. System architecture

## Layers

```mermaid
flowchart TB
  subgraph Client["Client (React studio)"]
    Chat[Chat panel]
    Board[Storyboard / shot grid]
    TL[Scenebuilder timeline]
    Insp[Shot inspector]
    Lib[Asset + ingredient library]
    Comp[Component library panel]
  end

  subgraph API["API (Next.js route handlers)"]
    Auth[Auth + ownership check]
    RL[Rate limit + CSRF + input limits]
    Mod1[Input moderation]
    Routes[REST routes]
    SSE[Event stream /events]
  end

  subgraph Orchestration["Orchestration"]
    FA["Flow Agent (orchestrator)<br/>Strands agent + harness"]
    Guard[Policy guard<br/>tool gating · confirmations · approvals]
    Svc["Flow service<br/>(owns prompts, approvals, saving)"]
    Jobs[(Durable jobs + checkpoints)]
  end

  subgraph Workers["Shared stateless workers"]
    PE[Prompt Expander]
    PL[Planner / Storyboarder]
    SW[Shot Writer]
    ING[Ingredient worker]
    IMG[Image worker]
    VID[Video worker]
    MOT[Motion-graphics worker]
    AUD[Audio worker]
    CR[Critic]
    CON[Continuity]
    END[Endplay / renderer]
  end

  subgraph Gateway["Model gateway (the only place that calls a model)"]
    Moder[Prompt + media moderation]
    Quota[Quotas + spend caps]
    Cache[Result cache]
    Conc[Per-provider concurrency + backoff]
    Ledger[Usage ledger + trace]
  end

  subgraph Providers["Providers"]
    LLM["LLM: Claude (prod) · local (dev)"]
    VIS[Vision LLM]
    MEDIA["Media: Kie.ai → Veo 3.x, Kling, Nano Banana"]
    TTS[TTS / music]
  end

  subgraph Data["Data"]
    PG[(Postgres + pgvector)]
    OBJ[(Object storage: assets)]
    MEM[(Memory)]
    REG[(Component registry)]
  end

  Client --> API --> Orchestration
  FA <--> Guard
  FA --> Svc --> Jobs
  Svc --> Workers
  Workers --> Gateway --> Providers
  Svc --> Data
  Workers -.read.-> REG
  FA -.recall.-> MEM
  Jobs -- progress --> SSE --> Client
```

### Layer responsibilities

| Layer | Owns | Never does |
|---|---|---|
| Client | Display, user input, Approve / Spend buttons, playback | Calls a model, holds a key |
| API | Who the user is, whether they own the project, limits, input moderation, starting jobs | Business logic |
| Flow Agent | Understanding the message, choosing tools, writing the reply | Spends credits without a confirmed action, approves, writes the final model prompt |
| Policy guard | Which tools are offered at this stage, checks every call before it runs | Talks to the user |
| Flow service | The project's state: shots, takes, timeline, approvals, saving | Talks to a provider directly |
| Workers | One job each, typed in → typed out | Read or write project state |
| Gateway | Every model call, and the cross-cutting rules around it | Know about projects or UI |
| Data | Source of truth | — |

## Mapping to the existing code

| Design component | Existing module | Change |
|---|---|---|
| Flow Agent | `agents/director/` (Strands agent, harness, guard) | New tool set and stages; same harness pattern |
| Flow service | `agents/services/video/`, `agents/actions.ts`, `agents/film.ts` | Merge film + video into one shot-based service |
| Planner | `agents/film.ts` (film plan), `agents/designer/` (outline) | One planner that outputs a storyboard of scenes and shots |
| Shot Writer | `agents/services/video/shot-spec.ts` | Add `mode`, `frames`, `ingredients`, `camera`, `audio` |
| Compiler | `agents/services/compiler.ts` | Add frames / ingredients / extend templates per model family |
| Style bible | `agents/services/video/style-bible.ts` | Unchanged |
| Ingredient worker | `agents/services/character/`, `backend/lib/characters.ts`, `character-versions.ts` | Generalise characters to ingredients (character, object, place, style) |
| Image / Video workers | `agents/subagents/image`, `agents/subagents/video`, `shared/take.ts` | Add variations, frames, edit, extend, upscale |
| Motion-graphics worker | `agents/subagents/animation`, `agents/designer/`, `backend/runtime/registry.ts` | Overlay mode on top of a shot (see 06) |
| Critic | `agents/subagents/critic/` | Add profiles `extend`, `ingredient` |
| Continuity / Endplay | `agents/services/video/endplay.ts` | Timeline-based assembly, MP4 render (`backend/lib/mp4`) |
| Gateway | `agents/gateway/` | Add media moderation of outputs, per-user quotas, provider fallback |
| Jobs | `backend/lib/jobs.ts`, `agents/memory/run-state.ts`, `agents/cancel.ts` | Generic jobs (no project required), job tree, checkpoints |
| Memory | `agents/memory/` | Add user scope and visual-preference keys |
| Registry | `backend/lib/agent-registry.ts`, `agents/agent-models.ts` | Register the new agents for per-agent model choice |

## Path of one request

"Make a 20-second ad for our cold brew: a barista at dawn, then the can on the counter. Vertical."

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant API
  participant FA as Flow Agent
  participant G as Guard
  participant S as Flow service
  participant W as Workers
  participant GW as Gateway
  participant P as Providers

  U->>API: POST /agent {message}
  API->>API: auth, ownership, rate limit, input moderation
  API->>FA: turn(message, context)
  FA->>G: plan_storyboard(brief)
  G-->>FA: allowed (no cost)
  FA->>S: planStoryboard
  S->>W: Planner + Style bible + Ingredient extraction
  W->>GW: structured() calls
  GW->>P: LLM
  S-->>U: storyboard card: 3 shots, 2 ingredients, cost estimate (SSE)
  FA-->>U: "Here's the plan. Approve to make the ingredient pictures (≈ 8 credits)."
  U->>API: POST /storyboard/approve
  API->>S: job: ingredients → frames (stills)
  S->>W: Ingredient + Image workers (critic each take)
  W->>GW: gatewayGenerate (moderate, quota, cache)
  GW->>P: Nano Banana
  S-->>U: stills appear per shot (SSE progress)
  U->>API: approve shot 1 still, "Generate video" (x2 variations)
  API->>S: job: video takes
  S->>W: Video worker (frames mode) → Critic
  W->>GW: Veo 3.1
  S-->>U: 2 takes for shot 1
  U->>FA: "extend shot 1, she turns to the window"
  FA->>G: extend_shot(...)
  G-->>FA: needs confirm (cost)
  FA-->>U: confirm card (≈ 40 credits)
  U->>API: confirm → job → Video worker (last frame → frames mode)
  U->>FA: "add a title 'Wake up slow' and a lower third with the price"
  FA->>S: add_overlay (motion-graphics worker picks components)
  U->>API: export MP4 9:16
  API->>S: Endplay: gate → assemble → continuity → safety → render → save
  S-->>U: download link
```

## Stages (drive tool gating)

| Stage | Entered when | Tools offered (summary) |
|---|---|---|
| `empty` | New project | `plan_storyboard`, `generate_shot`, `generate_image`, `add_ingredient`, `answer_question` |
| `storyboard_review` | Storyboard proposed, not approved | `revise_storyboard`, `add_ingredient`, `ask_user` |
| `production` | Storyboard approved or first shot made | all generate / edit / extend / jump / overlay / timeline tools |
| `generating` | A job is running for the project | read-only tools, `cancel_job`, queue more (if allowed by limits) |
| `exporting` | Export job running | `cancel_job`, `answer_question` |

Flow lets users skip planning and generate straight away. So does this design: `empty` allows `generate_shot`
directly. The storyboard is optional.

## Deployment

| Process | Scales by | Notes |
|---|---|---|
| Web/API (Next.js) | Requests | Stateless; holds no job state in memory |
| Job workers | Queue depth | Claim jobs with `FOR UPDATE SKIP LOCKED`; heartbeat; one process type for generation, render and memory jobs |
| Render workers | Export queue | ffmpeg + headless browser for overlays; CPU heavy, kept separate |
| Postgres + pgvector | — | Source of truth, queue, memory |
| Object storage (S3-compatible) | — | Takes, frames, uploads, exports; signed URLs to the client |
| LLM / media providers | External | Reached only through the gateway |
