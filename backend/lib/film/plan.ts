import { MAX_CHARACTERS, MAX_LINES, MAX_SHOTS, SHOT_SECONDS, styleOf, type FilmAspect, type FilmCharacter, type FilmKind, type FilmLine, type FilmPlan, type FilmShot } from "./types";

/**
 * The shot list, cleaned up whether it came from the AI or from a person editing it: short ids that never repeat,
 * text trimmed to a sane length, shot lengths in range, and a shot's cast, place and speakers only naming characters
 * that exist.
 */

const KINDS: FilmCharacter["kind"][] = ["character", "person", "product", "place"];
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);

/**
 * `kind`: in a film with a single place, a shot without one happens there (a short film stays in one place); a
 * picture without a place has none (each picture of a set can be somewhere else).
 */
export function normalizePlan(raw: unknown, kind: FilmKind = "film"): FilmPlan {
  const r = (raw ?? {}) as { characters?: unknown[]; shots?: unknown[] };
  const used = new Set<string>();
  // an id that is already valid is kept exactly (pictures and clips are tied to it); anything else becomes a slug
  const uniqueId = (wanted: string, fallback: string) => {
    const base = /^[a-z0-9][a-z0-9-]{0,39}$/.test(wanted) ? wanted : slug(wanted) || fallback;
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  };

  const characters: FilmCharacter[] = [];
  const byName = new Map<string, string>();
  for (const c of (Array.isArray(r.characters) ? r.characters : []).slice(0, MAX_CHARACTERS)) {
    const o = (c ?? {}) as Record<string, unknown>;
    const name = clean(o.name, 60);
    if (!name) continue;
    const id = uniqueId(typeof o.id === "string" && o.id ? o.id : name, "character");
    const kind = KINDS.includes(o.kind as FilmCharacter["kind"]) ? (o.kind as FilmCharacter["kind"]) : "character";
    characters.push({ id, name, kind, look: clean(o.look, 600), voice: kind === "place" ? "" : clean(o.voice, 200) });
    // a shot's cast names a character by id or name; with two of the same name, the first is meant
    if (typeof o.id === "string" && o.id) byName.set(o.id.toLowerCase(), id);
    byName.set(id, id);
    if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), id);
  }

  const isPlace = (id: string | undefined) => !!id && characters.some((c) => c.id === id && c.kind === "place");
  const places = characters.filter((c) => c.kind === "place");
  const find = (x: unknown) => byName.get(String(x ?? "").trim().toLowerCase());

  const shots: FilmShot[] = [];
  for (const s of (Array.isArray(r.shots) ? r.shots : []).slice(0, MAX_SHOTS)) {
    const o = (s ?? {}) as Record<string, unknown>;
    const action = clean(o.action, 800);
    if (!action) continue;
    const title = clean(o.title, 80) || action.split(/[.,;]/)[0].slice(0, 60);
    const seconds = Number(o.seconds);
    // the cast: character ids or names; unknown ones are dropped, a place named there becomes the shot's place
    const named = [...new Set((Array.isArray(o.cast) ? o.cast : []).map(find).filter((x): x is string => !!x))];
    let place = find(o.place);
    if (!isPlace(place)) place = named.find(isPlace) ?? (places.length === 1 && kind === "film" ? places[0].id : "");
    const dialogue: FilmLine[] = (Array.isArray(o.dialogue) ? o.dialogue : [])
      .map((d) => {
        const x = (d ?? {}) as Record<string, unknown>;
        return { speaker: find(x.speaker) ?? "", line: clean(x.line, 200) };
      })
      .filter((d) => d.line && d.speaker && !isPlace(d.speaker))
      .slice(0, MAX_LINES);
    // whoever speaks is in the shot
    const cast = [...new Set([...named.filter((id) => !isPlace(id)), ...dialogue.map((d) => d.speaker)])];
    shots.push({
      id: uniqueId(typeof o.id === "string" && o.id ? o.id : `shot-${shots.length + 1}`, "shot"),
      title,
      action,
      camera: clean(o.camera, 200),
      narration: clean(o.narration, 600),
      dialogue,
      place: place ?? "",
      continuity: clean(o.continuity, 500),
      seconds: Number.isFinite(seconds) ? Math.round(Math.min(SHOT_SECONDS.max, Math.max(SHOT_SECONDS.min, seconds))) : SHOT_SECONDS.default,
      cast,
    });
  }
  return { characters, shots };
}

