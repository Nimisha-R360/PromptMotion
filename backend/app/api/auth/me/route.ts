import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { sessionCookie, sessionExpiry, sessionToken, userFromRequest } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The signed-in user (401 when the session is missing or has ended). */
export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in again.");
  // a session from before the cookie existed (or a cleared cookie) gets it here: the app calls this when it starts
  const token = sessionToken(req);
  const expires = token ? await sessionExpiry(token) : null;
  return NextResponse.json({ user }, expires ? { headers: { "set-cookie": sessionCookie(token, expires) } } : undefined);
}
