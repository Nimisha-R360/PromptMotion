import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { login, LoginError } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ email: z.string().trim().min(1).max(200), password: z.string().min(1).max(200) });

/** Admin sign-in: email + password → a session token (send it as `x-admin-token`). */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", "Enter an email and a password.");
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
  try {
    return NextResponse.json(await login(parsed.data.email, parsed.data.password, ip));
  } catch (e) {
    if (e instanceof LoginError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
