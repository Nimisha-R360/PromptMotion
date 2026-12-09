# 05. Data model

Postgres stays the source of truth. Binary files go to object storage (S3-compatible; local `DATA_DIR` in dev).
The tables below are a design sketch for a future migration (e.g. `016_flow.sql`); no migration was added.

```mermaid
erDiagram
  users ||--o{ projects : owns
  users ||--o{ ingredients : "owns (user library)"
  projects ||--|| style_bibles : has
  projects ||--o{ ingredients : has
  ingredients ||--o{ ingredient_versions : versions
  projects ||--o{ scenes : has
  scenes ||--o{ shots : has
  shots ||--o{ takes : has
  shots }o--o{ ingredient_versions : pins
  takes }o--|| assets : file
  projects ||--o{ timeline_items : has
  timeline_items }o--|| takes : plays
  timeline_items ||--o{ overlays : has
  projects ||--o{ assets : has
  projects ||--o{ jobs : runs
  jobs ||--o{ job_steps : checkpoints
  projects ||--o{ exports : produces
```

## Tables

### `projects` (existing, extended)
`id, user_id NOT NULL, title, aspect, style_id, media_model_image, media_model_video, quality_default, budget_credits,
spent_credits, stage, created_at, updated_at, deleted_at`

`user_id` becomes NOT NULL; every project route checks ownership.

### `style_bibles`
`project_id PK, look, palette text[], lighting, lens, grade, era, avoid text[], source ('llm'|'rule'), prompt_version,
request_hash, updated_at`

### `ingredients` and `ingredient_versions`
Generalises today's characters.

| Column | Notes |
|---|---|
| `ingredients.id, owner_user_id, project_id NULL, kind ('character'\|'object'\|'place'\|'style'), handle, name, current_version, deleted_at` | `project_id NULL` = user library |
| `ingredient_versions.ingredient_id, version, identity_text, voice, reference_asset_ids text[], source ('text'\|'upload'), likeness_consent bool, created_at` | Immutable rows |

Unique `(owner_user_id, project_id, handle)`.

### `scenes`
`id, project_id, position, title, kind ('shots'|'motion'), motion_spec jsonb NULL`

`kind = 'motion'` is today's slide (layout + text + components) and keeps all existing slide features.

### `shots`
| Column | Notes |
|---|---|
| `id, scene_id, position` | |
| `mode ('text'\|'frames'\|'ingredients'\|'extend'\|'jump')` | |
| `raw_prompt` | What the user typed |
| `spec jsonb` | `ShotSpec` v2 |
| `spec_source ('llm'\|'rule'\|'user')`, `spec_prompt_version` | |
| `parent_shot_id NULL`, `parent_take_id NULL` | Extend / jump lineage |
| `first_frame_asset_id NULL`, `last_frame_asset_id NULL` | |
| `ingredient_pins jsonb` | `[{ingredientId, version}]` |
| `seconds, audio bool, model NULL, quality` | `model NULL` = project default |
| `status ('draft'\|'queued'\|'generating'\|'review'\|'approved'\|'failed')` | See [07](07-runtime-jobs-and-state.md) |
| `chosen_take_id NULL` | |

### `takes`
`id, shot_id, asset_id, thumbnail_asset_id, seed, model, request jsonb, compiler_version, prompt_versions jsonb,
critic jsonb, attempts, credits, usd, idempotency_key UNIQUE, created_at, deleted_at`

Takes are never overwritten. Regenerate adds takes; the user chooses one.

### `assets` (existing, extended)
`id, project_id NULL, user_id, kind, mime, storage_key, bytes, width, height, duration_s, sha256, source
('upload'|'generated'|'frame'|'export'|'stock'), moderation ('pending'|'ok'|'blocked'), provenance jsonb (C2PA /
watermark info), created_at, deleted_at`

`sha256` deduplicates uploads and frames.

### `timeline_items`
`id, project_id, position, kind ('take'|'motion_scene'|'gap'), take_id NULL, scene_id NULL, in_s, out_s,
transition_in (registry id) NULL, volume, muted`

### `overlays`
`id, timeline_item_id, spec jsonb (OverlaySpec), position`

### `audio_tracks`
`id, project_id, kind ('voiceover'|'music'|'sfx'), asset_id, start_s, end_s, volume, duck bool, source_text NULL`

### `jobs` and `job_steps` (generalises `project_jobs`)
| Table | Columns |
|---|---|
| `jobs` | `id, user_id, project_id NULL, parent_job_id NULL, kind, status ('queued'\|'running'\|'done'\|'failed'\|'cancelled'), input jsonb, estimate_credits, spent_credits, max_credits, deadline_at, attempt, heartbeat_at, cancel_requested, trace_id, created_at, finished_at` |
| `job_steps` | `job_id, step, status, output jsonb, idempotency_key UNIQUE, started_at, finished_at` |

`project_id` is optional so character / ingredient generation can be a job too (gap noted in
`production-ready-agent.md`).

### `exports`
`id, project_id, content_hash, format, resolution, asset_id, manifest jsonb, created_at`

Manifest: timeline, take ids, ingredient versions, models, compiler and prompt versions, cost.

### Existing tables reused as they are
`llm_usage`, `media_usage` (ledger), `memories`, `memory_signals`, `memory_events`, `memory_jobs`, `agent_memory`,
`app_settings`, `ai_models`, admin tables.

## Migration from today's model

| Today | Becomes |
|---|---|
| `slides` | `scenes` with `kind = 'motion'` and one timeline item each |
| slide backdrop clip / generated clip | a shot with one take, on a timeline item, with the slide as an overlay |
| `scene_shots` specs | `shots.spec` |
| characters + versions | ingredients (`kind = 'character'`) + versions |
| films (film plan, items) | scenes + shots + takes; film chat stays the project chat |
| `project_jobs` | `jobs` (+ `job_steps` from `run-state`) |

A backfill script maps rows one-to-one; old routes read through a compatibility view until the client moves over.

## Retention

- Unchosen takes: kept 30 days after the project's last edit, then files deleted (rows kept for the ledger).
- Deleted projects: soft-deleted to the bin (existing), purged after 30 days with their files.
- Run state and job step outputs: 14 days after the job ends.
- User deletion request: projects, assets, ingredients, memories and traces removed; ledger rows anonymised.
