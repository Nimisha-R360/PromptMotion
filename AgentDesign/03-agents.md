# 03. Agents

One orchestrator talks to the user. Everything else is a worker: stateless, one job, typed input and output, no
project logic. Workers can be reused by other services (character page, image studio, future agents).

```mermaid
flowchart LR
  FA[Flow Agent] --> PL[Planner]
  FA --> PE[Prompt Expander]
  FA --> SW[Shot Writer]
  PL --> SB[Style bible]
  PL --> ING[Ingredient worker]
  SW --> CMP[Compiler<br/>deterministic]
  CMP --> IMG[Image worker]
  CMP --> VID[Video worker]
  FA --> MOT[Motion-graphics worker]
  FA --> AUD[Audio worker]
  IMG --> CR[Critic]
  VID --> CR
  ING --> IMG
  FA --> END[Endplay]
  END --> CON[Continuity]
```

## Summary

| Agent | Kind | Model (default) | Reuses |
|---|---|---|---|
| Flow Agent | Orchestrator (LLM + tools) | Claude Sonnet (prod), local 3B (dev) | `agents/director` |
| Planner / Storyboarder | LLM → JSON | Claude Sonnet | `agents/film.ts`, `agents/designer` |
| Style bible | LLM → JSON | Claude Haiku (aux) | `services/video/style-bible.ts` |
| Prompt Expander | LLM → JSON | Claude Haiku (aux) | new |
| Shot Writer | LLM → JSON | Claude Sonnet | `services/video/shot-spec.ts` |
| Compiler | Deterministic | none | `services/compiler.ts` |
| Ingredient worker | Pipeline | LLM + image model | `services/character` |
| Image worker | Media | Nano Banana 2.x | `subagents/image` |
| Video worker | Media | Veo 3.1 (quality), Veo 3 / Kling Flash (fast) | `subagents/video` |
| Motion-graphics worker | LLM → spec | Claude Sonnet | `subagents/animation`, `designer` |
| Audio worker | Media | TTS / music model | `backend/lib/voice` |
| Critic | Rules + vision | Vision model (aux) | `subagents/critic` |
| Continuity | Vision | Vision model | `endplay.ts` |
| Endplay | Pipeline | none (render) | `endplay.ts`, `backend/lib/mp4` |
| Moderator | Rules + classifier | Claude Haiku | `agents/moderation.ts` |
| Memory worker | Background LLM | Claude Haiku | `agents/memory` |

All model choices are per agent in the admin console (`agents/agent-models.ts`). Names above are defaults.

---

## Flow Agent (orchestrator)

**Job:** read the user's message, decide which tools to call, and write a short reply with next-step suggestions.

- Built on the existing Strands agent + harness (`agents/director`): stage-based tool gating, an intervention that
  checks every call (`Guard`), a plugin for status and trace, and a turn limit (`MAX_MODEL_CALLS = 3`).
- Input per turn: system prompt (static, cached) + dynamic block (project state, memory, stage) + window of recent
  messages.
- **Project state block** (compact, always fresh): style bible summary, ingredients (`@handle: one line`), scenes and
  shots with status and chosen take, timeline length, running jobs, spend so far and remaining budget.
- **Direct commands without a model** (existing `directTurn` pattern): "delete shot 3", "move shot 2 after 4",
  "make 2 more of this", "stop". Fast, cheap, deterministic.
- **Mentions:** `@Maya`, `@can`, `@kitchen` resolve to ingredients (existing `mentions.ts`). `#3` refers to shot 3.
- **Confirmations:** a paid tool returns a confirm card with a cost estimate unless the user explicitly asked for that
  exact paid action in this message (see [09](09-safety-and-governance.md)). Approval is only through buttons.
- **Reply rules:** at most 3 sentences, no internal ids, say what was done and what to do next, at most one question.
- **Fallback:** when the LLM is down (not on 429), the agent only runs direct commands and otherwise asks the user to
  try again. It never starts a paid job on a fallback.

## Planner / Storyboarder

**Job:** brief → storyboard. Optional; the user may start at a single shot.

- Output (`Storyboard`): title, aspect, total seconds, style id, scenes → shots (each with intent, action, camera,
  duration 4/6/8 s, place, cast, dialogue or narration, overlay intents), ingredients to create.
- Rules (from the existing film prompt): one continuous take per shot, physically possible actions written step by
  step, few places, continuity notes from shot 2 on, short dialogue lines.
- Redo list: when a change touches something already made, list what must be made again (look, frame, clip). The
  service turns it into a confirm card with the cost.

## Style bible

Unchanged from `services/video/style-bible.ts`: one look per project (look, palette, lighting, lens, grade, era,
avoid), written once, stored as project data, inserted verbatim into every compiled prompt. Rule-based fallback by mood.

## Prompt Expander

**Job:** what Flow does with Gemini — turn "a coffee shop at dawn" into a detailed prompt, but as a **structured spec**,
not free text.

