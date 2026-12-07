import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The signed-in user (401 when the session is missing or has ended). */
export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in again.");
  return NextResponse.json({ user });
}
