import {
  CHECKS,
  END_CARD_SECONDS,
  GRAPHIC_KIND_IDS,
  isFilmedShot,
  planLanguage,
  MAX_CHARACTERS,
  MAX_LINES,
  MAX_SHOTS,
  SHOT_SECONDS,
  styleOf,
  type FilmAspect,
  type FilmCharacter,
  type FilmCheckId,
  type FilmCheckIssue,
  type FilmGraphic,
  type FilmGraphicKind,
  type FilmKind,
  type FilmLine,
  type FilmPlan,
  type FilmShot,
} from "./types";

/**
 * The shot list, cleaned up whether it came from the AI or from a person editing it: short ids that never repeat,
 * text trimmed to a sane length, shot lengths in range, and a shot's cast, place and speakers only naming characters
 * that exist.
 */

const KINDS: FilmCharacter["kind"][] = ["character", "person", "product", "place"];
const ASSET_ID = /^[A-Za-z0-9_-]{4,40}$/;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
/** a description too long to keep ends at its last whole sentence that fits (or its last whole word), never mid-word */
export function cleanText(v: unknown, max: number): string {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (end >= max / 2) return cut.slice(0, end + 1);
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : s.slice(0, max)).replace(/[\s,;:]+$/, "");
}
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);

/**
 * `kind`: in a film with a single place, a shot without one happens there (a short film stays in one place); a
 * picture without a place has none (each picture of a set can be somewhere else).
 */
export function normalizePlan(raw: unknown, kind: FilmKind = "film"): FilmPlan {
  const r = (raw ?? {}) as { characters?: unknown[]; shots?: unknown[]; endCard?: unknown; note?: unknown; language?: unknown };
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
    characters.push({ id, name, kind, look: cleanText(o.look, 600), voice: kind === "place" ? "" : clean(o.voice, 200) });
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
    const action = cleanText(o.action, 800);
    if (!action) continue;
    const title = clean(o.title, 80) || action.split(/[.,;]/)[0].slice(0, 60);
    const seconds = Number(o.seconds);
    const narration = cleanText(o.narration, 600);
    // a shot showing one of the brand's app screens: a still, so nobody is in it, nowhere, and nobody speaks
    const screen = kind === "film" && typeof o.screen === "string" && ASSET_ID.test(o.screen) ? o.screen : "";
    const words = kind === "film" ? clean(o.onScreen, MAX_ON_SCREEN) : "";
    // a graphic shot (the app's own animation of words and numbers): nobody in it either; the graphic is its words
    const graphic = kind === "film" && !screen ? normalizeGraphic(o.graphic, words) : undefined;
    const still = !!screen || !!graphic;
    const onScreen = graphic ? "" : words;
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
    const cast = still ? [] : [...new Set([...named.filter((id) => !isPlace(id)), ...dialogue.map((d) => d.speaker)])];
    shots.push({
      id: uniqueId(typeof o.id === "string" && o.id ? o.id : `shot-${shots.length + 1}`, "shot"),
      title,
      action,
      camera: graphic ? "" : clean(o.camera, 200),
      narration,
      dialogue: still ? [] : dialogue,
      // a graphic keeps its place: the phone is shown close up in front of it (blurred), as someone's phone there
      place: screen ? "" : (place ?? ""),
      continuity: still ? "" : cleanText(o.continuity, 500),
      // a filmed shot lasts as long as its voice-over: a shorter clip would freeze on its last picture until the voice
      // ends (an app screen or a graphic is a still picture at its end anyway)
      seconds: Math.min(
        SHOT_SECONDS.max,
        Math.max(Number.isFinite(seconds) ? Math.round(Math.max(SHOT_SECONDS.min, seconds)) : SHOT_SECONDS.default, kind === "film" ? narrationSeconds(narration) : 0),
      ),
      cast,
      ...(onScreen ? { onScreen } : {}),
      ...(screen ? { screen } : {}),
      ...(graphic ? { graphic } : {}),
    });
  }
  // the words the app adds itself (a video's only: pictures write their words into the picture)
  const endCard = kind === "film" ? clean(r.endCard, MAX_ON_SCREEN) : "";
  const note = kind === "film" ? clean(r.note, 60) : "";
  const language = clean(r.language, 30);
  return { characters, shots, ...(endCard ? { endCard } : {}), ...(note ? { note } : {}), ...(language && !/^english$/i.test(language) ? { language } : {}) };
}

/** the app's free voice reads about 2.1 words a second (measured on finished films); ElevenLabs a little faster */
export const SPOKEN_WORDS_PER_SECOND = 2.2;
/** the moment before and after a shot's voice-over (timeline.ts VOICE_LEAD + VOICE_TAIL) */
const VOICE_PAD = 0.7;