- Input: user's raw prompt, mode, style bible, mentioned ingredients, model family.
- Output: a `ShotSpec` (subject, action, setting, composition, camera, lighting, mood, cast, avoid, audio cues).
- The UI shows the raw prompt and the expanded spec side by side; the user can edit either. "Use my prompt exactly" is
  a per-shot switch that skips expansion (the compiler still adds the style bible and identity blocks unless also
  turned off).

## Shot Writer

**Job:** storyboard shots → one `ShotSpec` each, with continuity. Cloud models write all missing specs in one call;
a changed scene rewrites only that spec. Rule-based fallback from the scene words. (Existing module, extended with
`mode`, `frames`, `ingredients`, `camera`, `audio`.)

## Compiler (deterministic)

**Job:** `ShotSpec` + style bible + ingredients + mode + model → the final provider request.

- Per model family templates (`gemini-image`, `veo`, `kling`, `generic`), so switching models changes a template, not
  the prompts.
- Inserts identity and style text verbatim. Adds "no on-screen text" (overlays carry text).
- Writes camera wording in each model's preferred vocabulary.
- Returns `{ prompt, negativePrompt?, references[], firstFrame?, lastFrame?, durationS, aspect, audio, seed }`.
- Pure and unit-tested. Its version is stored on every take.

## Ingredient worker

**Job:** create or update a reusable reference: `character`, `object`, `place`, `style`.

- From text: LLM writes identity text (fixed words reused in every prompt) → image worker makes 2–4 reference pictures
  (critic profile `portrait` for characters, `ingredient` for objects and places) → user picks → new version.
- From upload: the user's image becomes the reference; identity text is written from it with the vision model.
  Real-person likeness rules apply ([09](09-safety-and-governance.md)).
- Versioned: shots pin `@Maya v3`, so old shots stay reproducible.

## Image worker

**Job:** finished prompt → still image that passed the critic.

- Modes: `generate`, `edit` (instruction + source image + optional mask), `compose` (ingredients → first frame).
- Variations: N takes with different seeds in parallel (bounded by gateway concurrency).
- Uses the shared take loop: preflight → gateway → critic → retry with a new seed (max 3).

## Video worker

**Job:** finished request → clip that passed the critic.

- Modes: `text`, `frames` (first, optional last), `ingredients` (reference images, if the model supports them),
  `extend` (last frame of a take + continuation), `edit` (insert / remove object where supported), `upscale`.
- Capability table per model (aspects, durations, audio, references, last frame, edit) decides what is offered.
  The guard hides a mode the chosen model can't do and suggests a model that can.
- Progress events: queued → submitted → rendering (percent if the provider gives it) → downloading → checking.
- Files are downloaded and stored immediately (provider URLs expire).

## Motion-graphics worker

**Job:** overlay intent + shot context → an overlay spec built from the animation library (see [06](06-animation-library.md)).

- Two outputs: a **full scene** (today's slide: layout + text + components) or an **overlay track** on a shot
  (title, caption, lower third, stat, chart, logo, callout, transition).
- Chooses only from registry ids (enum in the JSON schema), filtered by slot, mood, aspect and the user's
  rejection signals.
- Never generates code. Text is plain strings rendered by trusted components.

## Audio worker

**Job:** voiceover, music bed and sound effects when the video model doesn't make them, or the user wants to replace
them.

- Voiceover from narration lines (existing TTS), timed to shots. Music and SFX from a model or a licensed library.
- Mixing rules in Endplay: duck music under voice, fades at cuts, per-item volume.

## Critic

Existing pluggable critic with profiles. New profiles:

| Profile | Checks |
|---|---|
| `scene` | file, safe, no-text |
| `portrait` | file, safe, no-text, single-subject |
| `ingredient` | file, safe, no-text, single-subject (object/place: clear, centred, full view) |
| `extend` | file, safe, no-text, starts-like (first frame matches the source frame) |
| `likeness` add-on | likeness to the ingredient reference |

A failed check retries with a new seed and the reason added to the prompt (max 3 attempts). The user sees why.

## Continuity

One vision call over a frame per shot, in timeline order, with the style bible and ingredient identities. Flags style
drift, a changed character, abrupt jumps. Suggests fixes; never edits. Runs before export and on demand.

## Endplay (export)

Existing pipeline, timeline-based: **gate** (all items stored, safety-checked) → **assemble** (timeline: items, trims,
transitions, overlays, audio) → **continuity** (optional) → **safety** (all on-screen words + scripts) → **render**
(MP4 / GIF / HTML) → **save** (manifest: takes, pinned ingredient versions, models, prompt versions, cost).
Checkpointed by a content hash: an unchanged project returns its existing output.

## Moderator

Rules + classifier on user text, expanded and compiled prompts, overlay text and scripts (existing
`agents/moderation.ts`), plus image/frame moderation of outputs through the critic's `safe` check. Fixed refusals.

## Memory worker

Existing background worker: rolling summary, extraction of preferences (style, rejected looks, brand rules), embeddings.
New keys: `visual.style`, `visual.avoid`, `camera.preference`, `brand.colours`, `brand.logo`.
