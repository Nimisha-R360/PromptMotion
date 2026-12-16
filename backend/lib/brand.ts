import "server-only";
import fs from "node:fs";
import path from "node:path";
import { nanoid } from "nanoid";
import { DATA_DIR, exec, one, tx } from "@/lib/db";
import { ASSET_ID, BRAND_COLOR, BRAND_LIMITS, type BrandKit } from "@/lib/brand-types";

/**
 * The team's brand kit (one for the whole team, like the kie.ai balance): saved in app_settings, its files in
 * DATA_DIR/brand/. Anyone signed in may read and change it.
 */

/** where the kit is saved: the end-to-end test (scripts/e2e-film.ts) sets BRAND_KIT_KEY to use its own, so the team's isn't touched */
const kitKey = () => process.env.BRAND_KIT_KEY?.trim() || "brand.kit";
export const brandDir = () => path.join(DATA_DIR, "brand");

export type BrandAssetKind = "logo" | "screen" | "music";

interface StoredAsset {
  id: string;
  file: string;
  mime: string;
  /** a screen: what it shows · a track: its name */
  note: string;
  seconds: number | null;
}

interface Stored {
  name: string;
  about: string;
  audience: string;
  colors: string[];
  logo: StoredAsset | null;
  screens: StoredAsset[];
  music: StoredAsset[];
  updatedAt: string | null;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

function parseAsset(v: unknown): StoredAsset | null {
  const a = (v ?? {}) as Partial<StoredAsset>;
  if (typeof a.id !== "string" || !ASSET_ID.test(a.id) || typeof a.file !== "string" || typeof a.mime !== "string") return null;
  return { id: a.id, file: a.file, mime: a.mime, note: text(a.note, BRAND_LIMITS.note), seconds: typeof a.seconds === "number" && a.seconds > 0 ? a.seconds : null };
}

function parse(raw: string | null | undefined): Stored {
  let r: Partial<Stored> = {};
  try {
    r = raw ? (JSON.parse(raw) as Partial<Stored>) : {};
  } catch {
    /* a broken value counts as no kit */
  }
  const list = (v: unknown, max: number) => (Array.isArray(v) ? v.map(parseAsset).filter((a): a is StoredAsset => !!a).slice(0, max) : []);
  return {
    name: text(r.name, BRAND_LIMITS.name),
    about: text(r.about, BRAND_LIMITS.about),
    audience: text(r.audience, BRAND_LIMITS.audience),
    colors: (Array.isArray(r.colors) ? r.colors : []).filter((c): c is string => typeof c === "string" && BRAND_COLOR.test(c)).slice(0, BRAND_LIMITS.colors),
    logo: parseAsset(r.logo),
    screens: list(r.screens, BRAND_LIMITS.screens),
    music: list(r.music, BRAND_LIMITS.music),
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : null,
  };
}

/** what the browser sees (no file paths) */
function publicKit(s: Stored): BrandKit {
  return {
    name: s.name,
    about: s.about,
    audience: s.audience,
    colors: s.colors,
    logo: s.logo?.id ?? null,
    screens: s.screens.map((a) => ({ id: a.id, note: a.note })),
    music: s.music.map((a) => ({ id: a.id, name: a.note, seconds: a.seconds })),
    updatedAt: s.updatedAt,
  };
}

async function read(): Promise<Stored> {
  const row = await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1`, [kitKey()]).catch(() => null);
  return parse(row?.value);
}

/** change the kit in one transaction (two people saving at once don't lose each other's change) */
async function change(fn: (s: Stored) => Stored | Promise<Stored>): Promise<Stored> {
  return tx(async (db) => {
    const row = await one<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1 FOR UPDATE`, [kitKey()], db);
    const next = await fn(parse(row?.value));
    next.updatedAt = new Date().toISOString();
    await exec(`INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, [kitKey(), JSON.stringify(next)], db);
    return next;
  });
}

export async function getBrand(): Promise<BrandKit> {
  return publicKit(await read());
}

export async function updateBrand(patch: { name?: string; about?: string; audience?: string; colors?: string[] }): Promise<BrandKit> {
  const s = await change((s) => ({
    ...s,
    ...(patch.name !== undefined ? { name: text(patch.name, BRAND_LIMITS.name) } : {}),
    ...(patch.about !== undefined ? { about: text(patch.about, BRAND_LIMITS.about) } : {}),
    ...(patch.audience !== undefined ? { audience: text(patch.audience, BRAND_LIMITS.audience) } : {}),
    ...(patch.colors !== undefined ? { colors: patch.colors.filter((c) => BRAND_COLOR.test(c)).slice(0, BRAND_LIMITS.colors) } : {}),
  }));
  return publicKit(s);
}

export class BrandError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** add a logo (replaces the old one), an app screen or a music track; the file is saved first */
export async function addBrandAsset(kind: BrandAssetKind, bytes: Buffer, v: { mime: string; ext: string; note: string; seconds?: number | null }): Promise<BrandKit> {
  const id = nanoid(10);
  const file = path.join(brandDir(), `${kind}-${id}.${v.ext}`);
  await fs.promises.mkdir(brandDir(), { recursive: true });
  await fs.promises.writeFile(file, bytes);
  const asset: StoredAsset = { id, file, mime: v.mime, note: text(v.note, BRAND_LIMITS.note), seconds: v.seconds ?? null };
  let old: StoredAsset | null = null;
  try {
    const s = await change((s) => {
      if (kind === "logo") {
        old = s.logo;
        return { ...s, logo: asset };
      }
      const list = kind === "screen" ? s.screens : s.music;
      const max = kind === "screen" ? BRAND_LIMITS.screens : BRAND_LIMITS.music;
      if (list.length >= max) throw new BrandError(409, "full", kind === "screen" ? `The kit holds up to ${max} app screens: remove one first.` : `The kit holds up to ${max} music tracks: remove one first.`);
      return kind === "screen" ? { ...s, screens: [...s.screens, asset] } : { ...s, music: [...s.music, asset] };
    });
    if (old) await fs.promises.rm((old as StoredAsset).file, { force: true }).catch(() => undefined);
    return publicKit(s);
  } catch (e) {
    await fs.promises.rm(file, { force: true }).catch(() => undefined);
    throw e;
  }
}

/** a screen's description or a track's name */
export async function noteBrandAsset(id: string, note: string): Promise<BrandKit | null> {
  let found = false;
  const s = await change((s) => {
    const set = (a: StoredAsset) => (a.id === id ? ((found = true), { ...a, note: text(note, BRAND_LIMITS.note) }) : a);
    return { ...s, screens: s.screens.map(set), music: s.music.map(set) };
  });
  return found ? publicKit(s) : null;
}

export async function removeBrandAsset(id: string): Promise<BrandKit | null> {
  let gone: StoredAsset | null = null;
  const s = await change((s) => {
    const all = [s.logo, ...s.screens, ...s.music].filter((a): a is StoredAsset => !!a);
    gone = all.find((a) => a.id === id) ?? null;
    return { ...s, logo: s.logo?.id === id ? null : s.logo, screens: s.screens.filter((a) => a.id !== id), music: s.music.filter((a) => a.id !== id) };
  });
  if (!gone) return null;
  await fs.promises.rm((gone as StoredAsset).file, { force: true }).catch(() => undefined);
  return publicKit(s);
}

/** an asset's file, for serving and for the final edit (null: not in the kit, or its file is gone) */
export async function brandAsset(id: string): Promise<{ file: string; mime: string; kind: BrandAssetKind; note: string } | null> {
  if (!ASSET_ID.test(id)) return null;
  const s = await read();
  const hit: [StoredAsset | null | undefined, BrandAssetKind][] = [
    [s.logo?.id === id ? s.logo : null, "logo"],
    [s.screens.find((a) => a.id === id), "screen"],
    [s.music.find((a) => a.id === id), "music"],
  ];
  for (const [a, kind] of hit) if (a && fs.existsSync(a.file)) return { file: a.file, mime: a.mime, kind, note: a.note };
  return null;
}

/** the kit in words, for the AI director */
export function brandBrief(b: BrandKit): string {
  if (!b.name && !b.about) return "not set up yet: the team hasn't said what the brand is or does";
  return [
    b.name && `name "${b.name}"`,
    b.about && `what it is and does: ${b.about}`,
    b.audience && `audience: ${b.audience}`,
    b.colors.length ? `colours: ${b.colors.join(", ")}` : "",
    b.logo ? "has a logo (the app shows it on the end screen)" : "no logo yet",
  ]
    .filter(Boolean)
    .join("; ");
}
