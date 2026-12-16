import type { FilmAspect, FilmGraphic, FilmGraphicKind } from "./types";

/**
 * Which library animation (remocn, runtime-dist/remocn) draws each kind of graphic shot, and its props: the shot's
 * exact words and numbers, the brand's colour, name and logo. Every text prop a piece has is set, so none of its demo
 * words ("remocn", "Available today") ever shows. Pure (no I/O), so it is unit-tested directly; lib/film/graphic.ts
 * records the result into a clip.
 */

export const GRAPHIC_FPS = 30;

/**
 * What each kind is drawn with; how many frames its animation takes at normal speed until everything is shown; and
 * by which share of the shot it must be shown (a short shot plays it faster, so it then holds still to be read).
 */
type Piece = { component: string; reveal: number; by: number };
const PIECES: Record<FilmGraphicKind, Piece> = {
  // the app's own: big words that wrap, popping in with a light sweep (lib/film/graphic.ts draws it)
  headline: { component: "app-headline", reveal: 30, by: 0.65 },
  // the app's own: a big number counts up smoothly, all its digits at once, then pops (whole numbers with no currency
  // or symbol). Not the library's step counter: its carry shows a wrong number for a moment (1,800 → 1,000 → 2,000)
  counter: { component: "app-count", reveal: 66, by: 0.65 },
  // a reel spins down from the old price (struck through) to the new one
  price: { component: "price-slate", reveal: 100, by: 0.65 },
  // the app's own: an offer card in the brand's colour slides up, its words wrapping, then a light sweeps across it
  offer: { component: "app-offer", reveal: 42, by: 0.65 },
};

/** the pieces the page draws itself (no library animation to load) */
export const OWN_PIECES = ["app-headline", "app-offer", "app-count"];

/**
 * The font size (px) at which `text` fits `width` in at most a few lines of about `perLine` characters, never above
 * `max`: short words big, a longer line wrapped and a little smaller.
 */
export function fitText(text: string, width: number, perLine: number, max: number): number {
  const len = Math.max(1, text.trim().length);
  const lines = Math.ceil(len / perLine);
  const longest = Math.max(Math.ceil(len / lines), ...text.split(/\s+/).map((w) => w.length));
  return Math.max(10, Math.round(Math.min(max, (width * 0.9) / (longest * 0.58))));
}
/** a counter with a currency, a symbol or decimals ("₹1,500", "50%", "2.5"): counts up, then lights up and holds */
const SYMBOL_COUNTER: Piece = { component: "flash-count", reveal: 50, by: 0.65 };
/** the frame the app's counter lands on its number (it counts from frame 6), at normal speed */
export const COUNT_LANDS = 60;
/** the frame the symbol counter lands and lights up at (its own default, 54, leaves it dim for almost 2 seconds) */
const FLASH_AT = 30;

/** "₹1,500" → ₹ · 1500 · "" ; "2X" → "" · 2 · "X" ; "2.5L" → 2.5 (1 decimal) · "L" ; null: no number in it */
export interface Amount {
  prefix: string;
  value: number;
  decimals: number;
  suffix: string;
}
export function parseAmount(text: string | undefined): Amount | null {
  const m = (text ?? "").trim().match(/^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/);
  if (!m) return null;
  const digits = m[2].replace(/,/g, "");
  const value = Number(digits);
  if (!Number.isFinite(value)) return null;
  return { prefix: m[1], value, decimals: digits.includes(".") ? digits.split(".")[1].length : 0, suffix: m[3] };
}

export interface GraphicBrand {
  /** the brand's main colour (#RRGGBB); null: the app's own purple */
  color: string | null;
  /** the brand's name ("" = not set) */
  name: string;
  /** the brand kit has a logo (the page draws it in the app's bar on the phone's screen) */
  logo: boolean;
}

/** a rectangle in the picture, pixels */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GraphicScene {
  /** the library piece's id */
  component: string;
  /** its props (all plain JSON) */
  props: Record<string, unknown>;
  /** a confetti burst over it: the frame it starts at and its colours (null: none) */
  confetti: { startFrame: number; colors: string[] } | null;
  /**
   * A line the page writes over the piece itself, `top` percent down the picture: a headline's smaller line too long
   * for its kicker (under the words), a counter's label (above the number). null: none.
   */
  caption: { text: string; startFrame: number; top: number } | null;
  /** the clip's size in pixels */
  width: number;
  height: number;
  /**
   * The graphic plays on a phone's screen, as the brand's app would show it: the phone in the middle of the picture,
   * its screen, and the screen's bars (the status bar and the app's own bar at the top, the home bar at the bottom).
   */
  phone: Box;
  screen: Box & { radius: number };
  bars: { status: number; app: number; home: number };
  /** where on the screen the piece is drawn, and the size it's drawn at (scaled down into `box`) */
  box: Box;
  compositionWidth: number;
  compositionHeight: number;
  frames: number;
}

/**
 * The phone, its screen and bars, and the screen's space between the bars for the piece. A tall film shows the whole
 * phone; a wide one shows a bigger phone rising from the bottom edge (its lower part out of the picture), so what's on
 * its screen is big enough to read.
 */
