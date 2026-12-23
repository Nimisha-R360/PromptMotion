import "server-only";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import { nanoid } from "nanoid";
import { exec, one } from "@/lib/db";
import { ASSETS_DIR, assetEntry } from "./assets";
import { DesignError, getDesign } from "./designs";
import { mediaPath, mediaRows } from "./media";
import { sceneFrom } from "./ops";
import { EMPTY_SCENE, MY_ASSET, filesUsed, looksUsed, type Build, type GameBundle, type Scene } from "./scene-types";

/**
 * 3D Studio · Build: a finished scene that runs on its own. Published, it plays at /play/<token>; downloaded, it is a
 * folder with the player (client/player.html, built with Vite), game.json and only the files the scene uses.
 */

const CLIENT = path.join(process.cwd(), "..", "client");
/** the built player (npm run build:player in client/) */
const PLAYER_DIR = path.join(process.cwd(), "runtime-dist", "studio3d-player");
const SOURCES = [path.join(CLIENT, "src/components/studio3d/engine"), path.join(CLIENT, "src/player-main.tsx"), path.join(CLIENT, "player.html"), path.join(process.cwd(), "lib/studio3d/scene-types.ts"), path.join(process.cwd(), "lib/studio3d/looks.ts"), path.join(process.cwd(), "lib/studio3d/scene-math.ts")];

export interface BuildFile {
  /** where it is in the build, e.g. "files/media/abc.glb" */
  to: string;
  /** where it is on this server */
  from: string;
}

/** The files a scene needs, and the map the player looks them up in (an id → its path in the build). */
export async function filesOf(userId: string, scene: Scene): Promise<{ files: BuildFile[]; urls: Record<string, string> }> {
  const { assets, media } = filesUsed(scene);
  const files: BuildFile[] = [];
  const urls: Record<string, string> = {};
  for (const id of assets) {
    const a = assetEntry(id);
    if (!a) continue;
    const dir = path.join(ASSETS_DIR, a.dir);
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true, recursive: true })) {
      if (!e.isFile()) continue;
      const from = path.join(e.parentPath, e.name);
      files.push({ to: path.posix.join("files/library", path.relative(ASSETS_DIR, from)), from });
    }
    urls[id] = path.posix.join("files/library", a.file);
  }
  for (const [key, file] of looksUsed(scene)) {
    const from = path.join(ASSETS_DIR, file);
    if (!fs.existsSync(from)) continue;
    const to = path.posix.join("files/library", file);
    files.push({ to, from });
    urls[key] = to;
  }
  for (const r of await mediaRows(userId, media)) {
    if (!r.file) continue;
    const to = `files/${r.file}`;
    files.push({ to, from: mediaPath(r.file) });
    urls[r.kind === "model" ? MY_ASSET + r.id : r.id] = to;
  }
  return { files, urls };
}

// ───────────── play links ─────────────

interface BuildRow {
  token: string;
  user_id: string;
  title: string;
  scene: unknown;
  version: number;
  published_at: string;
}
const toBuild = (r: BuildRow): Build => ({ token: r.token, title: r.title, version: r.version, publishedAt: r.published_at });

export async function getBuild(userId: string, designId: string): Promise<Build | null> {
  const r = await one<BuildRow>(`SELECT * FROM studio3d_builds WHERE design_id = $1 AND user_id = $2`, [designId, userId]);
  return r && toBuild(r);
}

/** Publish the design as it is now; the link stays the same when it is published again. */
export async function publish(userId: string, designId: string): Promise<Build> {
  const d = await getDesign(userId, designId);
  if (!d) throw new DesignError(404, "not_found", "Design not found");
  if (!d.scene.objects.length) throw new DesignError(409, "empty", "There is nothing in the scene yet.");
  const r = await one<BuildRow>(
    `INSERT INTO studio3d_builds (token, design_id, user_id, title, scene, version) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     ON CONFLICT (design_id) DO UPDATE SET title = excluded.title, scene = excluded.scene, version = excluded.version, published_at = now() RETURNING *`,
    [nanoid(21), designId, userId, d.title, JSON.stringify(d.scene), d.version],
  );
  return toBuild(r!);
}

/** Take the play link offline. */
export const unpublish = (userId: string, designId: string) => exec(`DELETE FROM studio3d_builds WHERE design_id = $1 AND user_id = $2`, [designId, userId]);

const published = (token: string) => one<BuildRow>(`SELECT * FROM studio3d_builds WHERE token = $1`, [token]);

