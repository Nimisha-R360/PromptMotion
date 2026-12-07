# Agent memory

The Director agent's memory, stored in PostgreSQL + pgvector (`backend/db/migrations/002_agent_memory.sql`).

**Design principle:** the database (projects, slides) is the source of truth for *what the video is*; memory holds what
the database can't tell the agent: what the user *wants*, what they said earlier, and what they keep rejecting. Memory
is small, typed and keyed, and it never blocks a turn: every memory step fails open.

## Layers

| Layer | What | Where | Lifetime |
|---|---|---|---|
| Working | one turn's scratchpad (`TurnState`) | RAM | the turn |
| Short-term | recent messages replayed to the model | `agent_memory.messages` (versioned) | sliding window |
| Short-term | rolling summary of messages that left the window | `agent_memory.summary` | rewritten as the window rolls |
| Long-term | preferences, constraints, decisions, facts, things to avoid | `memories` (+ `embedding halfvec(384)`) | until replaced (same key) or forgotten |
| Learned | approve / reject counts per animation component | `memory_signals` | the project |
| Audit | every memory create / update / delete, with actor and turn | `memory_events` | the project |
| Outbox | post-turn memory work | `memory_jobs` | 7 days after completion |

## Read path (each turn): `context.ts`

`loadMemoryContext()` builds the memory part of the prompt within the model's `MemoryProfile` budgets (`profile.ts`).
Claude is the production model and uses the cloud profile; the local 3B model is for development only:

| Profile | Window | Matches | Near-best cut-off | Rule slots | Memory block |
|---|---|---|---|---|---|
| cloud (production: Claude, also ChatGPT / Groq) | 30 messages | up to 20 | none | 6 | ~2,400 chars |
| local (development: 3B model) | 10 messages | up to 6 | 60% of the best match | 2 | ~600 chars |

1. window + summary from `agent_memory`
2. **relevance-first recall** from `memories` (`recallMemories`), filtered by owner first (project, later also user):
   - `relevance = 0.8·vector similarity + 0.2·keyword match` (keyword match alone for a memory without a vector yet,
     or when the message couldn't be embedded within the 250–400 ms budget)
   - `score = relevance · (0.85 + 0.15·confidence) · (0.9 + 0.1·recency)`: confidence and recency only nudge it
   - **matches**: relevance ≥ the floor, best score first, up to the profile's limit. An unrelated message recalls
     nothing. The floors belong to the embedding model, not the chat model (`relevanceFloor()` in
     `backend/lib/memory/embeddings.ts`, calibrated with `agents/tests/context-awareness.test.ts`), so moving from the
     local model to Claude needs no recalibration; changing the embedding model does.
   - **standing rules** (explicit memories, constraints, avoids) that didn't match fill their own slots after the
     matches: they stay in force without crowding out the memory that answers the message.
   - the block is packed within its character budget; a memory that doesn't fit is skipped, the next ones still go in.
3. components the user keeps rejecting (`memory_signals`: rejected ≥ 2 and more often than approved)

The block goes into the dynamic part of the Director's system prompt, after the project state. The slide designer
and outline planner get the same preferences plus the rejected components as an avoid list (`designerMemory()`),
because they have no chat context of their own. Recalled memory ids are stored on the reply (`meta.memories`).

## Write path

**On the request path (no model call):**
- **Explicit memory** (`explicit.ts`): "remember …", "forget …" and standing rules ("never …", "always …",
  "from now on …") are stored or deleted before the agent runs, so a rule already applies to the turn that states it.
  A message that is only a memory instruction is answered directly.
- **Signals** (`actions.ts`): approving a slide counts its components as approved. A redesign with feedback counts
  the previous design's components as rejected (the same rule the designer uses).
- **Window + outbox**: at the end of the turn, `commitTurn()` saves the trimmed window with an optimistic version
  check. If another turn saved first, this turn's messages are added on top of it. The memory job is enqueued in the
  **same transaction** (transactional outbox), keyed by the turn id, so it is never lost and never doubled.

**In the background (`worker.ts`, started from `backend/instrumentation.ts`):**
- the rolling summary absorbs the messages that left the window (cloud: the provider's cheaper `aux` model;
  local: a deterministic digest, so the single-slot local model stays free for the user)
- extraction (cloud only, `consolidate.ts`): the cheaper model reads the turn plus the existing memories and returns
  keyed upserts and deletes. These are filtered: confidence ≥ 0.6, at most 5 per turn, no PII and no instructions to
  the agent (`safety.ts`), and an explicit memory can't be overwritten by a guess.
- embeddings are backfilled for memories written without a vector

Jobs are claimed with `FOR UPDATE SKIP LOCKED`, and only a project's oldest open job can be claimed, so any number of
worker processes run one project's jobs in order. Failures retry with backoff (2, 4, 8, 16 s), and a job stuck
"running" for 5 minutes is picked up again.

## Keys, scope and users

- One live value per `(scope, owner, key)`: a changed mind replaces the old memory instead of contradicting it.
  Extracted keys are namespaced (`style.motion`, `copy.tone`, `brand.name`). Explicit ones are `explicit:<words>`.
- Today every memory is `scope = 'project'` and `user_id` is NULL. When accounts exist, pass `userId` in the
  `MemoryOwner` (`director/index.ts`). Recall, listing and deletion already include `scope = 'user'` rows for that
  user. What's left to add is the promotion rule: explicit, or seen in 2 or more projects.

## Operations

- `EMBEDDING_PROVIDER`: `local` (default; all-MiniLM-L6-v2 via transformers.js, downloaded once into
  `data/models/hf`), `openai` (text-embedding-3-small at 384 dims) or `off`.
- `MEMORY_WORKER=off` disables the in-process worker (e.g. API-only instances when a dedicated worker runs it).
- `MEMORY_LLM_EXTRACTION=off` keeps cloud models from extracting memories.
- Inspect or delete memories: `GET /api/projects/:id/memory` and `DELETE /api/projects/:id/memory/:memoryId`.
