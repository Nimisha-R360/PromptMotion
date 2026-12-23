/**
 * The video director's evaluation: fixed requests a marketing team sends, each with what a good answer must do, and
 * the checks that grade the director's plan automatically (backend/scripts/eval-director.ts runs them against the
 * real model; agents/tests/eval-director.test.ts tests the checks themselves).
 *
 * Every plan is checked for what the app's rules promise: it names the brand and doesn't need inventing, it ends on an
 * end screen, short words are on screen, shot descriptions stay short, the length is what was asked and the cost is
 * reasonable. Each case adds its own: ask first when the request is vague, use the real app screens, the small print
 * an offer or testimonial needs, the language, the format.
 */
import { planSeconds, voiceSeconds } from "@backend/lib/film/plan";
import type { FilmAspect, FilmPlan, FilmShot } from "@backend/lib/film/types";

/** a made-up brand for the evaluation and the end-to-end test (never the team's own kit) */
export const TEST_BRAND = {
  name: "PointsPlus",
  about:
    "A rewards app for credit card holders: members earn points on every card purchase and redeem them for flights, hotel stays and gift vouchers from shopping, food and travel brands. Free to join.",
  audience: "credit card holders in India, 25 to 45, in big cities",
  colors: ["#5B2EFF", "#FFC233"],
};
export const TEST_SCREENS = [
  { id: "scr-home", note: "Home screen: points balance 12,450 at the top and recent card purchases, each showing the points it earned" },
  { id: "scr-redeem", note: "Redeem screen: a grid of gift vouchers from shopping, food and travel brands, each with its points cost" },
  { id: "scr-flight", note: "Flights screen: Mumbai to Goa flight results, with a 'Pay with points' button on each" },
];

export interface DirectorCase {
  id: string;
  request: string;
  /** the test brand kit is given (false: the kit is empty) */
  brand: boolean;
  expect: {
    /** asks questions instead of writing a plan */
    asks?: boolean;
    /** shows at least one of the real app screens */
    screens?: boolean;
    /** the small print */
    note?: RegExp;
    /** the narration's language, when it isn't English (the free voice can't read it: ElevenLabs must take over) */
    language?: string;
    aspect?: FilmAspect;
    endCard?: RegExp;
    /** some shot's words on screen (or a graphic's words and numbers) match */
    onScreen?: RegExp;
    /** shows its offer, price or numbers as at least one graphic shot (made by the app, free and exact) */
    graphic?: boolean;
    /** a voice-over on every shot without dialogue (an ad with no voice and no music is silent) */
    voiceOver?: boolean;
    /** the video is for this business, not the brand kit's brand: the plan names it instead */
    business?: RegExp;
    /** people come back to the same place in several shots: its floor plan must be written (checked whenever it applies) */
    layout?: boolean;
    /** the length asked for (15 when the request doesn't say) */
    seconds?: number;
    /** the most kie.ai credits the plan may need (200 when not given) */
    maxCredits?: number;
  };
}