/** What the play page loads (anyone with the link). */
export async function playBundle(token: string): Promise<GameBundle | null> {
  const r = await published(token);
  if (!r) return null;
  const scene = sceneFrom(r.scene, EMPTY_SCENE);
  const { urls } = await filesOf(r.user_id, scene);
  const at = (p: string) => `/api/3d/play/${token}/${p.split("/").map(encodeURIComponent).join("/")}`;
  return { title: r.title, scene, files: Object.fromEntries(Object.entries(urls).map(([k, p]) => [k, at(p)])) };
}

/** A file of a published build: only the ones its scene uses. */
export async function playFile(token: string, parts: string[]): Promise<string | null> {
  const r = await published(token);
  if (!r) return null;
  const { files } = await filesOf(r.user_id, sceneFrom(r.scene, EMPTY_SCENE));
  return files.find((f) => f.to === parts.join("/"))?.from ?? null;
}

// ───────────── a build as a folder ─────────────

async function newest(p: string): Promise<number> {
  const s = await fs.promises.stat(p).catch(() => null);
  if (!s) return 0;
  if (!s.isDirectory()) return s.mtimeMs;
  return Math.max(0, ...(await Promise.all((await fs.promises.readdir(p)).map((f) => newest(path.join(p, f))))));
}

let building: Promise<void> | null = null;
/** The player's files. Built when they are missing (in development also when its source has changed). */
async function playerFiles(): Promise<BuildFile[]> {
  const index = path.join(PLAYER_DIR, "player.html");
  const built = await newest(index);
  const vite = path.join(CLIENT, "node_modules/vite/bin/vite.js");
  const stale = !built || (process.env.NODE_ENV !== "production" && Math.max(...(await Promise.all(SOURCES.map(newest)))) > built);
  if (stale) {
    if (!fs.existsSync(vite)) {
      if (!built) throw new DesignError(503, "no_player", "The player hasn't been built on this server. Run `npm run build:player` in the client folder.");
    } else {
      building ??= promisify(execFile)(process.execPath, [vite, "build", "--config", "vite.player.config.ts"], { cwd: CLIENT, timeout: 240_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, NODE_ENV: "production" } })
        .then(() => undefined)
        .finally(() => (building = null));
      try {
        await building;
      } catch (e) {
        console.error("[studio3d] building the player failed:", (e as { stderr?: string }).stderr || e);
        throw new DesignError(500, "player_failed", "The player couldn't be built. The server's log says why.");
      }
    }
  }
  const all = await fs.promises.readdir(PLAYER_DIR, { withFileTypes: true, recursive: true });
  return all
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .map((from) => ({ from, to: path.relative(PLAYER_DIR, from).split(path.sep).join("/") }))
    .map((f) => (f.to === "player.html" ? { ...f, to: "index.html" } : f));
}

/** Everything a design needs to run on its own: its files, and game.json. */
export async function buildFolder(userId: string, designId: string): Promise<{ title: string; files: BuildFile[]; game: string }> {
  const d = await getDesign(userId, designId);
  if (!d) throw new DesignError(404, "not_found", "Design not found");
  if (!d.scene.objects.length) throw new DesignError(409, "empty", "There is nothing in the scene yet.");
  const [{ files, urls }, player] = [await filesOf(userId, d.scene), await playerFiles()];
  const bundle: GameBundle = { title: d.title, scene: d.scene, files: urls };
  return { title: d.title, files: [...player, ...files], game: JSON.stringify(bundle) };
}

const README = `This is a web build made with Prompt Motion's 3D Studio.

To put it online: upload everything in this folder to any static web host (or upload the .zip to itch.io as an HTML game).
To try it on your computer: browsers don't run it straight from a folder, so start a small web server in it, for example
  npx serve
or
  python3 -m http.server
and open the address it prints.
`;

/** The build as a .zip, streamed. */
export async function buildZip(userId: string, designId: string): Promise<{ name: string; stream: NodeJS.ReadableStream }> {
  const b = await buildFolder(userId, designId);
  const zip = new JSZip();
  for (const f of b.files) zip.file(f.to, fs.createReadStream(f.from), { compression: /\.(html|js|css|gltf|bin|wasm)$/.test(f.to) ? "DEFLATE" : "STORE" });
  zip.file("game.json", b.game, { compression: "DEFLATE" });
  zip.file("README.txt", README);
  const name = `${b.title.replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-").toLowerCase() || "game"}.zip`;
  return { name, stream: zip.generateNodeStream({ streamFiles: true }) };
}
