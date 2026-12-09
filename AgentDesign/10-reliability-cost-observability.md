# 10. Reliability, cost and observability

## Model gateway

The only module that calls a model (`agents/gateway`). Every LLM, vision, image, video and audio call goes through it.

```mermaid
flowchart LR
  REQ[Request + usage context] --> Q{Quota / budget}
  Q -- over --> X1[QuotaExceededError]
  Q --> MOD[Prompt moderation]
  MOD --> CA{Result cache}
  CA -- hit --> OUT[Result]
  CA -- miss --> CB{Circuit breaker<br/>per provider+model}
  CB -- open --> FB[Backup model<br/>if allowed]
  CB --> SEM[Concurrency semaphore<br/>per provider · per user]
  SEM --> CALL[Provider call<br/>timeout · AbortSignal]
  CALL -- retryable --> BO[Backoff + jitter] --> SEM
  CALL --> STORE[Download + store file]
  STORE --> LED[Ledger: tokens / credits / cost]
  LED --> OUT
```

| Concern | Design |
|---|---|
| Quotas | per user (day / month credits and tokens), per service, per project budget, global; checked before the call with the **estimate**, settled after with the actual cost |
| Spend caps per job | `max_credits` on the job; the gateway refuses a call that would exceed it |
| Cache | key = hash(model, compiled prompt, references' sha256, seed, options). Only seeded, critic-passed takes are cached. User uploads make the key user-scoped |
| Circuit breaker | open after 5 failures in 60 s per provider+model; half-open after 30 s |
| Backup models | admin-configured ordered list per mode (e.g. Veo 3.1 → Veo 3 → Kling 4.0). Never switch silently: the take records the model, the UI shows it |
| Pinned versions | model ids are pinned; a provider update is a new id in the catalog |
| Timeouts | LLM `LLM_TIMEOUT_MS`; submit 30 s; image 5 min; video 20 min; download 3 min; moderation 15 s (existing values) |

## Cost

- **Estimate before**: catalog price × duration × variations × expected attempts (from the critic's first-pass rate).
  Shown on every confirm card.
- **Actual after**: ledger rows per take; job and project totals streamed to the client.
- **Cost per finished output** per service (credits per approved shot, per exported minute), on the admin dashboard.
- **Cheaper paths by default**: draft with "fast" models and stills; switch to "quality" for approved shots; Frames to
  Video from an approved still avoids paying for many rejected clips.
- **Prompt caching** on Claude: static system prompt and tool schemas first, with cache breakpoints.

## Observability

### Tracing
One trace id per user action, carried API → turn → job → step → worker → gateway → provider (`agents/trace.ts`
extended; OpenTelemetry format). Spans record model, prompt version, tokens/credits, latency, retries, critic verdicts.

### Metrics

| Metric | Why |
|---|---|
| Turn latency p50 / p95 (agent decision) | chat feels responsive |
| Time to first take (image, video) | the Flow-like "it's making it" moment |
| Job success rate, by kind and model | reliability |
| Critic first-pass rate, by profile and model | quality and cost |
| Regenerate rate per shot | quality signal from users |
| Takes per approved shot | cost efficiency |
| Provider error rate, 429 rate, circuit state | resilience |
| Queue wait p95 | capacity |
| Credits per approved shot / per exported minute | unit economics |
| Moderation blocks (input / prompt / output) and false-refusal reports | safety tuning |

### Alerts
Job success < 95% over 15 min; provider error rate > 10%; queue wait p95 > 2 min; spend rate above daily forecast ×2;
output moderation unavailable (generation is blocked, so page someone).

### Replay
A failed job can be replayed from its stored steps and requests in a sandbox with providers mocked or live (admin
only), to debug without the user.

## SLOs (production targets on Claude)

| SLO | Target |
|---|---|
| Agent reply (no generation), p95 | ≤ 6 s |
| Storyboard ready, p95 | ≤ 25 s |
| Image take shown, p95 | ≤ 30 s after confirm |
| 8 s video take shown, p95 | ≤ 4 min after confirm (provider-bound) |
| Paid work lost on crash | 0 (checkpoints + idempotency) |
| Double charges | 0 |
| Monthly availability of chat + job intake | 99.5% |