/** the words a whole number is read as: 499 "four hundred ninety-nine" 3, 2,000 "two thousand" 2, 12,999 5 */
function numberWords(n: number): number {
  if (!n) return 1;
  let words = 0;
  for (let group = 0; n > 0; group++, n = Math.floor(n / 1000)) {
    const g = n % 1000;
    if (g) words += (g >= 100 ? 2 : 0) + (g % 100 ? 1 : 0) + (group ? 1 : 0);
  }
  return words;
}

/**
 * How many words a voice-over is read as: a number as the words it's read as, with its currency or symbol ("₹499" is
 * four: "four hundred ninety-nine rupees"; "2X" two; "2.5" three), so a line with prices isn't taken for a short one.
 */
export function spokenWords(text: string): number {
  let n = 0;
  for (const token of text.trim().split(/[\s\-–—/]+/)) {
    const m = token.match(/^(\D*?)(\d[\d,]*)(?:\.(\d+))?(.*)$/);
    if (!m) {
      if (/[\p{L}\p{N}]/u.test(token)) n++;
      continue;
    }
    const [, before, whole, decimals, after] = m;
    n += numberWords(Number(whole.replace(/,/g, ""))) + (decimals ? 1 + decimals.length : 0);
    // a currency or a word before it ("₹", "Rs."), a symbol or a word joined after it ("%", "X", "pts")
    if (/[^\s\p{P}]/u.test(before)) n++;
    if (/[\p{L}%]/u.test(after)) n++;
  }
  return n;
}

/** about how long a voice-over makes its shot, with the moment before and after it (0: none) */
export function voiceSeconds(text: string): number {
  const words = spokenWords(text);
  return words ? words / SPOKEN_WORDS_PER_SECOND + VOICE_PAD : 0;
}

/** a shot's length in whole seconds that fits its voice-over (0: none) */
export function narrationSeconds(text: string): number {
  const v = voiceSeconds(text);
  return v ? Math.ceil(v - 1e-9) : 0;
}

/** the most characters of a shot's on-screen words or the end screen's line */
export const MAX_ON_SCREEN = 70;

/** the most characters of a graphic's big words, its smaller line, and each of its numbers or prices */
export const GRAPHIC_MAX = { words: 48, sub: 70, number: 16 };
const hasDigit = (s: string) => /\d/.test(s);

/**
 * A graphic shot's graphic, cleaned up (undefined: not a graphic). A counter or a price drop without the number it
 * lands on has nothing to animate: its words become a headline instead. `onScreen`: the shot's on-screen words, used
 * as the graphic's words when it has none.
 */
export function normalizeGraphic(v: unknown, onScreen = ""): FilmGraphic | undefined {
  const o = (v ?? {}) as Record<string, unknown>;
  if (!GRAPHIC_KIND_IDS.includes(o.kind as FilmGraphicKind)) return undefined;
  const kind = o.kind as FilmGraphicKind;
  const words = clean(o.words, GRAPHIC_MAX.words) || clean(onScreen, GRAPHIC_MAX.words);
  const sub = clean(o.sub, GRAPHIC_MAX.sub);
  const from = clean(o.from, GRAPHIC_MAX.number);
  const to = clean(o.to, GRAPHIC_MAX.number);
  const withSub = (g: FilmGraphic): FilmGraphic => (sub ? { ...g, sub } : g);
  if (kind === "counter" || kind === "price") {
    if (!hasDigit(to)) return words ? withSub({ kind: "headline", words }) : undefined;
    // a price with no old price: just the price, as a headline with what it's for beneath
    if (kind === "price" && !hasDigit(from)) return { kind: "headline", words: to, ...(words || sub ? { sub: clean(words || sub, GRAPHIC_MAX.sub) } : {}) };
    return withSub({ kind, words, ...(hasDigit(from) ? { from } : {}), to });
  }
  return words ? withSub({ kind, words }) : undefined;
}

/** the shot before `shotId` when it happens in the same place (its picture is the next one's continuity reference) */
export function previousInPlace(plan: FilmPlan, shotId: string): FilmShot | null {
  // an app screen or a graphic shown in between doesn't break the scene: the shot continues from the filmed one before it
  let i = plan.shots.findIndex((s) => s.id === shotId);
  if (i < 0) return null;
  const here = plan.shots[i];
  while (i > 0 && !isFilmedShot(plan.shots[i - 1])) i--;
  const prev = i > 0 ? plan.shots[i - 1] : null;
  return prev && prev.place && prev.place === here.place ? prev : null;
}

/**
 * The order to make shots' frames in: shots that follow each other in the same place form a chain, made one after
 * the other (each continues from the one before); separate chains are made at the same time.
 */
