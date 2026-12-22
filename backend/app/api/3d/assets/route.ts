import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { listAssets } from "@/lib/studio3d/assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The 3D asset library (curated CC0 models): ids, names, sizes and file URLs. */
export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  return NextResponse.json({ data: listAssets() });
}
