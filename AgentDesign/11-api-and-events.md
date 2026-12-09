# 11. API and events

All routes are Next.js route handlers under `backend/app/api/`. All require a session and check ownership. Mutating
routes accept JSON only, check the `Origin` header, and take an optional `Idempotency-Key` header.

## Chat

| Method | Route | Body → Response |
|---|---|---|
| POST | `/api/projects/:id/agent` | `{message, clientTurnId, attachments?}` → `{reply, suggestions[], cards[], jobs[]}` |
| GET | `/api/projects/:id/agent/history` | → messages with cards |

`cards`: `storyboard`, `confirm_spend {estimate, action, expiresAt, token}`, `confirm_delete`, `takes`, `question`.

## Approvals and confirmations (buttons only)

| Method | Route | Notes |
|---|---|---|
| POST | `/api/projects/:id/storyboard/approve` | starts ingredient + frame jobs per the user's choice |
| POST | `/api/projects/:id/confirm/:token` | runs the confirmed paid / destructive action; token single-use, 10 min |
| POST | `/api/projects/:id/shots/:shotId/approve` | `{takeId}` |
| POST | `/api/projects/:id/export/approve` | final gate before render if the project has warnings |

## Generation (UI path, same service functions as the agent's tools)

| Method | Route | Body |
|---|---|---|
| POST | `/api/projects/:id/shots` | create shot: `{sceneId?, prompt, mode, frames?, ingredients?, camera?, seconds?, audio?}` |
| PATCH | `/api/projects/:id/shots/:shotId` | edit spec / prompt / camera / model |
| POST | `/api/projects/:id/shots/:shotId/generate` | `{variations, quality}` → `{jobId, estimate}` |
| POST | `/api/projects/:id/shots/:shotId/extend` | `{takeId, whatHappensNext, seconds?}` |
| POST | `/api/projects/:id/shots/:shotId/jump` | `{where?, action}` |
| POST | `/api/projects/:id/shots/:shotId/edit` | `{op, what}` |
| POST | `/api/projects/:id/takes/:takeId/upscale` | `{to}` |
| POST | `/api/projects/:id/images` | `{prompt, variations, aspect, ingredients?}` |
| POST | `/api/projects/:id/images/:assetId/edit` | `{instruction, mask?}` |
| POST | `/api/projects/:id/prompt/expand` | `{prompt, mode}` → `ShotSpec` (free preview, no generation) |
| GET | `/api/estimate` | `?model&mode&seconds&variations` → credits |

## Ingredients

| Method | Route |
|---|---|
| GET / POST | `/api/ingredients` (user library) and `/api/projects/:id/ingredients` |
| GET / PATCH / DELETE | `/api/ingredients/:id` |
| POST | `/api/ingredients/:id/versions` (new look → job) |

## Timeline and overlays

| Method | Route |
|---|---|
| GET | `/api/projects/:id/timeline` |
| POST | `/api/projects/:id/timeline/items` `{takeId \| sceneId, at}` |
| PATCH | `/api/projects/:id/timeline/items/:itemId` `{inS, outS, position, transitionIn, volume}` |
| DELETE | `/api/projects/:id/timeline/items/:itemId` (confirm token required) |
| POST / PATCH / DELETE | `/api/projects/:id/timeline/items/:itemId/overlays[/:overlayId]` |
| GET | `/api/registry/components?slot&surface&aspect` (existing registry route, extended) |

## Jobs and events

| Method | Route |
|---|---|
| GET | `/api/projects/:id/jobs?active=1` |
| POST | `/api/projects/:id/jobs/:jobId/cancel` |
| POST | `/api/projects/:id/jobs/:jobId/retry` (failed steps only) |
| GET | `/api/projects/:id/events` (SSE) |

### Event stream format

```text
id: 1842
event: take.ready
data: {"jobId":"j_9a","shotId":"s_3","take":{"takeId":"t_77","thumbnail":{...},"seed":1234,"model":"veo-3.1", ...}}

id: 1843
event: job.done
data: {"jobId":"j_9a","spent":{"credits":42}}
```

Event types: `job.queued`, `job.started`, `step.progress`, `take.ready`, `take.rejected`, `job.done`, `job.failed`,
`job.cancelled`, `project.changed`, `agent.status`. Heartbeat comment every 15 s.

## Export

| Method | Route |
|---|---|
| POST | `/api/projects/:id/export` `{format: mp4\|gif\|html, resolution}` → `{jobId}` |
| GET | `/api/projects/:id/exports` and `/api/projects/:id/exports/:exportId` (signed URL) |

## Errors

```json
{ "error": { "code": "quota_exceeded", "message": "You've used today's video credits.", "retryable": false } }
```

Codes: `unauthorised`, `forbidden`, `not_found`, `invalid_input`, `blocked_content`, `quota_exceeded`,
`budget_exceeded`, `model_unsupported`, `conflict`, `provider_unavailable`, `rate_limited`, `confirm_required`.
