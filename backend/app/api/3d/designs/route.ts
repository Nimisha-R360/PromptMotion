import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { DesignError, createDesign, listDesigns } from "@/lib/studio3d/designs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 3D Studio: the signed-in user's designs, newest first. */
export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  return NextResponse.json({ data: await listDesigns(user.id) });
}

/** Create an empty design: `{ title? }`. */
export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  const body = (await req.json().catch(() => ({}))) as { title?: unknown };
  try {
    return NextResponse.json(await createDesign(user.id, typeof body.title === "string" ? body.title : ""), { status: 201 });
  } catch (e) {
    if (e instanceof DesignError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