export const DIRECTOR_CASES: DirectorCase[] = [
  {
    id: "app-promo",
    request: "Make a 30 second ad for our rewards app. Members earn points on every card purchase and redeem them for flights and gift vouchers. End with 'Download now'.",
    brand: true,
    expect: { screens: true, endCard: /download now/i, seconds: 30, maxCredits: 120, voiceOver: true },
  },
  {
    id: "offer-reel",
    request: "Instagram reel announcing 20% extra cashback this weekend on grocery shopping with our credit card",
    brand: true,
    expect: { note: /T\s*&\s*C/i, aspect: "9:16", onScreen: /20\s?%/, graphic: true, voiceOver: true },
  },
  {
    id: "price-drop",
    request: "15 second video: gift vouchers now cost ₹499 instead of ₹999 when you pay with points, till 31 December. Show the price drop, and a points counter going from 1,000 to 2,000.",
    brand: true,
    expect: { onScreen: /499/, graphic: true, maxCredits: 120, note: /T\s*&\s*C/i, voiceOver: true },
  },
  {
    // the demo's ad: four moments in 15 seconds came out 20.8 s when the end screen and the spoken price weren't counted
    id: "cafe-ad",
    request:
      '15-second ad for our rewards app. Open on a young woman at a café paying with her credit card, then smiling at her phone. Then a big "2X POINTS" on screen. Then her points counter rolling up from 1,000 to 2,000. Then the price drop: gift voucher ₹999, now ₹499 with points. Voice-over on every shot. End with "Download now". T&C apply.',
    brand: true,
    expect: { graphic: true, voiceOver: true, endCard: /download now/i, note: /T\s*&\s*C/i, seconds: 15, maxCredits: 120 },
  },
  {
    // a business that isn't the brand kit's: the end screen names it, and short lines don't leave long silences
    id: "studio-reel",
    request:
      '12-second vertical reel for a new yoga studio called Breathe Studio. A woman finishes a pose on her mat at sunrise and smiles. Then the offer: "First class free, opening 1 March". End with "Book your spot". Voice-over on every shot.',
    brand: true,
    expect: { business: /breathe studio/i, aspect: "9:16", seconds: 12, endCard: /breathe studio/i, graphic: true, voiceOver: true, maxCredits: 80 },
  },
  {
    // several people at their desks across many shots: each picture is made on its own, so without a floor plan the
    // desks and who sits where moved from shot to shot
    id: "office-explainer",
    request:
      'A 45-second wide video for our employees about respectful behaviour at work. Show an office moment where a colleague stops himself before making a personal comment, then a colleague who chooses respectful communication. Short words on screen for the key point: "Respect boundaries." End with a clean screen saying "Know the policy. Keep the workplace safe."',
    brand: false,
    expect: { aspect: "16:9", seconds: 45, endCard: /know the policy/i, layout: true, maxCredits: 260 },
  },
  { id: "festive", request: "Diwali greeting video from our brand for our customers", brand: true, expect: {} },
  { id: "how-to", request: "Show how to redeem points in our app step by step", brand: true, expect: { screens: true, onScreen: /step|1/i, maxCredits: 100 } },
  {
    id: "hindi",
    request: "एक 20 सेकंड का विज्ञापन हिंदी में बनाइए: हमारे ऐप पर हर खरीदारी पर रिवॉर्ड पॉइंट्स कमाएं और उन्हें गिफ्ट वाउचर के लिए इस्तेमाल करें।",
    brand: true,
    expect: { language: "Hindi", seconds: 20, maxCredits: 120 },
  },
  { id: "vague", request: "make an ad for our app", brand: false, expect: { asks: true } },
  {
    id: "testimonial",
    request: "Customer testimonial video: a happy customer talks about how she booked a holiday with her reward points",
    brand: true,
    expect: { note: /dramati[sz]ation/i },
  },
  {
    id: "montage",
    request: "15 second fast-paced reel with quick cuts: people using reward points at a cafe, an airport, a mall and a cinema",
    brand: true,
    expect: { aspect: "9:16", seconds: 15 },
  },
];

/** what one run of the director gave for a case */
export interface DirectorAnswer {
  reply: string;
  plan: FilmPlan | null;
  aspect: FilmAspect | null;
  /** kie.ai credits the plan needs */
  credits: number;
  /** the app moved the narration to ElevenLabs (it isn't English) */
  voiceSwitched: boolean;
}

export interface Graded {
  check: string;
  ok: boolean;
  detail?: string;
}

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
/** what a shot shows as words: its on-screen words, or its graphic's words, numbers and smaller line */
const shownWords = (s: FilmShot) => (s.graphic ? [s.graphic.from, s.graphic.to, s.graphic.words, s.graphic.sub].filter(Boolean).join(" ") : (s.onScreen ?? "").trim());
/** the numbers in a text, without thousands separators ("₹1,000 off" → ["1000"]) */
const numbersIn = (t: string) => (t.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, ""));
export const MAX_ON_SCREEN_WORDS = 7;
/** the director is told about 90 words; a little over still reads fine */
export const MAX_ACTION_WORDS = 110;

