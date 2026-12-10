import { randomInt } from "node:crypto";
import type { CharacterSpec } from "@agents/services/compiler";

/**
 * The New character page's templates, as Google Flow does them: each template's thumbnail was made from its sample
 * prompt, so the first click writes exactly the character in the thumbnail. Every further click writes a NEW character
 * of the same kind, built on a concept drawn here (a small model left alone repeats itself), in the thumbnail's look.
 *
 * `{person}` in a concept is filled with a random age / gender / heritage, so a concept never comes out the same twice.
 */
export interface CharacterTheme {
  title: string;
  /** what the template means, for the character designer */
  brief: string;
  /** the thumbnails' look: every character of the template is rendered like this */
  style: string;
  background: string;
  /** the character in the thumbnail */
  sample: CharacterSpec;
  /** characters of this kind (more than a click session uses up) */
  concepts: string[];
}

const PHOTO = "photorealistic editorial studio portrait photograph, soft natural window light, 85mm lens, shallow depth of field, true-to-life skin texture";
const BACKDROP = "plain off-white seamless studio backdrop";

export const CHARACTER_THEMES: Record<string, CharacterTheme> = {
  eccentric: {
    title: "The Eccentric",
    brief: "an unforgettable, quirky real human: a magnetic scene-stealer with offbeat charm, one surprising signature prop or styling choice, playful expression",
    style: PHOTO,
    background: BACKDROP,
    sample: {
      name: "Marigold",
      identity:
        "a woman in her early 40s with pale freckled skin and bright copper-red curly hair tied into two high bunches, warm hazel eyes, wearing a cream knit sweater and a glossy bubblegum-pink inflatable swim ring around her neck",
      pose: "head tilted slightly, a warm, mischievous closed-mouth smile",
      background: BACKDROP,
      style: PHOTO,
    },
    concepts: [
      "{person} wearing an enormous vintage aviator helmet with goggles pushed up, a tweed waistcoat covered in mismatched enamel pins",
      "{person} with a towering silver beehive hairdo stuck with pencils, cat-eye glasses on a beaded chain and a lemon-yellow cardigan",
      "{person} with a tiny live-looking bonsai tree balanced on a felt hat, round tortoiseshell glasses and a corduroy jacket",
      "{person} in a sequinned tangerine tracksuit, a whistle on a lanyard and a sweatband over spiky bleached hair",
      "{person} with a handlebar moustache waxed into perfect curls, a striped bathing suit from the 1920s and a straw boater",
      "{person} wearing a knitted tea-cosy as a hat, layered pastel scarves and huge clip-on earrings shaped like teacups",
      "{person} with a parrot-green mohawk, a velvet smoking jacket and a monocle on a gold chain",
      "{person} wrapped in a quilted sleeping-bag coat, holding a rubber duck, with wild static-frizzed grey hair",
      "{person} with a bowl haircut dyed lavender, an oversized rain poncho printed with cartoon fish and bright red galoshes",
      "{person} wearing a cardboard crown painted gold, a thrifted ballgown over hiking boots and smudged glitter freckles",
    ],
  },
  professional: {
    title: "The Professional",
    brief: "a clean-cut, well-spoken, competent real human shown in the uniform or attire of their profession, calm and composed",
    style: PHOTO,
    background: BACKDROP,
    sample: {
      name: "Adaeze",
      identity:
        "a Black woman in her early 30s with short natural black hair, smooth deep-brown skin and calm dark-brown eyes, wearing a crisp white double-breasted chef's jacket with white cloth buttons",
      pose: "facing the camera squarely, a composed, confident, neutral expression",
      background: BACKDROP,
      style: PHOTO,
    },
    concepts: [
      "{person}, an airline pilot, in a navy uniform with gold-striped epaulettes and a captain's cap held under one arm",
      "{person}, a surgeon, in teal scrubs and a patterned scrub cap, a mask lowered around the neck",
      "{person}, an architect, in a charcoal turtleneck and thin wire-rimmed glasses, a pencil tucked behind one ear",
      "{person}, a news anchor, in a tailored cobalt-blue suit with a small lapel microphone",
      "{person}, a park ranger, in a khaki shirt with embroidered patches and a flat-brimmed ranger hat",
      "{person}, a barista, in a denim apron over a white t-shirt, sleeves rolled up, a small tattoo on the forearm",
      "{person}, a firefighter, in a tan turnout coat with reflective stripes, helmet held at the hip",
      "{person}, a lawyer, in a sharp black three-piece suit and a burgundy silk tie, hair neatly groomed",
      "{person}, a veterinarian, in a light-blue lab coat with a stethoscope around the neck",
      "{person}, an orchestra conductor, in a black tailcoat and white bow tie, holding a slim baton",
    ],
  },
  wildcard: {
    title: "The Wildcard",
    brief: "beyond human: a non-human character (robot, creature, animal, object come to life) with a clear face, designed as a real physical object or creature, shot like a studio portrait",
    style: "hyperreal studio product-style photograph, physically based materials, soft key light, crisp detail",
    background: BACKDROP,
    sample: {
      name: "Amethyst",
      identity:
        "a humanoid robot with a faceted amethyst-purple crystal head, two glowing teal eyes, a pleated gold Elizabethan ruff collar and a body of polished gunmetal geometric plates",
      pose: "head turned slightly toward the camera, a curious, regal stillness",
      background: BACKDROP,
      style: "hyperreal studio product-style photograph, physically based materials, soft key light, crisp detail",
    },
    concepts: [
      "a dignified elderly tortoise wearing a tiny tweed flat cap and round brass spectacles",
      "a retro tin-toy robot with a cherry-red enamel body, a wind-up key in its back and two round bulb eyes",
      "a living houseplant in a terracotta pot, its monstera leaves forming a face with two dewdrop eyes and a leafy grin",
      "a fluffy grey owl in a velvet bomber jacket with an embroidered moon patch",
      "a sentient vintage television set with a smiling face glowing on its curved screen and rabbit-ear antennae",
      "a chrome android with a smooth mirror-polished face, a single horizontal amber eye-slit and copper cable 'hair'",
      "a jellyfish-like creature with a translucent bell-shaped head, bioluminescent pink freckles and trailing ribbon tentacles",
      "a stately red fox in a tailored mustard waistcoat and a silk paisley cravat",
      "a cheerful ceramic teapot creature with porcelain-blue floral patterns and a spout for a nose",
      "a hulking moss-covered stone golem with glowing green eyes and tiny wildflowers growing on its shoulders",
    ],
  },
  familiar: {
    title: "The Familiar",
    brief: "a grounded, authentic, everyday real human: relatable, natural, lived-in clothes, no glamour, the anchor of a story",
    style: PHOTO,
    background: BACKDROP,
    sample: {
      name: "Tom",
      identity:
        "a man in his early 50s with short greying brown hair, light stubble, sun-weathered tanned skin and kind blue eyes with crinkles, wearing a worn olive-green field jacket over a navy henley",
      pose: "relaxed shoulders, a gentle, easy half-smile",
      background: BACKDROP,
      style: PHOTO,
    },
    concepts: [
      "{person} in a faded grey hoodie and a well-loved denim jacket, hair tied back casually",
      "{person} in a flannel work shirt with paint flecks on the sleeves",
      "{person} in a hand-knitted mustard sweater and simple silver hoop earrings",
      "{person} in a nurse's cardigan over a plain t-shirt, reading glasses pushed up on the head",
      "{person} in a high-school teacher's corduroy blazer with a lanyard",
      "{person} in a delivery driver's polo shirt and a baseball cap worn backwards",
      "{person} in a gardener's canvas jacket, a little soil on the hands",
      "{person} in a crumpled linen shirt, sleeves rolled, a wristwatch with a cracked leather strap",
      "{person} in a quilted gilet over a striped long-sleeve top",
      "{person} in a diner waitstaff uniform with a name badge, hair in a loose bun",
    ],
  },
  wicked: {
    title: "The Wicked",
    brief: "a powerful antagonist who commands the screen: severe styling, cold controlled expression, dark palette; menacing through presence alone (no weapons, blood or gore)",
    style: "high-contrast cinematic studio portrait photograph, hard key light, deep shadows, desaturated palette",
    background: "plain pale-grey studio backdrop",
    sample: {
      name: "Vesna",
      identity:
        "a woman in her 40s with a sharp jet-black bob with blunt bangs and a single white streak, pale skin, piercing cold grey eyes and thin unsmiling lips, wearing a high-necked black wool coat",
      pose: "chin slightly lowered, a stern, unblinking stare straight into the camera",
      background: "plain pale-grey studio backdrop",
      style: "high-contrast cinematic studio portrait photograph, hard key light, deep shadows, desaturated palette",
    },
    concepts: [
      "{person} with slicked-back silver hair and a thin scar through one eyebrow, wearing an immaculate black velvet tuxedo",
      "{person} with a shaved head and a burgundy leather trench coat buttoned to the throat",
      "{person} in a severe military-style charcoal greatcoat with a high collar and a single silver pin",
      "{person} with long platinum hair, ice-blue contact lenses and a black silk high-neck gown",
      "{person} with a neatly trimmed black beard, a pinstriped double-breasted suit and a gold signet ring",
      "{person} with tightly braided dark hair, a black lacquered mask pushed up on the forehead and a crimson cloak",
      "{person}, a cult leader, in flowing white linen robes with an unsettlingly serene smile",
      "{person} with sharp cheekbones, a dark undercut and a black turtleneck under a long leather coat",
      "{person}, a tech tyrant, in a minimalist all-black outfit with a thin glowing earpiece",
      "{person} with a gaunt face, sunken dark eyes and an old-fashioned high-collared Victorian frock coat",
    ],
  },
  fantastical: {
    title: "The Fantastical",
    brief: "an ethereal, dreamlike being fusing the human and the mythical: human face, otherworldly features and elemental materials (ice, petals, feathers, light, coral, smoke)",
    style: "ethereal high-fashion studio portrait photograph, soft diffused light, luminous skin, delicate pastel tones, fine detail",
    background: "plain soft-white studio backdrop",
    sample: {
      name: "Isolde",
      identity:
        "an ethereal androgynous being with luminous porcelain skin, slicked-back silver-white hair, pale ice-blue eyes, and a collar of jagged translucent ice crystals rising around the shoulders",
      pose: "facing the camera, serene and still, a faint otherworldly gaze",
      background: "plain soft-white studio backdrop",
      style: "ethereal high-fashion studio portrait photograph, soft diffused light, luminous skin, delicate pastel tones, fine detail",
    },
    concepts: [
      "{being} with skin dusted in gold leaf and a crown of living white orchids growing from the hair",
      "{being} with moth-like feathered antennae, pearlescent eyes and a shawl of soft dusk-grey wings",
      "{being}, a sea-being, with iridescent fish-scale cheekbones, coral branches woven into wet teal hair",
      "{being} with translucent glass-like skin revealing faint constellations of light beneath",
      "{being}, a forest spirit, with antlers of pale birch wood and freckles of green moss",
      "{being} with hair made of slowly drifting pink smoke and eyes like polished moonstones",
      "{being} with a collar of thousands of tiny white feathers and frost-tipped eyelashes",
      "{being}, a desert djinn, with skin of warm sand tones, glowing amber tattoos and a veil of fine gold chains",
      "{being} with a halo of floating cherry-blossom petals and soft lilac skin",
      "{being}, a storm being, with silver lightning-vein patterns across the skin and cloud-white hair",
    ],
  },
};

