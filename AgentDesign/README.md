# AgentDesign: a Flow-style creative agent for Prompt Motion

This folder is the **architecture design** for a production agent that works like Google Flow: you describe an idea, the
agent plans it, writes the shot prompts, makes images and video clips with consistent characters ("ingredients"), and
helps you build a film on a timeline with Extend, Jump to, camera controls and variations. On top of what Flow does, it
also adds **motion graphics from the reusable animation library** (titles, captions, charts, lower thirds, transitions,
Lottie, Remotion, GSAP, anime.js, Motion, remocn, Onda and Magic UI components) over the generated footage.

It is a design only. Nothing in `agents/`, `backend/` or `client/` was changed to write it. Each document says which
existing module a part reuses, and which parts are new.

> Google has not published how Flow works inside. "Like Flow" here means the same **user-facing behaviour and
> features** (as publicly documented through late 2026). The internals below are our own design, built on what Prompt
> Motion already has.

## Architecture diagram

![Flow-style agent architecture](agent-architecture.png)

The whole agent on one page: client → API → orchestration (Flow Agent, guard, confirmations, jobs) → workers (plan,
write + compile, make takes with the critic, motion graphics + sound) → Scenebuilder + export → model gateway →
providers and data. `agent-architecture.svg` is the same picture as a vector file.

## Documents

| # | Document | What it answers |
|---|---|---|
| 01 | [Flow feature parity](01-flow-feature-parity.md) | Which Flow features we match, how, and what we add |
| 02 | [System architecture](02-architecture.md) | Layers, components, and the path of one request |
| 03 | [Agents](03-agents.md) | Each agent: job, inputs, outputs, tools, model, limits |
| 04 | [Tools and contracts](04-tools-and-contracts.md) | The orchestrator's tool catalog and typed contracts between layers |
| 05 | [Data model](05-data-model.md) | Projects, scenes, shots, takes, ingredients, assets, timeline, jobs |
| 06 | [Animation library](06-animation-library.md) | Reusable motion components: manifest, selection, overlays, rendering |
| 07 | [Runtime: jobs, state and streaming](07-runtime-jobs-and-state.md) | Shot state machine, durable jobs, checkpoints, cancel, live events |
| 08 | [Memory and context](08-memory-and-context.md) | What the agent remembers and how context is built per turn |
| 09 | [Safety and governance](09-safety-and-governance.md) | Moderation, likeness, injection, approvals, provenance |
| 10 | [Reliability, cost and observability](10-reliability-cost-observability.md) | Gateway, quotas, retries, caching, tracing, SLOs |
| 11 | [API and events](11-api-and-events.md) | REST routes and the server-sent event stream |
| 12 | [Evaluation](12-evaluation.md) | Offline evals, online metrics, release gates |
| 13 | [Rollout plan](13-rollout-plan.md) | Build order, what is reused, what is new, done criteria |

## Design principles

1. **Plan, then compile, then generate.** The LLM writes structured specs. A deterministic compiler builds the final
   model prompt (existing `agents/services/compiler.ts`). Expensive generation runs only on a compiled, moderated prompt.
2. **The user spends, the agent proposes.** Anything that costs credits or deletes work shows its cost and waits for a
   click, unless the user asked for that exact action in this turn. The agent never approves on its own.
3. **One orchestrator, small stateless workers.** One conversational agent (the Flow Agent) decides. Workers (image,
   video, motion, audio, critic) do one job behind a typed contract and know nothing about the workflow.
4. **Every model call goes through the gateway.** Moderation, quotas, cache, concurrency, retries, usage ledger and
   tracing live in one place (`agents/gateway`).
5. **Durable and resumable.** Every long action is a job with checkpoints. A crash, Stop or reload never loses paid work.
6. **Consistency is data, not prompting luck.** Style bible, ingredients (frozen identity text + reference images) and
   continuity notes are stored and inserted verbatim into every shot.
7. **Fail closed on safety, fail open on memory.** A safety check that cannot run blocks generation. A memory step that
   fails never blocks a turn.
8. **Config, not code.** Models, prompts (versioned), components, limits and feature flags change from the admin
   console without a deploy.

## Glossary

| Term | Meaning |
|---|---|
| Project | One film. Has a style bible, ingredients, scenes and a timeline |
| Scene | A section of the film on the timeline (Flow's "scene" in Scenebuilder) |
| Shot | One continuous camera take: a spec, a source mode and one or more takes |
| Take | One generated result for a shot (image or clip), with seed, model, prompt version and cost |
| Ingredient | A reusable reference: character, object, place or style, with identity text and reference images |
| Frames | First frame and optional last frame used to drive image→video |
| Extend | A new shot continuing from the last frame of a take |
| Jump to | A new shot that keeps the same ingredients and look in a new place or action |
| Overlay | Motion-graphics layer from the animation library on top of a shot |
| Style bible | The one visual style every shot shares (look, palette, light, lens, grade, era) |
