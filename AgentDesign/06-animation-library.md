# 06. Animation library (reusable motion components)

Video models garble on-screen text and can't draw exact numbers, charts or logos. Flow leaves that to the user's
editor. This agent puts it in the same tool: real, editable motion-graphics components from the animation library, as
**overlays** on generated shots or as **motion-only scenes** (today's slides).

## What exists today

- `backend/runtime/registry.ts`: the single source of truth for every component (`ComponentMeta`: id, framework,
  category, name, description, primitives used, mood tags, media need). `ALL_COMPONENTS` = built-in + remocn.
- Frameworks: Remotion, anime.js, Motion, GSAP, remocn, Onda, Magic UI, Lottie (`backend/runtime/engines/*`,
  `runtime/onda`, `runtime/magicui`, `runtime/lottie`, `backend/components/*`).
- Slots → categories (`SLOT_CATEGORY`): title→text, body→entrance, items→list, number, chart, background, decor,
  transition, scene.
- Designer (`agents/designer`) picks components with ids constrained to the registry enum; `library.ts` puts and
  removes a component on a slot and remembers what it replaced.
- `memory_signals` counts approvals and rejections per component; repeatedly rejected ones are avoided.
- MP4 recording draws the page frame by frame with a controlled clock (`backend/runtime/record*.ts`, `backend/lib/mp4`).

## Target design

```mermaid
flowchart LR
  subgraph Library["Component library (data)"]
    M[Component manifests<br/>id · framework · slot · params schema · capabilities · version]
    P[Presets<br/>component + params + theme tokens]
    K[Kits<br/>brand kit: fonts · colours · logo · lower-third style]
  end
  subgraph Agent
    MG[Motion-graphics worker]
    SEL[Selector<br/>filter → rank → choose]
  end
  subgraph Runtime
    RT[Player runtime<br/>one clock for video + overlays]
    REC[Recorder<br/>frame-exact MP4]
  end
  MG --> SEL --> M
  SEL --> P
  SEL --> K
  MG -- OverlaySpec --> RT
  RT --> REC
```

### 1. Component manifest (extends `ComponentMeta`)

```ts
interface ComponentManifest extends ComponentMeta {
  version: string;                        // semver; a spec pins the version it was made with
  slots: Slot[];                          // where it can go (title, body, items, number, chart, decor, transition, scene, overlay)
  surfaces: ("slide" | "overlay")[];      // overlay = safe on top of video (transparent background, readable contrast)
  params: JSONSchema;                     // the only inputs: text, items, data, colours from theme tokens, timing
  limits: { maxChars?: number; maxItems?: number; minDurationS: number; maxDurationS?: number };
  aspects: Aspect[];                      // layouts it supports (16:9, 9:16, 1:1)
  render: { deterministic: boolean; recordable: boolean; usesNetwork: false };
  safety: { textEscaped: true; reviewedAt: string };   // passed the XSS review (see below)
  license: string;                        // MIT / Apache / Lottie licence; shown in credits
  tags: string[];                         // "lower-third", "kinetic", "data", "logo", "subtitle"
  preview: { poster: string; clip?: string };
}
```

Rules for a component to enter the library:

- **Pure function of time + params.** The same params at the same time draw the same frame (required for frame-exact
  MP4 and for reviews).
- **No raw HTML from params.** Text goes in as text nodes only. The 2 components found to run injected HTML in the
  security review (`anime.text.scramble`, `gsap.text.typewriter`) must be fixed before they are marked
  `textEscaped`. A CI test renders every component with an injection string and fails on any script execution.
- **Theme tokens, not colours.** Colours and fonts come from the project theme / brand kit.
- **No network at render time.** Fonts, Lottie JSON and icons are bundled.

### 2. Overlay surface (new)

A generated shot becomes the background layer; overlays draw on top:

| Overlay intent | Slot | Typical components |
|---|---|---|
| Title / headline | `title` | Remotion mask-rise, GSAP split reveal, Magic UI text effects |
| Caption / subtitle | `body` | fade-rise, word-by-word captions timed to dialogue/narration |
| Lower third (name, price, CTA) | `overlay` (new) | Onda cards, remocn lower thirds |
| Stat / counter | `number` | spring counter, number ticker |
| Chart | `chart` | spring bars, remocn charts |
| Logo / end card | `scene` / `decor` | Lottie, remocn templates |
| Transition between shots | `transition` | wipes, zooms, blurs |

Placement uses safe areas per aspect (title-safe 90%, avoid the bottom 15% in 9:16 for platform UI). Contrast is
guaranteed with an automatic scrim when text sits over a busy frame (luminance sampled from the take's frames).

### 3. Selection (what the worker does)

1. **Filter** by slot / intent, surface (`overlay` vs `slide`), aspect, text length vs `limits`, licence allowed by
   the admin, components the user rejected (`memory_signals`), brand kit locks.
2. **Rank** by mood match with the style bible, embedding similarity of the intent to the component description,
   approval rate (global and this user), and variety (don't repeat the same title effect on every shot).
3. **Choose** with the LLM from the top 5–8 candidates (ids as an enum in the JSON schema, so nothing can be invented).
   Without a model, take the top-ranked candidate.
4. **Fill params** and validate against `params` schema; one repair attempt, then fall back to the preset defaults.
5. **Moderate** the text (same rules as all on-screen words).

### 4. Presets and kits

- **Preset**: a named component + params (e.g. "Bold lower third, left"). Users save presets from any overlay.
- **Brand kit** (user-level): fonts, colours, logo asset, preferred title and lower-third presets, banned components.
  Every overlay in the user's projects follows it. Stored as user memory with explicit keys (`brand.*`).

### 5. Rendering

- One clock drives both the video layer and the overlays (`runtime/player.ts`, `clock.ts`). In the studio, the clock
  follows the timeline playhead; in export, the recorder steps it frame by frame.
- MP4 export: decode clips frame by frame (existing WebCodecs path in `record-film.ts`), draw overlays at the same
  time, encode with ffmpeg; mix audio separately and mux.
- HTML export: the existing standalone page, with clips embedded or linked when large.

### 6. Adding a component (developer workflow)

1. Add the source under `backend/components/<framework>/` or the matching runtime folder.
2. Add its manifest entry; `version` starts at `1.0.0`.
3. Run the component test suite: deterministic frames, injection test, all declared aspects, recordable.
4. It appears in the library panel and becomes selectable by the agent once an admin enables it (feature flag),
   optionally for a percentage of users first.

### 7. Versioning

A stored `OverlaySpec` pins `component@version`. A breaking change to a component ships as a new major version; old
specs keep rendering with the old version until the project is edited, then are migrated by a param mapper.
