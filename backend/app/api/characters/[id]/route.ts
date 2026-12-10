import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { CharacterError, deleteCharacter, imageFromUpload, updateCharacter } from "@/lib/characters";
import { blockedReason } from "@agents/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Edit a character (multipart: any of `name`, `description`, `image` file; `removeImage=1` drops the image). */
export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use characters.");
  const form = await req.formData().catch(() => null);
  if (!form) return apiError(400, "invalid_body", "Expected multipart/form-data");
  const name = form.has("name") ? String(form.get("name")) : undefined;
  const description = form.has("description") ? String(form.get("description")) : undefined;
  const voice = form.has("voice") ? String(form.get("voice")) || null : undefined;
  const info = form.has("info") ? String(form.get("info")) : undefined;
  const blocked = await blockedReason([name, description, info].filter(Boolean).join("\n"), "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  const file = form.get("image");
  try {
    const image = file instanceof File && file.size ? await imageFromUpload(file) : form.get("removeImage") === "1" ? null : undefined;
    return NextResponse.json(await updateCharacter(user.id, id, { name, description, voice, info, image }));
  } catch (e) {
    if (e instanceof CharacterError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}

/** Delete a character and its reference image. */
export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use characters.");
  if (!(await deleteCharacter(user.id, id))) return apiError(404, "not_found", "Character not found");
  return new Response(null, { status: 204 });
}
