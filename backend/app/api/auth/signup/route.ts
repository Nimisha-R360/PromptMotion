import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { AuthError, signUp } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ name: z.string().max(200), email: z.string().max(200), password: z.string().max(200) });

/** Create an account and sign in: { token, user, expiresAt }. */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", "Enter your name, email and a password.");
  try {
    return NextResponse.json(await signUp(parsed.data.name, parsed.data.email, parsed.data.password), { status: 201 });
  } catch (e) {
    if (e instanceof AuthError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