/** the shot before `shotId` when it happens in the same place (its picture is the next one's continuity reference) */
export function previousInPlace(plan: FilmPlan, shotId: string): FilmShot | null {
  const i = plan.shots.findIndex((s) => s.id === shotId);
  const prev = i > 0 ? plan.shots[i - 1] : null;
  return prev && prev.place && prev.place === plan.shots[i].place ? prev : null;
}

/**
 * The order to make shots' frames in: shots that follow each other in the same place form a chain, made one after
 * the other (each continues from the one before); separate chains are made at the same time.
 */
export function frameChains(plan: FilmPlan, targets: string[]): string[][] {
  const want = new Set(targets);
  const chains: string[][] = [];
  let last: string | null = null;
  for (const s of plan.shots) {
    if (!want.has(s.id)) {
      last = null;
      continue;
    }
    if (last && previousInPlace(plan, s.id)?.id === last) chains[chains.length - 1].push(s.id);
    else chains.push([s.id]);
    last = s.id;
  }
  return chains;
}

/** the film's length if every shot plays for its own length */
export const planSeconds = (plan: FilmPlan | null) => (plan?.shots ?? []).reduce((t, s) => t + s.seconds, 0);

// ───────────── prompts (built from the plan, so every picture and clip of a film shares one style) ─────────────

const NO_TEXT = "No text, captions, labels, logos or watermarks anywhere in the image.";
const sentence = (s: string) => (s && !/[.!?]$/.test(s) ? `${s}.` : s);

/** a character's / product's / place's picture, used as the reference for every shot it's in */
export function lookPrompt(style: string, c: FilmCharacter, fromPhoto: boolean): string {
  const look = sentence(c.look || c.name);
  const photo = fromPhoto ? " Use the attached photo as the exact reference for how it looks; keep its shape, colours and any label exactly." : "";
  const art = sentence(styleOf(style).prompt);
  if (c.kind === "product") return `Product shot of ${c.name}: ${look}${photo} The whole product is visible and centred on a plain, light background with soft studio light. ${art} ${NO_TEXT.replace("labels, logos or ", "")}`;
  if (c.kind === "place") return `Wide establishing view of ${c.name}: ${look} No people.${photo} ${art} ${NO_TEXT}`;
  return `Full-body portrait of ${c.name}: ${look}${photo} Standing, facing the camera, neutral friendly expression, plain light background, even lighting. ${art} ${NO_TEXT}`;
}

/** who is in a shot, with their reference picture's number when there is one */
function castLines(shot: FilmShot, characters: FilmCharacter[], refs: string[]): string {
  return shot.cast
    .map((id) => characters.find((c) => c.id === id))
    .filter((c): c is FilmCharacter => !!c && c.kind !== "place")
    .map((c) => {
      const n = refs.indexOf(c.id);
      return `${c.name}${n >= 0 ? ` (reference image ${n + 1})` : ""}: ${c.look || c.kind}`;
    })
    .join("; ");
}

const placeOf = (shot: FilmShot, characters: FilmCharacter[]) => characters.find((c) => c.id === shot.place && c.kind === "place");

/**
 * A shot's first frame. `refs`: the ids of the characters and the place whose pictures are sent with it, in order
 * (image 1 is the first id). `previous`: the previous shot's frame is sent after them, to continue from.
 */
export function framePrompt(style: string, aspect: FilmAspect, shot: FilmShot, characters: FilmCharacter[], refs: string[], previous = false): string {
  const cast = castLines(shot, characters, refs);
  const place = placeOf(shot, characters);
  const p = place ? refs.indexOf(place.id) : -1;
  return [
    `A single ${aspect === "9:16" ? "vertical (9:16)" : "widescreen (16:9)"} film frame: the first moment of this shot, just as the action begins.`,
    sentence(shot.action),
    shot.camera ? `Camera: ${sentence(shot.camera)}` : "",
    place ? `Place: ${place.name}${p >= 0 ? ` (reference image ${p + 1})` : ""}: ${sentence(place.look || place.name)}` : "",
    cast ? `In the shot: ${sentence(cast)}` : "",
    shot.continuity ? `Continuity: ${sentence(shot.continuity)}` : "",
    previous
      ? `This shot follows the previous shot (reference image ${refs.length + 1}): the same place, light, time of day, clothes and props; everything stays where it was unless this shot moves it. Only the framing and the action change.`
      : "",
    refs.length ? "Keep every character, product and place exactly as in its reference image: same face, body, clothes, colours, proportions, room and furniture." : "",
    sentence(styleOf(style).prompt),
    NO_TEXT,
  ]
    .filter(Boolean)
    .join(" ");
}

