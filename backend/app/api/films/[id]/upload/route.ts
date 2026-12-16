import fs from "node:fs";
import { denyFilm } from "@/lib/access";
import path from "node:path";
import { nanoid } from "nanoid";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { checkImage, FileRejected, PHOTO } from "@/lib/file-check";
import { chooseItem, filmDir, getFilm, insertItem } from "@/lib/film/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 15 * 1024 * 1024;

/**
 * A photo of a real product, person or place, as a character's look (free). It's used as is in the shots, or as the
 * reference when its look is made with a model (e.g. the product drawn in the film's style).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: a film is only for its owner (lib/access.ts)
  const access = await denyFilm(req, id);
  if (access instanceof Response) return access;
  const film = await getFilm(id);
  if (!film) return apiError(404, "not_found", "Film not found");
  const form = await req.formData().catch(() => null);
  const target = String(form?.get("target") ?? "");
  const file = form?.get("file");
  if (!film.plan?.characters.some((c) => c.id === target)) return apiError(400, "invalid_target", "Choose which character or product the photo is of.");
  if (!(file instanceof File)) return apiError(400, "no_file", "Add a photo.");
  if (file.size > MAX_BYTES) return apiError(413, "too_large", "That photo is over 15 MB.");
  const bytes = Buffer.from(await file.arrayBuffer());
  // what it really is (the browser's type isn't trusted), and that it opens in full at a usable size
  let kind;
  try {
    kind = await checkImage(bytes, PHOTO);
  } catch (e) {
    if (e instanceof FileRejected) return apiError(415, "unsupported", `That photo can't be used: ${e.message}.`);
    throw e;
  }
  const dest = path.join(filmDir(id), `upload-${nanoid(10)}.${kind.ext}`);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  await fs.promises.writeFile(dest, bytes);
  const row = await insertItem({ filmId: id, kind: "look", target, status: "done", source: "upload", model: null, prompt: file.name.slice(0, 120), file: dest, mime: kind.mime });
  await chooseItem(id, row.id);
  return NextResponse.json(await getFilm(id), { status: 201 });
}
