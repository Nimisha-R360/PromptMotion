import fs from "node:fs";
import { denyFilm } from "@/lib/access";
import path from "node:path";
import { nanoid } from "nanoid";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { chooseItem, filmDir, getFilm, insertItem } from "@/lib/film/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 15 * 1024 * 1024;

/** what the file really is, from its first bytes (the browser's type isn't trusted) */
function sniff(b: Buffer): { mime: string; ext: string } | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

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
  const kind = sniff(bytes);
  if (!kind) return apiError(415, "unsupported", "Use a JPG, PNG or WebP photo.");
  const dest = path.join(filmDir(id), `upload-${nanoid(10)}.${kind.ext}`);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  await fs.promises.writeFile(dest, bytes);
  const row = await insertItem({ filmId: id, kind: "look", target, status: "done", source: "upload", model: null, prompt: file.name.slice(0, 120), file: dest, mime: kind.mime });
  await chooseItem(id, row.id);
  return NextResponse.json(await getFilm(id), { status: 201 });
}
