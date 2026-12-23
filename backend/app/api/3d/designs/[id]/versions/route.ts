import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { getDesign, listVersions, restoreVersion } from "@/lib/studio3d/designs";
import { signedIn } from "@/lib/studio3d/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The design's saved versions, newest first. */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => ((await getDesign(user.id, id)) ? NextResponse.json({ data: await listVersions(id) }) : apiError(404, "not_found", "Design not found")));
}

/** Go back to a version: `{ version, rev }`. */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    const body = (await req.json().catch(() => null)) as { version?: unknown; rev?: unknown } | null;
    if (typeof body?.version !== "number" || typeof body.rev !== "number") return apiError(400, "invalid_body", "Expected { version, rev }");
    return NextResponse.json(await restoreVersion(user.id, id, body.version, body.rev));
  });
}