export function frameChains(plan: FilmPlan, targets: string[]): string[][] {
  const want = new Set(targets);
  const chains: string[][] = [];
  let chain: string[] | null = null;
  for (const s of plan.shots) {
    // a graphic's picture is made on its own; neither it nor an app screen breaks the scene around it
    if (!isFilmedShot(s)) {
      if (want.has(s.id)) chains.push([s.id]);
      continue;
    }
    if (!want.has(s.id)) {
      chain = null;
      continue;
    }
    if (chain && previousInPlace(plan, s.id)?.id === chain[chain.length - 1]) chain.push(s.id);
    else chains.push((chain = [s.id]));
  }
  return chains;
}

/** only Latin letters, digits and punctuation: what the app's own (English) voice can read */
export const latinOnly = (text: string) => /^[\p{Script=Latin}\p{N}\p{P}\p{S}\p{Z}\s]*$/u.test(text);

/** the narration needs a voice that speaks more than English: another language, or letters English doesn't use */
export const needsOtherVoice = (plan: FilmPlan) => planLanguage(plan).toLowerCase() !== "english" || plan.shots.some((s) => !latinOnly(s.narration));

/** the film's length if every shot plays for its own length */
/**
 * About how long the finished film is, the length the director fits to what was asked: each shot as long as its
 * voice-over needs (the film waits for the voice), and the end screen.
 */
export function planSeconds(plan: FilmPlan | null): number {
  const shots = (plan?.shots ?? []).reduce((t, s) => t + Math.max(s.seconds, s.dialogue.length ? 0 : voiceSeconds(s.narration)), 0);
  return Math.round(shots + (plan?.endCard ? END_CARD_SECONDS : 0));
}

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

// ───────────── the checker (lib/film/check.ts) ─────────────

/** the shot as the checker reads it: what happens, who and what is in it, where, what carries over */
export function checkBrief(plan: FilmPlan, shot: FilmShot): string {
  const n = plan.shots.findIndex((s) => s.id === shot.id) + 1;
  const place = placeOf(shot, plan.characters);
  const cast = shot.cast.map((id) => plan.characters.find((c) => c.id === id)).filter((c): c is FilmCharacter => !!c && c.kind !== "place");
  return [
    `Shot ${n} of ${plan.shots.length}${shot.title ? `: ${shot.title}` : ""} (${shot.seconds} s).`,
    `What happens: ${sentence(shot.action)}`,
    shot.camera ? `Camera: ${sentence(shot.camera)}` : "",
    place ? `Place: ${place.name}: ${sentence(place.look || place.name)}` : "",
    cast.length ? `In the shot: ${cast.map((c) => `${c.name} (${c.kind}): ${c.look || c.kind}`).join("; ")}.` : "Nobody is named in the shot.",
    shot.continuity ? `Continuity from the shot before: ${sentence(shot.continuity)}` : "",
    shot.dialogue.length ? `Spoken on screen: ${dialogueText(shot, plan.characters)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The moments of a clip the checker looks at, in groups of four a quarter of a second apart (each group becomes one
 * picture, a 2 × 2 grid): a whole second per picture, so a card that vanishes for half a second is seen, at the cost of
 * one picture a second. A clip over 12 seconds: 12 groups spread evenly. Every moment is inside the clip.
 */
export function checkMoments(seconds: number | null): number[][] {
  const len = seconds && seconds > 0 ? seconds : 4;
  const last = Math.max(0.1, len - 0.15);
  const count = Math.max(1, Math.min(12, Math.ceil(len - 0.2)));
  const step = count > 1 ? (last - 0.1 - 0.75) / (count - 1) : 0;
  const r = (t: number) => Math.round(Math.min(last, t) * 100) / 100;
  return Array.from({ length: count }, (_, g) => {
    const start = 0.1 + g * step;
    return [0, 0.25, 0.5, 0.75].map((d) => r(start + d));
  });
}

/** the checker's answer as a verdict: every failed check with its reason, and what a corrected version must show */
export function checkVerdict(answer: Record<string, unknown>, ids: FilmCheckId[]): { status: "passed" | "failed"; issues: FilmCheckIssue[]; fix: string | null } {
  const issues: FilmCheckIssue[] = [];
  for (const id of ids) {
    const v = answer[id] as { ok?: unknown; reason?: unknown } | undefined;
    if (v?.ok !== false) continue;
    const reason = typeof v.reason === "string" ? v.reason.trim() : "";
    issues.push({ check: id, note: (reason || `Failed the ${CHECKS[id].toLowerCase()} check.`).slice(0, 200) });
  }
  if (!issues.length) return { status: "passed", issues, fix: null };
  const fix = typeof answer.fix === "string" ? answer.fix.trim().slice(0, 400) : "";
  return { status: "failed", issues, fix: fix || null };
}