const AGES = ["early 20s", "late 20s", "mid 30s", "early 40s", "late 40s", "mid 50s", "early 60s", "70s"];
const GENDERS = ["woman", "man"];
const HERITAGE = ["East Asian", "South Asian", "Black", "white", "Latino", "Middle Eastern", "Southeast Asian", "Pacific Islander", "Indigenous", "mixed-heritage"];
const BEINGS = ["an ethereal young woman", "an ethereal young man", "an androgynous being", "an ageless woman", "an ageless man", "an otherworldly figure"];
const pick = <T>(xs: readonly T[]): T => xs[randomInt(xs.length)];

/** someone new for a concept: "a South Asian woman in her mid 30s" */
function randomPerson(): string {
  const g = pick(GENDERS);
  const who = `${pick(HERITAGE)} ${g} in ${g === "woman" ? "her" : "his"} ${pick(AGES)}`;
  return `${/^[aeiou]/i.test(who) ? "an" : "a"} ${who}`;
}

/** per user and template: the concepts used lately (so clicks go through them all before any repeats) */
const recent = new Map<string, number[]>();

/** A concept for the next click: one the user hasn't had lately, with a fresh person. */
export function nextConcept(userId: string, themeId: string): string {
  const theme = CHARACTER_THEMES[themeId];
  const key = `${userId}:${themeId}`;
  const used = recent.get(key) ?? [];
  const free = theme.concepts.map((_, i) => i).filter((i) => !used.includes(i));
  const i = pick(free.length ? free : theme.concepts.map((_, j) => j));
  recent.set(key, [...(free.length ? used : []), i]);
  if (recent.size > 5000) recent.delete(recent.keys().next().value!);
  return theme.concepts[i].replace("{person}", randomPerson()).replace("{being}", pick(BEINGS));
}

