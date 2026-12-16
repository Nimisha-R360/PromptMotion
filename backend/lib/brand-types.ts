/**
 * The team's brand kit, shared by the server and the browser: saved once, used in every AI video. The director reads
 * what the brand is and who it's for (so it doesn't invent a product); the final edit uses the logo and colours on the
 * end screen, the real app screens instead of made-up ones, and the music under the narration.
 */

/** a real screenshot of the brand's app, with what it shows (the director picks screens by this) */
export interface BrandScreen {
  id: string;
  note: string;
}

/** a music track the team may use (their own or licensed) */
export interface BrandTrack {
  id: string;
  name: string;
  seconds: number | null;
}

export interface BrandKit {
  /** e.g. "Reward360" ("" = not set up yet) */
  name: string;
  /** what the brand and its product are and do, in a few sentences */
  about: string;
  /** who the videos are for, e.g. "credit card customers in India, 25 to 45" */
  audience: string;
  /** brand colours, "#RRGGBB", the main one first */
  colors: string[];
  /** the logo's asset id (null = none) */
  logo: string | null;
  screens: BrandScreen[];
  music: BrandTrack[];
  updatedAt: string | null;
}

export const BRAND_LIMITS = { screens: 12, music: 6, colors: 3, name: 60, about: 600, audience: 200, note: 200 } as const;

export const EMPTY_BRAND: BrandKit = { name: "", about: "", audience: "", colors: [], logo: null, screens: [], music: [], updatedAt: null };

export const BRAND_COLOR = /^#[0-9a-fA-F]{6}$/;
export const ASSET_ID = /^[A-Za-z0-9_-]{4,40}$/;

/** the kit says what the brand is: the director can write an ad without asking */
export const brandIsSetUp = (b: Pick<BrandKit, "name" | "about">) => !!(b.name.trim() && b.about.trim());

/** the music a film plays: "auto" is the kit's first track; null = none */
export function filmMusic(b: Pick<BrandKit, "music">, choice: string): BrandTrack | null {
  if (choice === "none") return null;
  if (choice === "auto") return b.music[0] ?? null;
  return b.music.find((t) => t.id === choice) ?? null;
}
