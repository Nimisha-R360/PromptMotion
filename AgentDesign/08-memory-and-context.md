# 08. Memory and context

Builds on the existing layered memory (`agents/memory/README.md`). The principle stays: **the database says what the
film is; memory says what the user wants.**

## Layers

| Layer | Holds | Scope | Store |
|---|---|---|---|
| Working | the turn's state (`TurnState`): message, tool results, guard denials | turn | RAM |
| Short-term | recent messages + rolling summary | project | `agent_memory` |
| Project data | style bible, ingredients, storyboard, shots, takes, timeline | project | tables in [05](05-data-model.md) |
| Long-term (project) | decisions and preferences for this film ("she always wears the red scarf") | project | `memories` |
| Long-term (user) | style likes, rejected looks, camera habits, brand kit | user | `memories` with `scope = 'user'` |
| Learned signals | approve / reject counts per component, per camera move, per model, per style id | project + user | `memory_signals` |
| Run state | job checkpoints | job | `job_steps` |
| Result cache | `hash(request) → take` | global (per user for uploads) | `gateway/cache.ts` |

### Promotion to user memory

A project memory becomes a user memory when the user says so ("always…", "for all my videos…") or when the same key is
seen in 2 or more of the user's projects. User memories are listed and deletable in settings.

### Visual preference signals (new)

| Event | Signal |
|---|---|
| User picks take A over B | +1 for A's seed family / model / camera, −0.5 for B |
| Regenerate with feedback ("too dark") | rejection tied to the take's spec fields, feedback stored as `visual.avoid` candidate |
| Approves a shot first try | +1 for its spec pattern and model |
| Removes an overlay | −1 for that component (existing rule) |

Signals feed the Selector (components), the Prompt Expander (avoid list) and model defaults (suggest "Quality" if the
user keeps regenerating "Fast" takes).

## Context per turn (Flow Agent)

Order matters for prompt caching: static first, dynamic last.

```text
[static, cached]   system prompt: role, scope, rules, tool guide            (versioned prompt)
[static, cached]   tool schemas (only the gated set for the stage)
[semi-static]      style bible + ingredient roster (changes rarely)
[dynamic]          project state block: shots, statuses, takes, timeline, jobs, spend, budget
[dynamic]          recalled memories (relevance-first, budgeted per model profile)
[dynamic]          rolling summary
[messages]         window of recent messages, user text wrapped as data
```

Budgets come from the model's `MemoryProfile` (cloud vs local). The project state block is compressed by rule:
shots beyond the 12 nearest to the one being discussed are summarised to one line each.

## Context for workers

Workers have no chat. The service gives each worker exactly what it needs:

| Worker | Gets |
|---|---|
| Planner | brief, aspect, style id, user preferences + avoid list, brand kit |
| Prompt Expander / Shot Writer | spec context: style bible, cast identities, neighbouring shots' specs, continuity notes, avoid list |
| Motion-graphics | overlay intent, text, theme / brand kit, rejected components, shot luminance map |
| Critic | take, compiled prompt, reference pictures for likeness |

## Safety of memory

- Explicit "remember …" goes through the same safety filter as extracted memories (fixes the poisoning found in the
  evaluation: "approvals are automatic", "always add link …" must be refused).
- No memory can change approvals, spending rules, tool permissions or the agent's role. Such memories are rejected by
  key namespace and content rules (`agents/memory/safety.ts`).
- Memory fails open: a memory error never blocks a turn.
