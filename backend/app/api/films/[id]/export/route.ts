import fs from "node:fs";
import { denyFilm } from "@/lib/access";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { getFilm } from "@/lib/film/data";
import { exportFile, exportFilm } from "@/lib/film/export";
import { FilmError } from "@/lib/film/generate";
import { serveFile } from "@/lib/film/serve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;
type Ctx = { params: Promise<{ id: string }> };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "film";

/** put the film together: the chosen clips in order, the narration, captions (free: made on this server) */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  try {
    const r = await exportFilm(id);
    return NextResponse.json({ seconds: r.seconds, bytes: r.bytes, shots: r.shots, missing: r.missing, warnings: r.warnings, url: `/api/films/${id}/export?v=${Date.now()}` });
  } catch (e) {
    if (e instanceof FilmError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}

/** the finished film (?download=1: as a download) */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  const film = await getFilm(id);
  const file = exportFile(id);
  if (!film || !fs.existsSync(file)) return apiError(404, "not_found", "Not put together yet");
  return serveFile(req, file, "video/mp4", `${slug(film.title)}.mp4`, new URL(req.url).searchParams.has("download"));
}
