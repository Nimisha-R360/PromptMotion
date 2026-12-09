# 07. Runtime: jobs, state and streaming

## Shot state machine

```mermaid
stateDiagram-v2
  [*] --> draft: spec written / user prompt
  draft --> queued: user confirms spend
  queued --> generating: worker claims job
  generating --> review: ≥1 take passed the critic
  generating --> failed: all attempts rejected / final provider error
  generating --> draft: cancelled (no take)
  generating --> review: cancelled (some takes kept)
  review --> queued: regenerate / more variations
  review --> approved: user picks a take + Approve
  approved --> queued: user regenerates (old takes kept)
  failed --> queued: retry
  failed --> draft: edit spec
```

Storyboard and project follow the same idea: `proposed → approved`, and a project's stage is derived from its shots
and jobs (never stored by the agent).

## Jobs

Every long action is a job in Postgres (generalised `project_jobs`, see [05](05-data-model.md)).

| Property | Design |
|---|---|
| Claim | `SELECT … FOR UPDATE SKIP LOCKED`, oldest first, per-user fairness (round robin across users) |
| Heartbeat | every 10 s; a job without a heartbeat for 60 s is re-queued (attempt + 1), max 3 |
| Concurrency | per project: 1 editing job + N generation jobs (N from plan); per provider: gateway semaphore |
| Job tree | a storyboard job spawns child jobs per shot; the parent finishes when the children do |
| Limits | `max_credits`, `deadline_at`, max steps per job; exceeding one stops the job and keeps results |
| Cancel | `cancel_requested = true` → every in-flight model call aborts through the shared `AbortSignal` (`agents/cancel.ts`); results already paid for are kept |
| Idempotency | each paid step has `idempotency_key = hash(jobId, step, attempt, request)`; a retry finds the existing take instead of paying again |

### Checkpoints

A step runs inside `ctx.checkpoint(step, fn)` (generalised `agents/memory/run-state.ts`):

```text
job: storyboard → [plan] → [style-bible] → [ingredient @Maya] → [ingredient @can]
                 → child jobs: shot 1 [spec] [compile] [take 1] [take 2] [critic] …
```

After a crash or Stop, re-running the job skips finished steps and resumes at the first unfinished one. Step outputs
are stored in `job_steps.output`. Takes are rows of their own, so they survive even if the step record is lost.

### Retries and backoff

| Error | Action |
|---|---|
| Network, 5xx, 429 from provider | retry with exponential backoff + jitter (gateway `backoffMs`), same seed |
| Critic rejected the take | retry with a new seed and the rejection reason added, max 3 attempts in all |
| Moderation blocked the prompt | no retry; fixed refusal to the user |
| Out of credits / quota | no retry; tell the user, keep results |
| Bad request (unsupported option) | no retry; guard should have caught it, logged as a bug |
| Provider down (circuit open) | fall back to the configured backup model if the user's plan allows; else fail retryable |

## Streaming to the client

`GET /api/projects/:id/events` (server-sent events). The client subscribes once per open project.

- Events are `JobEvent`s ([04](04-tools-and-contracts.md)) plus `project.changed` (version number) and
  `agent.status` (thinking, calling tool X).
- Every event has a monotonic `id`; on reconnect the client sends `Last-Event-ID` and gets what it missed (kept in a
  small `job_events` table for 1 hour, or Postgres `LISTEN/NOTIFY` + replay from job state).
- After a reload with no event history, the client reads `GET /jobs?active=1` and the project, then resubscribes.
  (Today's "status label survives a reload" behaviour, generalised.)

## Chat turn lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant API
  participant FA as Flow Agent
  participant J as Jobs
  C->>API: POST /agent {message, clientTurnId}
  API->>API: dedupe clientTurnId, auth, limits, moderation
  API->>FA: run turn (≤ 3 model calls)
  FA-->>C: agent.status events
  FA->>J: enqueue job(s) for confirmed paid actions
  FA-->>API: reply + suggestions + cards (confirm / storyboard)
  API-->>C: 200 {reply, cards, jobs}
  J-->>C: job events over SSE
```

The chat turn itself is short (one model call plus tool execution that only enqueues). Generation never runs inside
the HTTP request.

## Concurrency between chat and jobs

- A turn reads the project at version `n`. Tools that change it write with `WHERE version = n`; on conflict the tool
  reloads and re-validates once, else returns "the project changed, please try again".
- While a shot is generating, edits to that shot's spec are allowed but apply to the next take (the running job uses
  the request it compiled).
- The chat window is saved with the existing optimistic version check (`agents/memory`).
