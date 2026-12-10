import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { CharacterError, createCharacter, imageFromUpload, listCharacters } from "@/lib/characters";
import { blockedReason } from "@agents/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The signed-in user's characters. */
export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use characters.");
  return NextResponse.json({ data: await listCharacters(user.id) });
}

/** Create a character (multipart: `name`, `description`, optional `voice`, `info` and `image` file). */
export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use characters.");
  const form = await req.formData().catch(() => null);
  if (!form) return apiError(400, "invalid_body", "Expected multipart/form-data");
  const name = String(form.get("name") ?? "");
  const description = String(form.get("description") ?? "");
  const voice = String(form.get("voice") ?? "") || null;
  const info = String(form.get("info") ?? "");
  const blocked = await blockedReason(`${name}\n${description}\n${info}`.trim(), "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  const file = form.get("image");
  try {
    const image = file instanceof File && file.size ? await imageFromUpload(file) : undefined;
    return NextResponse.json(await createCharacter(user.id, { name, description, voice, info, image }), { status: 201 });
  } catch (e) {
    if (e instanceof CharacterError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
