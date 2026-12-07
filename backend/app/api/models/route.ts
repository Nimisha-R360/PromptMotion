import { NextResponse } from "next/server";
import { publicModels } from "@/lib/admin/catalog";
import { MODEL_KINDS, type ModelKind } from "@/lib/admin/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The models the studio can offer (enabled in the admin console's catalog). ?kind=llm|image|video */
export async function GET(req: Request) {
  const kind = new URL(req.url).searchParams.get("kind");
  return NextResponse.json({ data: await publicModels(MODEL_KINDS.includes(kind as ModelKind) ? (kind as ModelKind) : undefined) });
}
