import fs from "node:fs";
import { denyFilm } from "@/lib/access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { chooseItem, deleteItem, getFilm, getItem } from "@/lib/film/data";
import { syncFilmSlides } from "@/lib/film/project-link";

/** the shot's slide in the film's project shows the chosen version (done before answering, so a reload shows it) */
const syncProject = (filmId: string) => syncFilmSlides(filmId).catch((e) => console.warn(`[film] ${filmId}: project slides not updated:`, (e as Error).message));
import { serveFile } from "@/lib/film/serve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; item: string }> };

/** an item's picture / clip / voice */
export async function GET(req: Request, { params }: Ctx) {
  const { id, item } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  const row = await getItem(id, item);
  if (!row?.file || !fs.existsSync(row.file)) return apiError(404, "not_found", "Not found");
  return serveFile(req, row.file, row.mime ?? "application/octet-stream", `${row.kind}-${row.id}${row.file.slice(row.file.lastIndexOf("."))}`);
}

/** choose this version for its character / shot */
export async function PATCH(req: Request, { params }: Ctx) {
  const { id, item } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  const body = z.object({ chosen: z.literal(true) }).safeParse(await req.json().catch(() => null));
  if (!body.success) return apiError(400, "invalid_body", "Send { chosen: true }");
  if (!(await chooseItem(id, item))) return apiError(404, "not_found", "Only a finished version can be chosen");
  await syncProject(id);
  return NextResponse.json(await getFilm(id));
}

/** delete a version (not one that is still being made) */
export async function DELETE(req: Request, { params }: Ctx) {
  const { id, item } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  if (!(await deleteItem(id, item))) return apiError(404, "not_found", "Not found (or still being made)");
  await syncProject(id);
  return NextResponse.json(await getFilm(id));
}
