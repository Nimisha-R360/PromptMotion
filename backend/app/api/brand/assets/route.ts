import { NextResponse } from "next/server";
import { blockedReason } from "@agents/moderation";
import { requireUser } from "@/lib/access";
import { apiError } from "@/lib/api";
import { addBrandAsset, BrandError, type BrandAssetKind } from "@/lib/brand";
import { BRAND_LIMITS } from "@/lib/brand-types";
import { checkAudio, checkImage, FileRejected, PHOTO } from "@/lib/file-check";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES: Record<BrandAssetKind, number> = { logo: 5 * 1024 * 1024, screen: 15 * 1024 * 1024, music: 25 * 1024 * 1024 };
const KINDS: BrandAssetKind[] = ["logo", "screen", "music"];

/**
 * Add to the brand kit: the logo (replaces the old one), a real screenshot of the app with what it shows, or a music
 * track the team may use. Free: nothing is made.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const form = await req.formData().catch(() => null);
  const kind = String(form?.get("kind") ?? "") as BrandAssetKind;
  const file = form?.get("file");
  if (!KINDS.includes(kind)) return apiError(400, "invalid_kind", "Say whether it's the logo, an app screen or music.");
  if (!(file instanceof File)) return apiError(400, "no_file", "Add a file.");
  if (file.size > MAX_BYTES[kind]) return apiError(413, "too_large", `That file is over ${MAX_BYTES[kind] / 1024 / 1024} MB.`);
  const bytes = Buffer.from(await file.arrayBuffer());
  // what it really is (the browser's type isn't trusted), and that it opens: a picture in full, a track that plays
  let type;
  try {
    type = kind === "music" ? await checkAudio(bytes) : await checkImage(bytes, PHOTO);
  } catch (e) {
    if (e instanceof FileRejected) return apiError(415, "unsupported", `That file can't be used: ${e.message}.`);
    throw e;
  }
  // a screen's description goes into the director's prompt; a track is named after its file unless named
  const fallback = kind === "music" ? file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ") : "";
  const note = String(form?.get("note") ?? "").trim().slice(0, BRAND_LIMITS.note) || fallback.slice(0, BRAND_LIMITS.note);
  if (kind === "screen" && !note) return apiError(400, "no_note", "Say what this screen shows, e.g. “Rewards home: the points balance and offers”.");
  if (note) {
    const blocked = await blockedReason(note, "request");
    if (blocked) return apiError(422, "content_blocked", blocked);
  }
  const seconds = "seconds" in type ? type.seconds : null;
  try {
    return NextResponse.json(await addBrandAsset(kind, bytes, { mime: type.mime, ext: type.ext, note, seconds }), { status: 201 });
  } catch (e) {
    if (e instanceof BrandError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
