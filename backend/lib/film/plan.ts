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
  type FilmProp,
  type FilmReady,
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

// ───────────── sounds ─────────────
// A video's sound is the app's choice alone (SILENT_SHOT_SOUND, or the dialogue): Google's audio filter throws Veo's
// video away when it dislikes the sound, and room sounds, clinks, rustling and birdsong were all blocked. The director is
// told not to write sounds; anything that slips into a shot's action, camera, continuity or a look is taken out here.

const SOUND_ADJ = String.raw`(?:(?:soft|faint|gentle|quiet|light|low|distant|steady|subtle|small|audible|muffled|background|ambient|occasional|constant|rhythmic|crisp|pleasant|calm|relaxing|slow|cheerful|upbeat)\s+)*`;
const SOUND_NOUN = String.raw`(?:sounds?|noises?|hum(?:ming)?|buzz(?:ing)?|whirr?(?:ing)?|chirp(?:s|ing)?|birdsong|clinks?|clinking|rustl(?:e|es|ing)|ticking|chimes?|creaks?|thuds?|murmurs?|chatter|room tone|ambience|music(?!\s+(?:app|apps|player|store|shop|system|video|videos|lesson|lessons|class|teacher|festival|stand|sheet|box|room|studio|stream|streaming|subscription|band|school|channel|playlist|library))|melody|soundtrack)`;
/** a sentence that is only about sound: "Sound: …", "Soft music plays.", "We hear …", "Birds chirp outside." */
const SOUND_SENTENCE = new RegExp(
  [
    String.raw`^(?:sound|sounds|audio|sfx|music|soundtrack|ambience|ambient sound|background sound|background music|room tone)\s*[:\-–—]`,
    String.raw`^(?:the|a|an)?\s*${SOUND_ADJ}${SOUND_NOUN}\b(?:\s+of\s+[^,.;!?]+?)?\s+(?:\w+ly\s+)?(?:plays?|fills?|hums?|echo(?:es)?|rises?|fades?|drifts?|comes?|continues?|starts?|begins?|carries|accompan\w*|is heard|can be heard)\b`,
    String.raw`\b(?:we hear|you hear|is heard|are heard|can be heard)\b`,
    String.raw`^(?:birds?|traffic|rain|wind|the wind|a clock|the clock)\b[^.!?]*\b(?:chirp|sing|tweet|tick|patter|howl|hum)\w*`,
  ].join("|"),
  "i",
);
/** a sound leading a sentence that goes on with an action: "Soft music plays as she opens the box." keeps "She opens the box." */
const SOUND_LEAD = new RegExp(
  String.raw`^(?:the|a|an)?\s*${SOUND_ADJ}${SOUND_NOUN}\b(?:\s+of\s+[^,.;!?]+?)?\s+(?:\w+ly\s+)?(?:plays?|fills?|hums?|echo(?:es)?|rises?|fades?|drifts?|comes?|continues?|starts?|begins?|carries)\b[^,.;!?]*?\s+(?:as|while|when)\s+`,
  "i",
);
/** a sound added to an action: "… with a soft clink", "… to the hum of the AC", "… as birds chirp outside" */
const SOUND_CLAUSE = new RegExp(
  [
    String.raw`\s*,?\s*\b(?:with|to|amid|over|under)\s+(?:the|a|an)?\s*${SOUND_ADJ}${SOUND_NOUN}\b(?:\s+of\s+[^,.;!?]+)?`,
    String.raw`\s*,?\s*\bas\s+(?:the\s+)?(?:birds?|traffic|rain|wind|music|a clock|clock)\b[^,.;!?]*?\b(?:chirp|sing|tweet|tick|patter|howl|hum|play)\w*[^,.;!?]*`,
  ].join("|"),
  "gi",
);

