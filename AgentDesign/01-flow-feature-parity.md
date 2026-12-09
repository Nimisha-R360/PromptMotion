# 01. Flow feature parity

How each user-facing Flow feature maps to this design. "Agent path" is what happens when the user asks in chat; "UI
path" is the same action from a button. Both call the same service function, so they behave the same.

## Generation modes

| Flow feature | What the user gets | Agent path (tool) | Worker | Notes |
|---|---|---|---|---|
| **Text to Video** | A clip from a prompt | `generate_shot {mode:"text"}` | Video worker | Prompt expanded and compiled first; 1–4 outputs |
| **Frames to Video** | A clip that starts on a picture, optionally ends on another | `generate_shot {mode:"frames", first, last?}` | Video worker | Frames from uploads, generated stills or a take's frame |
| **Ingredients to Video** | Same character / object / style across clips | `generate_shot {mode:"ingredients", ingredients:[…]}` | Image worker → Video worker | Up to 3 references per shot, as Flow does. If the video model takes references, pass them; otherwise compose a first frame with the image model and use frames mode |
| **Create image** | Stills (for frames, ingredients, posters) | `generate_image` | Image worker | Nano Banana family by default |
| **Edit image** | Change part of a still, restyle, add/remove objects | `edit_image` | Image worker (edit route) | Keeps the original as a version |
| **Insert / remove object in a clip** | Edit a clip without regenerating it all | `edit_shot {op:"insert"\|"remove"}` | Video worker (edit route) | Only for models that support it; otherwise offered as regenerate with frames |
| **Audio with the clip** | Dialogue, sound effects, ambience in the clip | `generate_shot {audio:true}` | Video worker | Veo 3.x makes synced audio. Otherwise the Audio worker adds voiceover / music |
| **Prompt expansion** | A short idea becomes a detailed prompt | automatic in every generate tool | Prompt Expander | User sees and can edit the expanded prompt |

## Scenebuilder (timeline)

| Flow feature | Agent path | How it works |
|---|---|---|
| Add clip to scene | `add_to_timeline` | A take becomes a timeline item; no generation |
| **Extend** | `extend_shot {shot, direction}` | Last frame of the chosen take → frames mode, with the shot spec + "what happens next". Continuity notes carried |
| **Jump to** | `jump_to {shot, where, action}` | New shot, same ingredients and style bible, new setting or action. No frame carried over |
| Trim | `trim_item {in, out}` | Timeline edit only |
| Reorder | `move_item` | Timeline edit only |
| Delete | `remove_item` | Confirmed; the take stays in the asset library |
| Transitions | `set_transition` | From the animation library (`transition` slot) |
| Export | `export {format}` | Endplay: gate → assemble → continuity → safety → render (MP4 / GIF / HTML) |

## Controls

| Flow control | Design |
|---|---|
| Model choice (fast / quality) | Per-project media model (`backend/lib/media-models.ts`), overridable per shot. Fast = draft, Quality = final |
| Outputs per prompt (1–4) | `variations` on every generate tool; each output is a take with its own seed |
| Aspect ratio (16:9, 9:16) | Project setting carried through generation and export; 1:1 and 4:5 for stills |
| Camera motion (dolly, pan, orbit, crane, zoom, handheld, static) | `camera` field in the shot spec. Compiled into model-specific wording by the compiler template; control inputs where the model has them |
| Camera position / framing | `composition` field (wide, medium, close-up, over-the-shoulder, low angle…) |
| Seed | Stored per take; "lock seed" option for variations of the prompt only |
| Upscale (to 1080p) | `upscale_take` on a chosen take; separate job; original kept |
| Download (GIF, 720p, 1080p, MP4) | Export formats in Endplay |

## Library and projects

| Flow feature | Design |
|---|---|
| Project assets (all clips and images) | Asset library: every take, upload and still, searchable, reusable as frame or ingredient |
| Saved ingredients | `ingredients` table, scoped to the project, promotable to the user's library (the existing character feature becomes one ingredient kind) |
| Prompt history per clip | Stored on each take: raw prompt, expanded prompt, compiled prompt, prompt version |
| Credits | Cost estimate before every paid action; ledger per take (`media_usage`) |
| Gallery of others' work (Flow TV) | Out of scope for v1. Can be added later as a read-only gallery of opted-in exports |

## What we add on top of Flow

| Addition | Why |
|---|---|
| **Motion-graphics overlays** from the animation library (titles, captions, lower thirds, charts, stats, logos, transitions, Lottie) | Generated video models garble text. Real, editable text and data animations are layered on top instead (see [06](06-animation-library.md)) |
| **Motion-graphics-only scenes** (today's slides) | Explainers, data stories and product demos that need no generated footage |
| **Planner with a storyboard** | Flow starts at the shot. Our agent can also start from a brief and propose the whole storyboard for approval |
| **Critic in the loop** | Every take is checked (file, safety, no garbled text, single subject, likeness) before the user sees it |
| **Continuity pass** before export | One vision call flags style drift and changed characters |
| **Memory** | Remembers the user's style likes, rejected looks and brand rules across turns and projects |
