import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { playBundle } from "@/lib/studio3d/build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

/** A published build: its scene and where its files are. Public: the token is the key. */
export async function GET(_req: Request, { params }: Ctx) {
  const bundle = await playBundle((await params).token);
  return bundle ? NextResponse.json(bundle, { headers: { "cache-control": "no-store" } }) : apiError(404, "not_found", "This game doesn't exist, or it was taken offline.");
}