/** how each format frames the character (the opening of the prompt) */
const LEAD: Record<string, string> = {
  portrait: "A head-and-shoulders portrait of",
  "half-body": "A waist-up portrait of",
  "full-body": "A full-body shot, head to toe, of",
  sheet: "A character turnaround sheet showing front, three-quarter, side and back views of",
};

const sentence = (s: string) => {
  const t = s.trim().replace(/[.;,\s]+$/, "");
  return t ? `${t[0].toUpperCase()}${t.slice(1)}.` : "";
};

/**
 * The prompt the user reads in the box (and the image model gets), written like Google Flow's sample prompts: one
 * natural paragraph — framing, who they are, pose, backdrop, look.
 */
export function flowPrompt(spec: CharacterSpec, format: string): string {
  let who = spec.identity.trim().replace(/[.;,\s]+$/, "");
  if (!/^(a|an|the)\s/i.test(who)) who = `a character: ${who}`;
  else who = who[0].toLowerCase() + who.slice(1);
  return [
    `${LEAD[format] ?? LEAD.portrait} ${who}.`,
    format === "sheet" ? "Neutral standing pose in every view." : sentence(spec.pose),
    sentence(`Set against a ${spec.background.replace(/^(a|an)\s+/i, "") || BACKDROP}`),
    sentence(spec.style),
    "No text, letters, logos or watermarks.",
  ]
    .filter(Boolean)
    .join(" ");
}
