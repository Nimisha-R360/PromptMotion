import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { AuthError, sessionCookie, signIn } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ email: z.string().max(200), password: z.string().max(200) });

/** Sign in: { token, user, expiresAt }. */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", "Enter your email and password.");
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
  try {
    const session = await signIn(parsed.data.email, parsed.data.password, ip);
    // the cookie lets the browser load previews, media and downloads of the user's own projects (GET only)
    return NextResponse.json(session, { headers: { "set-cookie": sessionCookie(session.token, session.expiresAt) } });
  } catch (e) {
    if (e instanceof AuthError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