export function phoneLayout(aspect: FilmAspect) {
  const tall = aspect === "9:16";
  const width = tall ? 720 : 1280;
  const height = tall ? 1280 : 720;
  const ph = Math.round(height * (tall ? 0.84 : 1.3));
  const pw = Math.round((ph * 9) / 19.5);
  const phone = { x: Math.round((width - pw) / 2), y: tall ? Math.round((height - ph) / 2) : Math.round(height * 0.07), w: pw, h: ph };
  const bezel = Math.max(6, Math.round(pw * 0.035));
  const screen = { x: phone.x + bezel, y: phone.y + bezel, w: pw - 2 * bezel, h: ph - 2 * bezel, radius: Math.round(pw * 0.12) };
  const bars = { status: Math.round(screen.h * 0.055), app: Math.round(screen.h * 0.085), home: Math.round(screen.h * 0.045) };
  const top = screen.y + bars.status + bars.app;
  // what's on the screen stays above the film's subtitles (lib/film/timeline.ts: up to two lines at the bottom of a
  // wide film, three on a tall one), so a line at the bottom of the screen ("With points") isn't hidden behind them
  const bottom = Math.min(screen.y + screen.h - bars.home, height - Math.round(height * SUBTITLES[tall ? "tall" : "wide"]));
  const box = { x: screen.x, y: top, w: screen.w, h: bottom - top };
  return { width, height, phone, screen, bars, box, compositionWidth: 1080, compositionHeight: Math.round((1080 * box.h) / box.w) };
}

/** the share of the picture's height the subtitles can take at the bottom */
export const SUBTITLES = { wide: 0.2, tall: 0.28 };

const DEFAULT_ACCENT = "#6D4AFF";

function luminance(hex: string) {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return null;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** the brand's colour as the accent on a dark ground: a colour too dark to see there uses the app's purple */
export function accentOf(color: string | null): string {
  const l = color ? luminance(color) : null;
  return color && l !== null && l >= 0.12 ? color.toUpperCase() : DEFAULT_ACCENT;
}

/** A graphic shot as a library piece with its props, for a clip of `seconds` in `aspect`. */
export function graphicScene(g: FilmGraphic, brand: GraphicBrand, aspect: FilmAspect, seconds: number): GraphicScene {
  const layout = phoneLayout(aspect);
  const frames = Math.max(GRAPHIC_FPS, Math.round(seconds * GRAPHIC_FPS));
  const to = parseAmount(g.to) ?? { prefix: "", value: 0, decimals: 0, suffix: "" };
  // a word after the number ("2,000 points") joins the label; a currency, a symbol or decimals need the other counter
  const plainCount = !to.prefix && !to.decimals && /^[\p{L}\s]*$/u.test(to.suffix);
  const piece = g.kind === "counter" && !plainCount ? SYMBOL_COUNTER : PIECES[g.kind];
  // a short shot plays the animation faster, so it has finished and holds for the last third
  const speed = Math.round(Math.min(3, Math.max(1, piece.reveal / (frames * piece.by))) * 100) / 100;
  const accent = accentOf(brand.color);
  // the page draws one shared ground for every graphic (lib/film/graphic.ts): the pieces draw none of their own
  const common = { accent, theme: "dark", speed, delay: 0, background: "transparent" };
  const sub = g.sub ?? "";
  let props: Record<string, unknown>;
  let confetti: GraphicScene["confetti"] = null;
  // no piece needs a line of its own over it now (each of the app's own cards draws its smaller line itself)
  const caption: GraphicScene["caption"] = null;
  const burst = (at: number) => ({ startFrame: Math.round(at / speed), colors: [accent, "#FFC83D", "#FFFFFF"] });
  switch (g.kind) {
    case "headline": {
      const w = layout.box.w * 0.86;
      props = { accent, speed, words: g.words, sub, wordsPx: fitText(g.words, w, 10, Math.round(w * 0.24)), subPx: Math.max(10, Math.round(w * 0.06)) };
      confetti = burst(12);
      break;
    }
    case "counter": {
      const from = parseAmount(g.from);
      const start = from && from.value < to.value ? from.value : 0;
      if (plainCount) {
        // its smaller line ("Your balance") above the number and its label ("points") under it, there from the start
        const w = layout.box.w * 0.86;
        const label = [to.suffix.trim(), g.words].filter(Boolean).join(" ");
        props = {
          accent,
          speed,
          from: start,
          to: to.value,
          label,
          sub,
          numPx: fitText(to.value.toLocaleString("en-US"), w, 9, Math.round(w * 0.3)),
          labelPx: Math.max(10, Math.round(w * 0.075)),
          subPx: Math.max(10, Math.round(w * 0.06)),
        };
        confetti = burst(COUNT_LANDS);
      } else {
        props = { ...common, value: to.value, from: start, decimals: to.decimals, prefix: to.prefix, suffix: to.suffix, label: g.words, eyebrow: sub, flashAt: FLASH_AT };
        confetti = burst(FLASH_AT);
      }
      break;
    }
    case "price": {
      // the brand is in the app's bar above it: the piece's own brand line stays empty. Its line ("Gift voucher ₹999
      // ₹499") is drawn as big as it fits across the phone's screen: about 5.4% of the width a letter of what it's for,
      // 10% a character of the prices, at normal size
      const line = (g.words.length * 0.55 + (g.from ?? "").length + (g.to ?? "").length) * 0.054;
      const scale = Math.round(Math.min(1.3, Math.max(0.6, 0.92 / Math.max(0.1, line))) * 100) / 100;
      props = { ...common, was: g.from ?? "", price: g.to ?? "", lead: g.words, note: "", availability: sub, product: "", name: "", scale };
      break;
    }
    case "offer": {
      const w = layout.box.w * 0.86 * 0.82;
      props = { accent, speed, words: g.words, sub, wordsPx: fitText(g.words, w, 12, Math.round(w * 0.17)), subPx: Math.max(10, Math.round(w * 0.065)) };
      break;
    }
  }
  return { component: piece.component, props, confetti, caption, ...layout, frames };
}
