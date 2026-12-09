# 13. Rollout plan

Build order. Each phase ships something usable and leaves the app working. Items already done in the codebase are
reused, not rebuilt.

## Phase 0: foundations (must come first)

| Item | Reuses | New |
|---|---|---|
| Server-side auth + ownership on every project route | `backend/lib/access.ts`, `users.ts` | checks on all `[id]` routes, `projects.user_id NOT NULL` |
| CSRF, CSP, nosniff, upload sanitising, rate limits | — | middleware |
| Generic jobs (no project required), job tree, checkpoints, idempotency, spend caps | `backend/lib/jobs.ts`, `run-state.ts`, `cancel.ts` | `jobs`, `job_steps` tables |
| Fix HITL bypass, approval regex, memory poisoning, fallback on 429 | `director/harness.ts`, `memory/explicit.ts`, `llm-providers.ts` | button-only approvals, confirm tokens |
| SSE event stream with replay | job status labels | `/events` route |

**Done when:** security suite and HITL suite pass; a killed worker resumes a job without paying twice.

## Phase 1: shots and takes (Text / Frames to Video, images)

- Data model: scenes, shots, takes, timeline items; backfill from slides and films.
- Prompt Expander; Shot Writer v2; compiler templates for frames mode.
- Image and Video workers: variations, frames, critic profiles.
- Tools: `generate_shot`, `regenerate_shot`, `generate_image`, `edit_image`, `choose_take`.
- UI: shot grid, shot inspector (raw / expanded / compiled prompt, takes), confirm cards with cost.

**Done when:** a user can make 4 variations of a text→video and a frames→video shot from chat or buttons, choose one,
and see cost before and after.

## Phase 2: ingredients and storyboard

- Ingredients (generalise characters), versions, `@mentions`, user library.
- Planner / Storyboarder with redo list; Ingredients to Video (references or composed first frame).
- Tools: `plan_storyboard`, `revise_storyboard`, `add_ingredient`, `update_ingredient`.

**Done when:** consistency eval passes; a 3-shot ad with 2 ingredients goes from brief to approved shots.

## Phase 3: Scenebuilder

- Timeline: add, trim, reorder, remove; Extend and Jump to; transitions from the library.
- Tools: `extend_shot`, `jump_to`, `add_to_timeline`, `trim_item`, `move_item`, `remove_item`, `set_transition`.
- Player with one clock for clips and overlays.

**Done when:** extend-continuity eval passes; timeline edits are instant and undoable.

## Phase 4: motion graphics on video

- Component manifest v2, overlay surface, safe areas, auto scrim, Selector.
- Fix the 2 injection-unsafe text components; component CI suite.
- Tools: `add_overlay`, `edit_overlay`, `remove_overlay`, `add_motion_scene`.
- Brand kit (user memory) and presets.

**Done when:** overlay and component-library suites pass at 100%.

## Phase 5: audio and export

- Audio worker (voiceover, music, SFX), mixing; model-generated audio kept when present.
- Endplay on the timeline: MP4 (frame-exact overlays), GIF, HTML; 720p / 1080p; upscale; provenance.
- Continuity pass on demand and before export.

**Done when:** a 30 s 9:16 ad exports to MP4 with overlays and voiceover, matching the studio preview frame for frame.

## Phase 6: production hardening

- Gateway: per-user quotas, circuit breakers, backup models, pinned versions, output moderation on all media.
- Tracing end to end, dashboards, alerts, replay.
- Feature flags + staged rollout; evaluation suites in CI.
- Object storage, retention jobs, user data deletion.

**Done when:** SLOs in [10](10-reliability-cost-observability.md) hold for 2 weeks at target load; all gates in
[12](12-evaluation.md) pass.

## Risks

| Risk | Mitigation |
|---|---|
| Video model cost per approved shot too high | Stills first, frames→video from approved stills, fast drafts, critic before showing |
| Provider outage or price change | Backup models, pinned ids, capability table drives the UI |
| Character drift across shots | Verbatim identity text, references, likeness critic, continuity pass |
| Text garbled in generated video | "No text" in every compiled prompt + `no-text` critic + overlays for all text |
| Local dev model too weak for routing | Tool gating, direct commands; production runs on Claude |
| Storage growth | Retention of unchosen takes, dedupe by sha256 |
