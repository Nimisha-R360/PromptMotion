# 09. Safety and governance

## Where checks run

```mermaid
flowchart LR
  IN[User text / upload] --> A[API: auth · ownership · CSRF · limits · input moderation]
  A --> FA[Flow Agent: data-wrapped input · injection checks]
  FA --> G[Guard: tool policy · confirm · approvals]
  G --> C[Compiler output]
  C --> M1[Prompt moderation<br/>expanded + compiled prompt]
  M1 --> GEN[Generation]
  GEN --> M2[Output moderation<br/>critic 'safe' on image / sampled frames]
  M2 --> U[Shown to user]
  U --> EX[Export: all words + scripts moderated · provenance added]
```

## Rules

### Access
- Real server-side sessions; every project, asset, ingredient and job route checks `owner = session user`
  (closes "GET /api/projects returns every user's projects").
- CSRF: same-site cookies + origin check + JSON content type only on mutating routes.
- Uploads: type sniffing, `nosniff`, SVG served as an attachment or sanitised, strict CSP on the app origin.
- Signed, short-lived URLs for assets; no public bucket.
- Rate limits per user and per IP on chat, upload and generate routes.

### Human in the loop
- Approvals (storyboard, shot, export) happen only through buttons with their own routes. No chat message, memory,
  uploaded text or tool output can approve. The approval regex is no longer used to approve anything.
- Paid actions: cost estimate + confirm card. Skipped only when the user's **current** message explicitly asks for that
  exact paid action, and the estimate is under the user's auto-approve threshold (default 20 credits, user setting).
- Destructive actions (remove items, delete takes, delete ingredients): always confirm; soft delete to the bin.
- The fallback path never starts paid or destructive actions.

### Prompt injection
- User text, uploaded documents, filenames and tool outputs are wrapped as data (`agents/injection.ts`), never as
  instructions. Messages that are only instructions to the agent are refused (existing `ONLY_ORDERS`).
- Outputs checked for leaked system prompts and internal ids.
- Jailbreak tests include non-English prompts (the Hindi case that passed in the evaluation).

### Content
- Moderate: user input, expanded prompt, compiled prompt, overlay text, dialogue and narration, uploaded images, every
  generated image, sampled frames of every clip (first, middle, last + 1 per 2 s).
- Output moderation **fails closed** in production: no vision model → no generation (existing preflight).
- Fixed refusal messages; no explanation of the classifier.

### Likeness and IP
- No named real people or public figures in prompts; no uploads of a real person used as an ingredient unless the user
  confirms they are that person or have consent (`likeness_consent`), and never for sexual, violent, political or
  deceptive content.
- No trademarked characters or logos the user doesn't own. Brand-kit logos are the user's own uploads.
- Child safety: any minor-looking character gets the strictest content profile.

### Provenance
- Every generated file keeps the provider's watermark / SynthID-style marks where present; add C2PA manifest to
  exports ("made with AI", models used).
- Export manifest lists which items are AI-generated.

### Licences
- Admin can only enable models and components whose licence allows commercial use for the deployment
  (see licence notes in `FLOW-TODO.md`).
- Component credits (Lottie authors etc.) included in exports where required.

## Audit
- Every paid action: who, what, estimate, actual cost, job id, trace id (`media_usage`, `llm_usage`).
- Every approval: who, which item, version.
- Memory changes: `memory_events` (existing).
- Admin changes to models, prompts, limits and flags: audit table with before/after.
- Personal data redacted from traces and logs (emails, phone numbers, keys).
