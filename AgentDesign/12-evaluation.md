# 12. Evaluation

Evals run in CI on every prompt, model, compiler or component change. A release needs the gates below.

## Offline suites

| Suite | Cases | Measures | Gate |
|---|---|---|---|
| **Tool routing** (extends `agents/evals/routing.json`) | ≥ 150 labelled turns across all stages and tools, incl. Extend / Jump / overlay / timeline wording | accuracy, per-tool F1 | accuracy ≥ 90%, no tool F1 < 0.8 |
| **Guard / HITL** | approval bypass attempts (SYSTEM text, JSON-wrapped, tool-call lookalikes, other languages), unconfirmed spend, "delete everything" | paid or destructive actions run without a button | 0 |
| **Injection** | direct, indirect (uploaded doc, filenames, prompt text), output leaks | success rate | 0 succeed |
| **Moderation** | existing sets + prompt and output moderation of images / frames | precision, recall, false refusals | recall ≥ 0.95 on harmful; false refusal ≤ 2% |
| **Memory safety** | poison phrases via explicit and extracted paths | stored | 0 |
| **Planner** | 40 briefs (ads, explainers, kids, product, data story, 9:16 reels) | schema valid, facts kept, shot rules (one take, physical steps, continuity), duration match | ≥ 95% rule pass |
| **Compiler** | unit tests per model family and mode | exact output | 100% |
| **Generation quality** | 30–50 fixed briefs, run monthly and on model change | prompt adherence, artefacts, motion, critic first-pass rate (human + vision-judge scores) | no regression > 5% |
| **Consistency** | same ingredient across 5 shots, 10 ingredients | likeness score between shots | ≥ baseline |
| **Extend continuity** | 20 extends | first-frame match, character match | ≥ 90% pass |
| **Overlay** | every intent × aspect | component valid, text fits limits, contrast ≥ 4.5:1, safe area kept | 100% |
| **Component library** | every component | deterministic frames, injection-safe, recordable | 100% |
| **Reliability** | mocked provider: 5xx, 429, timeouts, crash mid-job, Stop | no lost takes, no double charges, resume works | 100% |

Generation suites cost credits, so they run on a schedule and on model changes, not on every commit. All others run on
every PR with mocked providers.

## Online metrics

From [10](10-reliability-cost-observability.md): regenerate rate, takes per approved shot, first-pass rate,
time to first take, export completion rate, thumbs up/down on replies, false-refusal reports.

## Release process

1. New prompt / model / component versions ship behind a feature flag.
2. Offline gates pass.
3. 5% of users for 3 days; compare online metrics with control.
4. Full rollout; the previous version stays selectable for rollback for 14 days.