/** `text` without any description of sound (the rest stays word for word; all of it stays if nothing else is left) */
export function withoutSounds(text: string): string {
  if (!text) return text;
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => {
      const rest = s.trim().replace(SOUND_LEAD, "");
      return rest === s.trim() ? s : rest.charAt(0).toUpperCase() + rest.slice(1);
    })
    .filter((s) => !SOUND_SENTENCE.test(s.trim()))
    .map((s) => s.replace(SOUND_CLAUSE, "").replace(/\s+([.,;!?])/g, "$1"))
    .join(" ")
    .trim();
  return kept || text;
}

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
    const layout = kind === "place" ? cleanText(o.layout, 600) : "";
    const layoutFrom = layout ? clean(o.layoutFrom, 40) : "";
    characters.push({ id, name, kind, look: withoutSounds(cleanText(o.look, 600)), voice: kind === "place" ? "" : clean(o.voice, 200), ...(layout ? { layout } : {}), ...(layoutFrom ? { layoutFrom } : {}) });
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
    const action = withoutSounds(cleanText(o.action, 800));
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
    // people talk on screen here, so no voice-over plays over them (one added later never matches their lips): a
    // narrator's words in a shot with lines are said on screen by whoever speaks last, like the rest
    if (still) dialogue.length = 0;
    if (dialogue.length && narration && dialogue.length < MAX_LINES) dialogue.push({ speaker: dialogue[dialogue.length - 1].speaker, line: clean(narration, 200) });
    const voiceOver = dialogue.length ? "" : narration;
    // whoever speaks is in the shot
    const cast = still ? [] : [...new Set([...named.filter((id) => !isPlace(id)), ...dialogue.map((d) => d.speaker)])];
    // each person's things: people and characters only (a product is in the cast itself), once each; and the shot's
    // place for the things on its tables and shelves that are nobody's own, last
    const props: FilmProp[] = [];
    let shared: FilmProp | null = null;
    for (const x of still || !Array.isArray(o.props) ? [] : o.props) {
      const p = (x ?? {}) as Record<string, unknown>;
      const who = find(p.who);
      const things = clean(p.things, 200);
      const c = characters.find((ch) => ch.id === who);
      if (!who || !things || !c) continue;
      if (c.kind === "place") {
        if (who === place && !shared) shared = { who, things };
        continue;
      }
      if ((c.kind !== "person" && c.kind !== "character") || props.some((q) => q.who === who)) continue;
      props.push({ who, things });
    }
    props.splice(MAX_CHARACTERS);
    if (shared) props.push(shared);
    shots.push({
      id: uniqueId(typeof o.id === "string" && o.id ? o.id : `shot-${shots.length + 1}`, "shot"),
      title,
      action,
      camera: graphic ? "" : withoutSounds(clean(o.camera, 200)),
      narration: voiceOver,
      dialogue,
      // a graphic keeps its place: the phone is shown close up in front of it (blurred), as someone's phone there
      place: screen ? "" : (place ?? ""),
      continuity: still ? "" : withoutSounds(cleanText(o.continuity, 500)),
      // a filmed shot lasts as long as its voice-over: a shorter clip would freeze on its last picture until the voice
      // ends (an app screen or a graphic is a still picture at its end anyway)
      seconds: Math.min(
        SHOT_SECONDS.max,
        Math.max(Number.isFinite(seconds) ? Math.round(Math.max(SHOT_SECONDS.min, seconds)) : SHOT_SECONDS.default, kind === "film" ? narrationSeconds(voiceOver) : 0),
      ),
      // whoever has things of their own listed is seen in the shot (one entry for every person seen), so their picture
      // is sent too: someone a change adds, e.g. "Karan waves at the door", looks as they do in the other shots
      cast: [...new Set([...cast, ...props.filter((p) => p !== shared).map((p) => p.who)])],
      ...(onScreen ? { onScreen } : {}),
      ...(screen ? { screen } : {}),
      ...(graphic ? { graphic } : {}),
      ...(props.length ? { props } : {}),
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
 * The first shot of the scene `shotId` is in: going back through the shots before it in the same place (null when it
 * is the first itself). Its picture shows every later shot of the scene how the place is laid out.
 */
export function firstInPlace(plan: FilmPlan, shotId: string): FilmShot | null {
  let first: FilmShot | null = null;
  const seen = new Set<string>();
  for (let s = previousInPlace(plan, shotId); s && !seen.has(s.id); s = previousInPlace(plan, s.id)) {
    seen.add(s.id);
    first = s;
  }
  return first;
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

/**
 * One thing a person has: what it is, how many (null: not counted, e.g. "printed papers"), and where it starts ("in
 * his right hand"; counted wherever the action puts it: a phone laid on the desk is still his phone).
 */
export interface PropThing {
  thing: string;
  count: number | null;
  where?: string;
  /**
   * the container it starts in or on ("box" for "1 box with 1 card inside"): hidden there, or taken out by the action,
   * so it may be seen fewer times than listed, never more
   */
  inside?: string;
}

/** the name the checker gives the things in a shot that are nobody's own (FilmProp.who: the shot's place) */
export const SHARED_THINGS = "Shared things";

const WHERE = /\s+((?:in|on|at|beside|under|by|near|next to|held in|tucked under|against)\s+(?:his|her|their|the|a|an)\b.*)$/i;
const placed = (t: PropThing): PropThing => {
  const m = t.thing.match(WHERE);
  return m && m.index ? { ...t, thing: t.thing.slice(0, m.index).trim(), where: m[1].trim() } : t;
};

const COUNT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, single: 1, two: 2, pair: 2, three: 3, four: 4, five: 5, six: 6 };
const COUNT = String.raw`(\d+|a|an|one|single|two|pair|three|four|five|six)`;
const countOf = (word: string) => (/^\d+$/.test(word) ? Number(word) : COUNT_WORDS[word.toLowerCase()]);
const COUNTED = new RegExp(String.raw`^${COUNT}\s+(?:of\s+)?(.+)$`, "i");
/** a container and what starts in or on it: "box with 1 card inside", "tray holding 4 paper cups" ("with" needs "inside") */
const contentsRe = (count: string) =>
  new RegExp(String.raw`^(.+?)\s+(?:with\s+${count}\s+(.+?)\s+(?:inside|in it|on it)|(?:holding|containing|filled with)\s+${count}\s+(.+?))$`, "i");
// a number says contents ("gift box with a gold ribbon with 1 card inside": the ribbon is the box's)
const CONTENTS = [contentsRe(String.raw`(\d+)`), contentsRe(COUNT)];
const contentsOf = (text: string) => CONTENTS.reduce<RegExpMatchArray | null>((m, re) => m ?? text.match(re), null);
/** "box with 1 pair of headphones" … "1 card inside": one container whose contents were cut at the "and" */
const OPENS = new RegExp(String.raw`\bwith\s+${COUNT}\s`, "i");
const CLOSES = /\s(?:inside|in it|on it)(?:\s+(?:in|on|at|beside|under|by|near|next to)\s+(?:his|her|their|the|a|an)\b.*)?$/i;
const NO_THINGS = /^\s*(nothing( else)?|none|empty[- ]hand(s|ed)?|(his |her |their |both )?hands (are )?(empty|free)|no things?)\s*\.?$/i;

/**
 * A person's things as a list: "1 laptop, a phone in his right hand and two pens" → laptop 1, phone in his right
 * hand 1, pens 2. "empty hands" or "nothing" → none, also after a thing: "1 box on the table, empty hands" → box 1.
 * A container's contents are things of their own: "1 box with 1 card inside" → box 1, card 1 (inside the box), also
 * more than one: "1 box with 1 pair of headphones and 1 card inside" → box 1, headphones 1 and card 1 inside it.
 */
export function propThings(things: string): PropThing[] {
  if (NO_THINGS.test(things)) return [];
  const parts = things
    .split(/\s*(?:,|;|\band\b(?![^(]*\)))\s*/i)
    .map((part) => part.trim().replace(/\.$/, ""))
    .filter((part) => part && !NO_THINGS.test(part));
  const joined: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let end = -1;
    if (OPENS.test(parts[i]) && !CLOSES.test(parts[i]))
      for (let j = i + 1; j < parts.length && j <= i + 4; j++) {
        if (OPENS.test(parts[j]) || !COUNTED.test(parts[j])) break; // another container, or not a counted thing
        if (CLOSES.test(parts[j])) { end = j; break; }
      }
    joined.push(end > 0 ? parts.slice(i, end + 1).join(" and ") : parts[i]);
    if (end > 0) i = end;
  }
  const counted = (part: string, inside?: string): PropThing => {
    const m = part.match(COUNTED);
    return { ...(m ? { thing: m[2].trim(), count: countOf(m[1]) } : { thing: part.trim(), count: null }), ...(inside ? { inside } : {}) };
  };
  return joined.flatMap((part) => {
    const whole = counted(part);
    // what's inside comes last ("box on the table with 8 cards inside") or before where it is ("box with 1 card
    // inside on the table")
    const last = contentsOf(whole.thing);
    const t = placed(last ? { ...whole, thing: last[1].trim() } : whole);
    const c = last ?? contentsOf(t.thing);
    if (!c) return [t];
    const container = last ? t : { ...t, thing: c[1].trim() };
    const inside = `${c[2] ?? c[4]} ${c[3] ?? c[5]}`.split(/\s*(?:,|\band\b)\s*/i).filter(Boolean);
    return [container, ...inside.map((s) => counted(s, container.thing))];
  });
}

/** "1 card inside the box", as the checker writes a thing back */
const thingText = (t: PropThing) => `${t.count ?? ""} ${t.thing}${t.inside ? ` inside the ${t.inside}` : ""}`.trim();

/**
 * The people of a shot who have their things listed, with the list, then the things that are nobody's own: "Rohan: 1
 * laptop, 1 phone; Nisha: printed papers; on the tables and shelves, nobody's own: 1 plain brown box on the table"
 */
export function propsText(shot: FilmShot, characters: FilmCharacter[]): string {
  return (shot.props ?? [])
    .map((p) => {
      const c = characters.find((x) => x.id === p.who);
      if (!c) return "";
      return c.kind === "place" ? `on the tables and shelves, nobody's own: ${p.things}` : `${c.name}: ${p.things}`;
    })
    .filter(Boolean)
    .join("; ");
}

const placeOf = (shot: FilmShot, characters: FilmCharacter[]) => characters.find((c) => c.id === shot.place && c.kind === "place");

/** a place's floor plan, said the same way in every picture made there */
const layoutLine = (place: FilmCharacter | undefined) =>
  place?.layout ? `Layout of ${place.name}, the same in every shot here: ${sentence(place.layout)} Every desk, table and seat is in that place, and each person is at their own.` : "";

/**
 * A shot's first frame. `refs`: the ids of the characters and the place whose pictures are sent with it, in order
 * (image 1 is the first id). Then, when sent, one of: the part of the scene's first frame this shot shows (`base`: the
 * picture to redraw with the people changed, so the room and furniture can't move; lib/film/framing.ts) or the whole
 * scene's first frame (`first`: how the place is laid out, the room and who is where); then the previous shot's frame
 * (`previous`: to continue from).
 */
export function framePrompt(
  style: string,
  aspect: FilmAspect,
  shot: FilmShot,
  characters: FilmCharacter[],
  refs: string[],
  scene: { base?: boolean; first?: boolean; previous?: boolean } = {},
): string {
  const cast = castLines(shot, characters, refs);
  const place = placeOf(shot, characters);
  const p = place ? refs.indexOf(place.id) : -1;
  const baseRef = scene.base ? refs.length + 1 : 0;
  const firstRef = scene.first && !scene.base ? refs.length + 1 : 0;
  const previousRef = scene.previous ? refs.length + 1 + (baseRef || firstRef ? 1 : 0) : 0;
  return [
    `A single ${aspect === "9:16" ? "vertical (9:16)" : "widescreen (16:9)"} film frame: the first moment of this shot, just as the action begins.`,
    sentence(shot.action),
    shot.camera ? `Camera: ${sentence(shot.camera)}` : "",
    place ? `Place: ${place.name}${p >= 0 ? ` (reference image ${p + 1})` : ""}: ${sentence(place.look || place.name)}` : "",
    layoutLine(place),
    cast ? `In the shot: ${sentence(cast)}` : "",
    propsText(shot, characters) ? `What each person has, in their hands and on their own desk or table, exactly these and the same number: ${sentence(propsText(shot, characters))}` : "",
    shot.continuity ? `Continuity: ${sentence(shot.continuity)}` : "",
    baseRef
      ? `Reference image ${baseRef} is this shot's view, cut from the first shot of this scene: make exactly this view as a sharp, detailed film frame. Keep everything in it where it is: the room, every desk, table, chair, screen and plant, the windows, the light, and the camera's angle and distance. Change only the people, as described here: where each one stands or sits and what they do; move or remove anyone this shot doesn't put in this view, and add who it does. If the written layout and this picture differ, the picture is right.`
      : "",
    firstRef
      ? `Reference image ${firstRef} is the first shot of this scene: the room is laid out exactly as there, with the same desks, tables and seats in the same places and each person at the same desk or spot. Only the camera's position and framing change. If the written layout and this picture differ, the picture is right.`
      : "",
    previousRef
      ? baseRef
        ? `This shot follows the previous shot (reference image ${previousRef}): the same clothes and props, and everyone stays where they were unless this shot moves them. The room and furniture are as in reference image ${baseRef}.`
        : `This shot follows the previous shot (reference image ${previousRef}): the same place, furniture where it was, light, time of day, clothes and props; everything and everyone stays where they were unless this shot moves them. Only the framing and the action change.`
      : "",
    refs.length ? "Keep every character, product and place exactly as in its reference image: same face, body, clothes, colours, proportions, room and furniture." : "",
    sentence(styleOf(style).prompt),
    NO_TEXT,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * A change to a picture that was made (the person's words, or what the checker found it must show): reference image 1
 * is that picture, edited instead of drawn again, so everything the change doesn't touch stays as it is (redrawing
 * from the description moves the people, the door and the furniture). `refs`: the ids of the characters whose pictures
 * follow it (reference image 2 is the first), for anyone the change adds or alters. `words`: a picture of a set that
 * shows words in quotes keeps them. `match`: another shot's picture is sent second, to copy what the change names from
 * ("shot 1": "the same door as shot 1"); words alone gave a new door each time (3 of 3); the characters' come after it.
 */
export function editPrompt(shot: FilmShot, characters: FilmCharacter[], refs: string[], change: string, opts: { words?: boolean; match?: string } = {}): string {
  const first = opts.match ? 3 : 2;
  const people = refs
    .map((id, i) => {
      const c = characters.find((x) => x.id === id);
      return c && c.kind !== "place" ? `${c.name} (reference image ${i + first}): ${c.look || c.kind}` : "";
    })
    .filter(Boolean)
    .join("; ");
  const props = propsText(shot, characters);
  return [
    `Edit reference image 1. The change: ${sentence(change)}`,
    opts.match
      ? `Reference image 2 is the picture of ${opts.match}, the same place at another moment: whatever the change names (a door, furniture, a shelf, the walls, the background) must look exactly as it does there, the same design, colours, details and the things on and around it, in the same spot in the room, seen from reference image 1's camera. Take nothing else from reference image 2: its people, their poses and its camera stay out.`
      : "",
    "Keep everything else exactly as it is in reference image 1: the same room, furniture, doors, walls and light; the same people in the same places and poses, with the same faces, hair and clothes; the same objects where they are; the same camera angle, distance and framing. Change only what the change asks for; if something it moves or removes isn't in reference image 1, leave that part of the picture as it is.",
    people ? `How they look, for anyone or anything the change adds or alters: ${sentence(people)}` : "",
    props ? `After the change, what each person has, exactly these and the same number: ${sentence(props)}` : "",
    opts.words ? "Keep any words already in reference image 1 exactly as they are, unless the change is about them; no other text, logos or watermarks." : NO_TEXT,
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
    layoutLine(place),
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

/**
 * Who is in a clip, by name, and that each is there once: video models add people (in a wide office shot, a second
 * Omar sat down at the central table while the first stayed at his desk).
 */
export function headcountLine(shot: FilmShot, characters: FilmCharacter[]): string {
  const people = [
    ...characters.filter((c) => shot.cast.includes(c.id) && (c.kind === "person" || c.kind === "character")),
    ...backgroundPeople({ characters } as FilmPlan, shot),
  ].map((c) => c.name);
  if (!people.length) return "";
  const list = people.length === 1 ? people[0] : `${people.slice(0, -1).join(", ")} and ${people[people.length - 1]}`;
  return `Exactly ${people.length === 1 ? "one person is" : `${people.length} people are`} in this shot: ${list}, each one only once, as in the first frame. Nobody else walks in or appears, and nobody appears twice.`;
}

/**
 * What a shot without dialogue asks Veo to hear. Veo always makes a soundtrack (kie.ai can't turn it off), and since
 * mid-December 2026 Google's audio filter has blocked most silent shots ("Audio generation failed": no video, nothing
 * charged). On a shot blocked 13 times in a row, room sounds (the cup, clothing), birdsong and no sound line at all were
 * blocked and this passed; Google staff also named an ambient room-tone line as a trigger. The film never plays it
 * (lib/film/export.ts): Veo sometimes adds talking anyway, in a language it picks.
 *
 * Who talks: "nobody speaks" alone didn't stop Veo making someone talk (in Kannada, unasked), so the line says what to
 * see: mouths closed. It doesn't mention the narrator, which tells Veo nothing it can show.
 */
export const SILENT_SHOT_SOUND = "Sound: soft, slow solo piano music.";
export const SILENT_SHOT_MOUTHS = "Nobody talks: everyone keeps their mouth closed from start to end, with no speaking, whispering or moving lips.";

/** a shot's clip, made from its first frame; `language`: the plan's, which its lines are spoken in */
export function clipPrompt(style: string, shot: FilmShot, characters: FilmCharacter[], language = "English"): string {
  const cast = castLines(shot, characters, []);
  const place = placeOf(shot, characters);
  const products = shot.cast.map((id) => characters.find((c) => c.id === id)).filter((c): c is FilmCharacter => c?.kind === "product");
  return [
    sentence(withoutSounds(shot.action)),
    shot.camera ? `Camera: ${sentence(withoutSounds(shot.camera))}` : "",
    place
      ? `Place: ${place.name}: ${sentence(withoutSounds(place.look) || place.name)} It stays this same place from start to end: one continuous shot, no cuts, the background, furniture and light don't change.`
      : "One continuous shot, no cuts; the background and light stay as in the first frame.",
    cast ? `Characters: ${sentence(cast)}` : "",
    propsText(shot, characters)
      ? `What each person has, as in the first frame: ${sentence(propsText(shot, characters))} Each thing stays the same and the same number from start to end: nothing is added, taken away or multiplied, and each person uses only their own things${shot.props?.some((p) => characters.find((c) => c.id === p.who)?.kind === "place") ? " and the shared ones" : ""}; what is inside a box, bag or tray stays there until the action takes it out.`
      : "",
    shot.continuity ? `Continuity: ${sentence(withoutSounds(shot.continuity))}` : "",
    ...products.map((c) => `The ${c.name} keeps exactly the same shape, size, colours and material from start to end.`),
    "Smooth, natural, physically correct motion: every step is shown, nothing appears or changes by itself; characters keep the same look throughout.",
    headcountLine(shot, characters),
    "Everyone, in front or far in the background, uses only what is in front of them: someone with only papers or a notebook reads, writes or turns pages and never types or mimes a laptop; a person without a phone never holds one up; anyone not in the action keeps to a small, calm, believable task with what is on their own desk.",
    shot.dialogue.length
      ? `Dialogue, spoken aloud on screen in ${language} in this order, with lips moving in sync; nobody says anything else: ${dialogueText(shot, characters)}`
      : `${SILENT_SHOT_SOUND} ${SILENT_SHOT_MOUTHS}`,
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
  const background = backgroundPeople(plan, shot);
  return [
    `Shot ${n} of ${plan.shots.length}${shot.title ? `: ${shot.title}` : ""} (${shot.seconds} s).`,
    `What happens: ${sentence(shot.action)}`,
    shot.camera ? `Camera: ${sentence(shot.camera)}` : "",
    place ? `Place: ${place.name}: ${sentence(place.look || place.name)}` : "",
    place?.layout ? `Layout of ${place.name} (who sits or stands where): ${sentence(place.layout)}` : "",
    cast.length ? `In the shot: ${cast.map((c) => `${c.name} (${c.kind}): ${c.look || c.kind}`).join("; ")}.` : "Nobody is named in the shot.",
    propsText(shot, plan.characters) ? `What each person has at the first moment (in their hands and on their own desk or table): ${sentence(propsText(shot, plan.characters))}` : "",
    background.length ? `May also be seen in the background, at their own spot from the layout (not extra people): ${background.map((c) => c.name).join(", ")}.` : "",
    shot.continuity ? `Continuity from the shot before: ${sentence(shot.continuity)}` : "",
    shot.dialogue.length ? `Spoken on screen: ${dialogueText(shot, plan.characters)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * After the director rewrote the plan: a place whose floor plan it left word for word stays matched to its picture
 * (`layoutFrom`, lib/film/framing.ts), so it isn't matched again. Changes `after` in place.
 */
export function keepLayoutMatch(before: FilmPlan, after: FilmPlan): void {
  for (const c of after.characters) {
    if (c.kind !== "place" || !c.layout) continue;
    const old = before.characters.find((o) => o.id === c.id && o.kind === "place");
    if (old?.layoutFrom && old.layout === c.layout) c.layoutFrom = old.layoutFrom;
  }
}

/**
 * People who aren't in a shot but have their own spot in its place (the place's layout or the shot's continuity names
 * them): a picture may show them there, in the background.
 */
export function backgroundPeople(plan: FilmPlan, shot: FilmShot): FilmCharacter[] {
  const place = placeOf(shot, plan.characters);
  const text = `${place?.layout ?? ""} ${shot.continuity}`;
  return plan.characters.filter(
    (c) => (c.kind === "person" || c.kind === "character") && !shot.cast.includes(c.id) && new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text),
  );
}

/** a part of a picture with the picture's own shape: left and top edges and size, as fractions of its width and height */
export interface FramingBox {
  left: number;
  top: number;
  size: number;
}

/** the smallest part of the scene's first picture a later shot is cut from (smaller would be too blurry to redraw) */
export const MIN_FRAMING = 0.35;

/**
 * The vision model's answer about where a later shot sits in the scene's first picture, made safe: the box stays
 * inside the picture and isn't smaller than MIN_FRAMING; nearly the whole picture is the whole picture. null when the
 * shot can't be cut from it (it looks at another side of the place) or the answer isn't usable.
 */
export function framingBox(answer: { fits?: unknown; left?: unknown; top?: unknown; size?: unknown }): FramingBox | null {
  if (answer.fits !== true) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
  let size = num(answer.size);
  if (Number.isNaN(size)) return null;
  size = Math.min(1, Math.max(MIN_FRAMING, size));
  if (size >= 0.95) return { left: 0, top: 0, size: 1 };
  const place = (v: unknown) => {
    const n = num(v);
    return Math.round(Math.min(1 - size, Math.max(0, Number.isNaN(n) ? (1 - size) / 2 : n)) * 1000) / 1000;
  };
  return { left: place(answer.left), top: place(answer.top), size: Math.round(size * 1000) / 1000 };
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

/**
 * The moments the checker's second look sees one by one, full size: every half second (a see-through body can last
 * half a second, and in a quarter of a grid the cheap model misses it), at most 24, spread over longer clips.
 */
export function solidMoments(seconds: number | null): number[] {
  const len = seconds && seconds > 0 ? seconds : 4;
  const last = Math.max(0.1, len - 0.15);
  const fit = Math.floor((last - 0.1) / 0.5) + 1;
  const r = (t: number) => Math.round(Math.min(last, t) * 100) / 100;
  if (fit <= 24) return Array.from({ length: fit }, (_, i) => r(0.1 + i * 0.5));
  return Array.from({ length: 24 }, (_, i) => r(0.1 + (i * (last - 0.1)) / 23));
}

/**
 * A person's spot as the props look's close-up: the rectangle the vision model gave (head down to the front edge of
 * their desk, any shape) with a margin, as a box of the picture's own shape, at least MIN_FRAMING, kept inside the
 * picture. null for the whole picture (not found, or nearly all of it). A tight box around the person alone cut off
 * the desk, and a phone put down on it was called gone.
 */
export function spotBox(r: { left: unknown; top: unknown; right: unknown; bottom: unknown }): FramingBox | null {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : NaN);
  const [l, t, rt, b] = [num(r.left), num(r.top), num(r.right), num(r.bottom)];
  if ([l, t, rt, b].some(Number.isNaN) || rt <= l || b <= t) return null;
  const margin = 0.08;
  const size = Math.min(1, Math.max(MIN_FRAMING, rt - l + 2 * margin, b - t + 2 * margin));
  if (size >= 0.95) return null;
  const place = (centre: number) => Math.round(Math.min(1 - size, Math.max(0, centre - size / 2)) * 1000) / 1000;
  return { left: place((l + rt) / 2), top: place((t + b) / 2), size: Math.round(size * 1000) / 1000 };
}

/** one person's things, as the props look's answer gives them for one moment */
export interface PropsMoment {
  /** colour: what the counted ones look like ("teal plastic"), compared here with the listed words (colourClash) */
  things: { thing: string; seen: number; colour?: string }[];
  extra: string;
  mimes: string;
}

/**
 * Colour words and the colour families each belongs to: neighbouring shades share one (cream is white and brown, teal
 * is green and blue), so only colours that are plainly different clash.
 */
const COLOURS: Record<string, string[]> = {
  white: ["white"], ivory: ["white"], cream: ["white", "brown"], "off-white": ["white"], beige: ["brown", "white"],
  black: ["black"], charcoal: ["black", "grey"], grey: ["grey"], gray: ["grey"], silver: ["grey", "white"],
  // colours only: a material says nothing ("teal cardboard" is teal; a cardboard box can be any colour)
  brown: ["brown"], tan: ["brown"], khaki: ["brown", "green"],
  red: ["red"], maroon: ["red", "purple", "brown"], burgundy: ["red", "purple"], crimson: ["red"],
  orange: ["orange"], rust: ["orange", "red", "brown"], amber: ["orange", "yellow"],
  yellow: ["yellow"], gold: ["yellow", "brown"], golden: ["yellow", "brown"], mustard: ["yellow"],
  green: ["green"], olive: ["green", "brown"], lime: ["green"], mint: ["green"], emerald: ["green"], sage: ["green", "grey"],
  teal: ["teal", "green", "blue"], turquoise: ["teal", "blue", "green"], aqua: ["teal", "blue"], cyan: ["teal", "blue"],
  blue: ["blue"], navy: ["blue"], cobalt: ["blue"],
  purple: ["purple"], violet: ["purple"], lilac: ["purple", "pink"], lavender: ["purple", "pink"],
  pink: ["pink"], magenta: ["pink", "purple"], rose: ["pink", "red"],
};
const colourFamilies = (text: string) => new Set((text.toLowerCase().match(/[a-z]+(?:-[a-z]+)?/g) ?? []).flatMap((w) => COLOURS[w] ?? []));

/**
 * A thing's words without its colours, for the model that counts it: "deep teal credit card" → "credit card". Told
 * the colour, the cheap vision model often gave it back as what it saw (a teal box was "brown cardboard" 2 times in 4).
 */
export function withoutColours(thing: string): string {
  const shade = String.raw`(?:(?:deep|light|dark|pale|bright|soft|muted|vivid)\s+)?`;
  const words = Object.keys(COLOURS).join("|");
  const out = thing
    .replace(new RegExp(String.raw`\b${shade}(?:${words})(?:[\s-]+(?:and|&)[\s-]+(?:${words}))?\b`, "gi"), "")
    .replace(/\s+/g, " ")
    .trim();
  return out || thing;
}

/** the listed thing names a colour and what was seen is plainly another: "plain brown cardboard box", seen "teal plastic" */
export function colourClash(listed: string, seen: string): boolean {
  const want = colourFamilies(listed);
  const got = colourFamilies(seen);
  return want.size > 0 && got.size > 0 && ![...got].some((f) => want.has(f));
}

/**
 * The props look's counts as a verdict. `people`: each person's listed things; `answer`: what was seen, per person
 * (by name) and moment; `seconds`: each moment's time (one for a storyboard picture).
 *  - a picture: a listed thing missing, or a counted one there the wrong number of times;
 *  - a video (two moments or more): a thing whose number changes from the first moment, things that weren't there at
 *    the start appearing, or hands miming with something that isn't there, each in at least two moments (one moment
 *    can be a misread). The first moment is the approved storyboard picture's, so it is what the clip must keep.
 * A thing inside a container ("1 box with 1 card inside") is hidden there or taken out by the action: only more of
 * it than listed is a problem. `shared`: the things on the tables and shelves that are nobody's own.
 */
export function propsVerdict(
  people: { name: string; things: PropThing[]; shared?: boolean }[],
  answer: { who: string; moments: PropsMoment[] }[],
  seconds: number[],
): { props: { ok: boolean; reason: string }; fix: string } {
  const key = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");
  const clip = seconds.length > 1;
  const at = (i: number) => `${(seconds[i] ?? 0).toFixed(1)} s`;
  const found: string[] = [];
  for (const person of people) {
    const whose = (t: PropThing) => (person.shared ? `the ${t.thing}` : `${person.name}'s ${t.thing}`);
    const has = (n: number, t: PropThing) => (person.shared ? `there are ${n} × ${t.thing}` : `${person.name} has ${n} × ${t.thing}`);
    const seen = answer.find((a) => key(a.who) === key(person.name));
    const moments = seen?.moments.slice(0, seconds.length) ?? [];
    if (!moments.length) continue;
    const row = (m: PropsMoment, i: number) => m.things.find((x) => key(x.thing) === key(person.things[i].thing)) ?? m.things[i];
    // what was seen in another colour than listed is another thing: the listed one isn't there
    const clash = (m: PropsMoment, i: number) => {
      const r = row(m, i);
      return r?.colour && Number(r.seen) > 0 && colourClash(person.things[i].thing, r.colour) ? r.colour.trim() : "";
    };
    const count = (m: PropsMoment, i: number) => {
      const n = Number(row(m, i)?.seen);
      if (!Number.isFinite(n)) return null;
      return clash(m, i) ? 0 : Math.max(0, Math.round(n));
    };
    const gone = (m: PropsMoment, i: number) => (clash(m, i) ? `is ${clash(m, i)} instead` : "");
    person.things.forEach((t, i) => {
      if (t.inside) {
        // hidden in its container, or taken out: only more of it than listed is wrong
        if (t.count === null) return;
        const over = moments.map((m, j) => ((count(m, i) ?? 0) > t.count! ? j : -1)).filter((j) => j >= 0);
        if (over.length < (clip ? 2 : 1)) return;
        const n = count(moments[over[0]], i)!;
        found.push(`${clip ? `from ${at(over[0])} ` : ""}${has(n, t)} (only ${t.count} in the ${t.inside})`);
        return;
      }
      if (!clip) {
        const n = count(moments[0], i);
        if (n === null) return;
        if (n === 0) found.push(`${whose(t)} ${gone(moments[0], i) || "is missing"}`);
        else if (t.count !== null && n !== t.count) found.push(`${has(n, t)} (planned ${t.count})`);
        return;
      }
      const start = count(moments[0], i);
      if (start === null) return;
      const changed = moments.map((m, j) => (j > 0 && count(m, i) !== null && count(m, i) !== start ? j : -1)).filter((j) => j > 0);
      if (changed.length < 2) return;
      const n = count(moments[changed[0]], i)!;
      found.push(n === 0 ? `from ${at(changed[0])} ${whose(t)} ${gone(moments[changed[0]], i) || "is gone"}` : `from ${at(changed[0])} ${has(n, t)} (${start} at the start)`);
    });
    if (!clip) continue;
    const startExtra = moments[0].extra.trim();
    const appear = moments.map((m, j) => (j > 0 && !startExtra && m.extra.trim() ? j : -1)).filter((j) => j > 0);
    if (appear.length >= 2) found.push(`from ${at(appear[0])} new things appear ${person.shared ? "on the tables" : `with ${person.name}`}: ${moments[appear[0]].extra.trim()}`);
    const mimes = moments.map((m, j) => (m.mimes.trim() ? j : -1)).filter((j) => j >= 0);
    if (!person.shared && mimes.length >= 2) found.push(`from ${at(mimes[0])} ${person.name} ${moments[mimes[0]].mimes.trim()}`);
  }
  if (!found.length) return { props: { ok: true, reason: "" }, fix: "" };
  const list = people.map((p) => `${p.shared ? "on the tables, nobody's own" : p.name}: ${p.things.map(thingText).join(", ") || "empty hands"}`).join("; ");
  return {
    props: { ok: false, reason: found.join("; ").slice(0, 200) },
    fix: clip
      ? `Each person keeps exactly the things they start with, the same number from start to end, and their hands use only those things (${list}).`
      : `Each person has exactly these things in their hands and on their own desk or table: ${list}.`,
  };
}

/**
 * The headcount look's list of who is in each frame, as a verdict: the same person twice in a frame, or someone who
 * matches nobody, in at least two frames (one frame can be a misread). `fix` says what the corrected clip shows.
 */
export function headcountVerdict(frames: { second: number; people: { who: string }[] }[], names: string[]): { headcount: { ok: boolean; reason: string }; fix: string } {
  const key = (n: string) => n.trim().toLowerCase();
  const known = new Map(names.map((n) => [key(n), n]));
  const doubled = new Map<string, number[]>();
  const strangers: number[] = [];
  for (const f of frames) {
    const seen = new Map<string, number>();
    let stranger = false;
    for (const p of f.people) {
      const who = known.get(key(p.who));
      if (!who) stranger = true;
      else seen.set(who, (seen.get(who) ?? 0) + 1);
    }
    for (const [who, n] of seen) if (n > 1) doubled.set(who, [...(doubled.get(who) ?? []), f.second]);
    if (stranger) strangers.push(f.second);
  }
  const at = (s: number[]) => `${Math.min(...s).toFixed(1)} s`;
  const found: string[] = [];
  const fixes: string[] = [];
  for (const [who, s] of doubled) {
    if (s.length < 2) continue;
    found.push(`from ${at(s)} ${who} appears twice (a person too many)`);
    fixes.push(`Exactly ${names.length} people are in the room, ${names.join(", ")}, each once at their own spot; nobody who looks like ${who} appears anywhere else.`);
  }
  if (strangers.length >= 2) {
    found.push(`from ${at(strangers)} a person appears who isn't in the shot`);
    fixes.push(`Only ${names.join(", ")} are in the room; nobody else walks in or appears.`);
  }
  return found.length ? { headcount: { ok: false, reason: found.join("; ").slice(0, 200) }, fix: fixes.join(" ") } : { headcount: { ok: true, reason: "" }, fix: "" };
}

/**
 * A video's looks as one answer: the shot checks, and a second look's verdict (`id`: "solid" or "props"); both looks'
 * fixes when both found something.
 */
export function withLook(
  answer: Record<string, unknown>,
  id: "solid" | "props" | "headcount" | "story",
  look: ({ [K in typeof id]?: { ok: boolean; reason: string } } & { fix: string }) | null,
): Record<string, unknown> {
  const verdict = look?.[id];
  if (!look || !verdict) return answer;
  const fixes = [answer.fix, verdict.ok ? "" : look.fix].map((f) => (typeof f === "string" ? f.trim() : "")).filter(Boolean);
  return { ...answer, [id]: verdict, fix: fixes.join(" ") };
}

export const withSolidLook = (answer: Record<string, unknown>, solid: { solid: { ok: boolean; reason: string }; fix: string } | null) => withLook(answer, "solid", solid);

/** the checker's answer as a verdict: every failed check with its reason, and what a corrected version must show */
export function checkVerdict(answer: Record<string, unknown>, ids: FilmCheckId[]): { status: "passed" | "failed"; issues: FilmCheckIssue[]; fix: string | null } {
  const issues: FilmCheckIssue[] = [];
  for (const id of ids) {
    const v = answer[id] as { ok?: unknown; reason?: unknown } | undefined;
    if (v?.ok !== false) continue;
    const reason = typeof v.reason === "string" ? v.reason.trim() : "";
    // what happens can be several steps gone wrong: room for them
    issues.push({ check: id, note: (reason || `Failed the ${CHECKS[id].toLowerCase()} check.`).slice(0, id === "story" ? 360 : 200) });
  }
  if (!issues.length) return { status: "passed", issues, fix: null };
  const fix = typeof answer.fix === "string" ? answer.fix.trim().slice(0, 400) : "";
  return { status: "failed", issues, fix: fix || null };
}

// ───────────── what happens: the checks before and after a shot's video ─────────────

/**
 * A shot as the check before its video saw it (its action, camera, lines, length, things, continuity and who is in
 * it): a verdict is kept until one of them changes. Two FNV-1a hashes: enough to tell one version of a shot from
 * another (not for security), and the same in the browser.
 */
export function shotKey(shot: FilmShot): string {
  const text = JSON.stringify([shot.action, shot.camera, shot.dialogue, shot.seconds, shot.props ?? [], shot.continuity, shot.cast, shot.place]);
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193) >>> 0;
  }
  return `${a.toString(36)}-${b.toString(36)}`;
}

/** how long a shot's spoken lines take on screen: about 2.5 words a second, and a short pause around each line */
export function speechSeconds(shot: Pick<FilmShot, "dialogue">): number {
  return shot.dialogue.reduce((t, d) => t + d.line.split(/\s+/).filter(Boolean).length / 2.5 + 0.4, 0);
}

/** what the check before a video answers: the action's steps, each with how long it takes and whether it can start */
export interface ReadyAnswer {
  steps: { step: string; seconds: number; start_ok: boolean; problem: string }[];
  fix: string;
}

/**
 * The check before a shot's video, as a verdict. Timing: the steps at a natural pace (as the checker timed them, with
 * no time limit given) and the lines, which can overlap only partly (people talk while handing something over, not
 * while walking out), against the shot's length with a little room: a 6-second shot with a hand-over, an exit, a door
 * closed and two lines needed about 9 s, and the video model rushed it and made the people go elsewhere. First
 * picture: the steps the checker says can't come out right from where the picture puts everyone.
 */
export function readyVerdict(answer: ReadyAnswer, shot: FilmShot): Pick<FilmReady, "status" | "issues" | "fix" | "steps"> {
  const steps = (Array.isArray(answer.steps) ? answer.steps : []).slice(0, 12).map((x) => ({
    step: String(x.step ?? "").trim().slice(0, 160),
    seconds: Number.isFinite(Number(x.seconds)) ? Math.min(6, Math.max(0.3, Number(x.seconds))) : 1.5,
    ok: x.start_ok !== false,
    problem: String(x.problem ?? "").trim(),
  }));
  const moving = steps.reduce((t, x) => t + x.seconds, 0);
  const speech = speechSeconds(shot);
  const need = Math.max(moving, speech) + 0.5 * Math.min(moving, speech);
  const room = shot.seconds + Math.max(1, 0.2 * shot.seconds);
  const issues: FilmReady["issues"] = [];
  const fixes: string[] = [];
  if (need > room) {
    const what = [`${steps.length} ${steps.length === 1 ? "step" : "steps"}`, shot.dialogue.length ? `${shot.dialogue.length} spoken ${shot.dialogue.length === 1 ? "line" : "lines"}` : ""].filter(Boolean).join(" and ");
    issues.push({ check: "pace", note: `its ${what} need about ${Math.round(need)} s at a natural pace, but the shot is ${shot.seconds} s: the video model rushes and changes them.` });
    fixes.push("Fewer steps: keep the main one in this shot and give the rest a shot of its own, or leave them out when the next shot shows how it ended.");
  }
  const bad = steps.filter((x) => !x.ok);
  if (bad.length) {
    issues.push({ check: "start", note: bad.map((x) => x.problem || `${x.step} can't start from this picture`).join("; ").slice(0, 300) });
    const fix = String(answer.fix ?? "").trim();
    if (fix) fixes.push(fix);
  }
  return {
    status: issues.length ? "failed" : "passed",
    issues,
    fix: fixes.length ? fixes.join(" ").slice(0, 500) : null,
    steps: steps.map((x) => `${x.step} (${x.seconds} s)`),
  };
}

/** what the fourth look at a video answers: the action's steps as seen, things moving by themselves, unscripted moves */
export interface StoryAnswer {
  steps: { step: string; seen: "as written" | "differently" | "not seen"; what: string }[];
  moving_by_itself: string[];
  unscripted: string[];
  fix: string;
}

/**
 * The fourth look at a video as the "story" check: every step that happened the wrong way or never, everything that
 * moved by itself and every big move nobody asked for, in that order (the most telling first).
 */
export function storyVerdict(answer: StoryAnswer): { story: { ok: boolean; reason: string }; fix: string } {
  const text = (v: unknown) => (typeof v === "string" ? v.trim().replace(/[.\s]+$/, "") : "");
  const found = [
    ...(Array.isArray(answer.steps) ? answer.steps : []).flatMap((x) =>
      x.seen === "differently" ? [text(x.what) || `${text(x.step)} happens differently`] : x.seen === "not seen" ? [`never happens: ${text(x.step)}`] : [],
    ),
    ...(Array.isArray(answer.moving_by_itself) ? answer.moving_by_itself : []).map(text),
    ...(Array.isArray(answer.unscripted) ? answer.unscripted : []).map(text),
  ].filter(Boolean);
  return found.length ? { story: { ok: false, reason: found.join("; ") }, fix: text(answer.fix) ? `${text(answer.fix)}.` : "" } : { story: { ok: true, reason: "" }, fix: "" };
}