const SHAPE: Record<FilmAspect, string> = { "1:1": "square (1:1)", "4:5": "portrait (4:5)", "9:16": "tall vertical (9:16)", "16:9": "wide (16:9)" };

/**
 * One picture of an image set (AI images: a shot is a picture). `refs`: the ids of the characters, products and
 * place whose pictures (usually the team's own photos) are sent with it, in order. Words the person wants in the
 * picture are written in double quotes in its description; nothing else is written in it.
 */
export function imagePrompt(style: string, aspect: FilmAspect, shot: FilmShot, characters: FilmCharacter[], refs: string[]): string {
  const cast = castLines(shot, characters, refs);
  const place = placeOf(shot, characters);
  const p = place ? refs.indexOf(place.id) : -1;
  const words = /"[^"]+"|“[^”]+”/.test(shot.action);
  return [
    `A single ${SHAPE[aspect]} picture.`,
    sentence(shot.action),
    shot.camera ? `Framing: ${sentence(shot.camera)}` : "",
    place ? `Place: ${place.name}${p >= 0 ? ` (reference image ${p + 1})` : ""}: ${sentence(place.look || place.name)}` : "",
    cast ? `In the picture: ${sentence(cast)}` : "",
    refs.length ? "Keep every person, product and place exactly as in its reference image: same face, body, clothes, shape, colours, proportions and any label on a product." : "",
    sentence(styleOf(style).prompt),
    words
      ? "The only text in the picture is the words in quotes above, spelled exactly, crisp and easy to read; no other text, logos or watermarks."
      : NO_TEXT,
  ]
    .filter(Boolean)
    .join(" ");
}

/** "a playful little boy, about 6 years old" → also say it's a child's voice (models drift to adult voices) */
const childVoice = (voice: string) => /\b(child|kid|toddler|boy|girl|baby|\d+ years? old)\b/i.test(voice);

/** the spoken lines, for the video model: who says what, in which voice, in order */
export function dialogueText(shot: FilmShot, characters: FilmCharacter[]): string {
  return shot.dialogue
    .map((d) => {
      const c = characters.find((x) => x.id === d.speaker);
      const name = c?.name ?? d.speaker;
      const voice = c?.voice ? `, in the voice of ${c.voice}${childVoice(c.voice) ? " (a real young child's voice, not an adult's)" : ""},` : "";
      return `${name}${voice} says: "${d.line}"`;
    })
    .join(" Then ");
}

/** a shot's clip, made from its first frame */
export function clipPrompt(style: string, shot: FilmShot, characters: FilmCharacter[]): string {
  const cast = castLines(shot, characters, []);
  const place = placeOf(shot, characters);
  const products = shot.cast.map((id) => characters.find((c) => c.id === id)).filter((c): c is FilmCharacter => c?.kind === "product");
  return [
    sentence(shot.action),
    shot.camera ? `Camera: ${sentence(shot.camera)}` : "",
    place
      ? `Place: ${place.name}: ${sentence(place.look || place.name)} It stays this same place from start to end: one continuous shot, no cuts, the background, furniture and light don't change.`
      : "One continuous shot, no cuts; the background and light stay as in the first frame.",
    cast ? `Characters: ${sentence(cast)}` : "",
    shot.continuity ? `Continuity: ${sentence(shot.continuity)}` : "",
    ...products.map((c) => `The ${c.name} keeps exactly the same shape, size, colours and material from start to end.`),
    "Smooth, natural, physically correct motion: every step is shown, nothing appears or changes by itself; characters keep the same look throughout.",
    shot.dialogue.length
      ? `Dialogue, spoken aloud on screen in this order with lips moving in sync; nobody says anything else: ${dialogueText(shot, characters)}`
      : `Nobody speaks and lips don't move: no dialogue${shot.narration.trim() ? " (a narrator is added later)" : ""}.`,
    "No on-screen text, subtitles or watermarks.",
    sentence(styleOf(style).prompt),
  ]
    .filter(Boolean)
    .join(" ");
}