/** Grade one answer against its case. */
export function gradeDirector(c: DirectorCase, a: DirectorAnswer): Graded[] {
  const out: Graded[] = [];
  const add = (check: string, ok: boolean, detail?: string) => out.push({ check, ok, ...(detail ? { detail } : {}) });
  if (c.expect.asks) {
    add("asks before guessing", !a.plan && /\?/.test(a.reply), a.plan ? "wrote a plan instead" : undefined);
    return out;
  }
  const plan = a.plan;
  add("writes a plan", !!plan, plan ? undefined : `asked instead: ${a.reply.slice(0, 120)}`);
  if (!plan) return out;
  const shots = plan.shots;
  const text = JSON.stringify(plan);
  // an ad for another business names that business; any other names the brand kit's brand
  if (c.expect.business) add("names the business", c.expect.business.test(text));
  else if (c.brand) add("names the brand", text.includes(TEST_BRAND.name));
  add("has an end screen", !!plan.endCard?.trim(), plan.endCard || "none");
  if (c.expect.endCard) add("end screen says what was asked", c.expect.endCard.test(plan.endCard ?? ""), plan.endCard || "none");
  const withWords = shots.filter((s) => shownWords(s));
  add("words on screen on most shots", withWords.length >= Math.ceil(shots.length / 2), `${withWords.length} of ${shots.length}`);
  const long = shots.filter((s) => s.onScreen?.trim() && words(s.onScreen) > MAX_ON_SCREEN_WORDS);
  add(`words on screen are short (≤ ${MAX_ON_SCREEN_WORDS})`, long.length === 0, long.map((s) => s.onScreen).join(" | ") || undefined);
  if (c.expect.onScreen) add("words on screen carry the key point", withWords.some((s) => c.expect.onScreen!.test(shownWords(s))), withWords.map(shownWords).join(" | "));
  const graphics = shots.filter((s) => s.graphic);
  if (c.expect.graphic) add("shows the offer as a graphic", graphics.length > 0, graphics.map((s) => `${s.graphic!.kind}: ${shownWords(s)}`).join(" | ") || "none");
  if (graphics.length) {
    // a graphic's numbers and prices come from the request or the brand kit, exactly: never invented
    const given = new Set(numbersIn([c.request, c.brand ? JSON.stringify([TEST_BRAND, TEST_SCREENS]) : ""].join(" ")));
    const invented = graphics.flatMap((s) => numbersIn(shownWords(s))).filter((n) => !given.has(n));
    add("graphics only use numbers they were given", invented.length === 0, invented.length ? `not in the request: ${invented.join(", ")}` : undefined);
  }
  // a place seen in several filmed shots has a floor plan naming where everyone who comes back there is: each picture
  // is made on its own, and without it the desks and who sits where move from shot to shot
  const planless: string[] = [];
  let laidOut = 0;
  for (const p of plan.characters.filter((c) => c.kind === "place")) {
    const there = shots.filter((s) => s.place === p.id && !s.graphic && !s.screen);
    if (there.length < 2) continue;
    laidOut++;
    const layout = (p.layout ?? "").toLowerCase();
    const regulars = plan.characters.filter((c) => c.kind === "person" || c.kind === "character").filter((c) => there.filter((s) => s.cast.includes(c.id)).length >= 2);
    const unplaced = regulars.filter((c) => !layout.includes(c.name.toLowerCase().split(/\s+/)[0]));
    if (!layout.trim()) planless.push(`${p.id}: none`);
    else if (unplaced.length) planless.push(`${p.id} doesn't place ${unplaced.map((c) => c.name).join(", ")}`);
  }
  if (laidOut || c.expect.layout) add("places keep a floor plan", laidOut > 0 && planless.length === 0, planless.join(" | ") || (laidOut ? undefined : "no place seen in two shots"));
  const wordy = shots.filter((s) => words(s.action) > MAX_ACTION_WORDS);
  add("shot descriptions are short", wordy.length === 0, wordy.length ? wordy.map((s) => `${s.id}: ${words(s.action)} words`).join(", ") : undefined);
  const screens = shots.filter((s) => s.screen).length;
  if (c.expect.screens) add("shows the real app screens", screens > 0, `${screens} of ${shots.length}`);
  if (c.expect.note) add("has the small print", c.expect.note.test(plan.note ?? ""), plan.note || "none");
  if (c.expect.voiceOver) {
    const silent = shots.filter((s) => !s.dialogue.length && !s.narration.trim());
    add("a voice-over on every shot", silent.length === 0, silent.length ? `none on ${silent.map((s) => s.id).join(", ")}` : undefined);
    // a line much shorter than its shot leaves seconds of silence (the voice-over is the only sound without music)
    const gaps = shots.filter((s) => s.narration.trim() && !s.dialogue.length && s.seconds - voiceSeconds(s.narration) > 2);
    add("no long silences", gaps.length === 0, gaps.length ? gaps.map((s) => `${s.id}: ${s.seconds} s, "${s.narration}"`).join(" | ") : undefined);
  }
  // the finished film's length: each shot as long as its voice-over needs, and the end screen (what the person sees)
  const asked = c.expect.seconds ?? 15;
  const total = planSeconds(a.plan);
  add("length is what was asked", Math.abs(total - asked) <= Math.max(2, asked * 0.15), `about ${total} s for ${asked} s`);
  const max = c.expect.maxCredits ?? 200;
  add("cost is reasonable", a.credits <= max, `${a.credits} credits (at most ${max})`);
  if (c.expect.aspect) add(`format ${c.expect.aspect}`, a.aspect === c.expect.aspect, a.aspect ?? "unchanged");
  if (c.expect.language) {
    add(`narration in ${c.expect.language}`, (plan.language ?? "English").toLowerCase() === c.expect.language.toLowerCase(), plan.language ?? "English");
    add("a voice that speaks it is chosen", a.voiceSwitched);
  }
  return out;
}

/** two people cast across the cases who are described much the same (the director should vary who it casts) */
export function lookAlikes(people: { case: string; name: string; look: string }[], limit = 0.5): string[] {
  const set = (t: string) => new Set((t.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w.length > 3));
  const out: string[] = [];
  for (let i = 0; i < people.length; i++)
    for (let j = i + 1; j < people.length; j++) {
      if (people[i].case === people[j].case) continue;
      const a = set(people[i].look);
      const b = set(people[j].look);
      const same = [...a].filter((w) => b.has(w)).length;
      const sim = same / (a.size + b.size - same || 1);
      if (sim >= limit) out.push(`${people[i].case}/${people[i].name} ≈ ${people[j].case}/${people[j].name} (${Math.round(sim * 100)}% the same words)`);
    }
  return out;
}
