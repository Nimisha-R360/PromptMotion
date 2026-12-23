import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { DesignError, autosave, saveScene } from "@/lib/studio3d/designs";
import { signedIn } from "@/lib/studio3d/http";
import { parseScene } from "@/lib/studio3d/ops";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Save the scene from the editor: `{ scene, rev }` autosaves it; with `version` (a name, may be empty) it is also kept as
 * a version. `rev` is the save it was made from: a newer one refuses it (409 stale), so two tabs can't overwrite each other.
 */
export async function PUT(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    const body = (await req.json().catch(() => null)) as { scene?: unknown; rev?: unknown; version?: unknown } | null;
    if (!body || typeof body.rev !== "number") return apiError(400, "invalid_body", "Expected { scene, rev }");
    const parsed = parseScene(body.scene);
    if ("error" in parsed) throw new DesignError(422, "invalid_scene", parsed.error);
    if (typeof body.version !== "string") return NextResponse.json(await autosave(user.id, id, parsed.scene, body.rev));
    const d = await saveScene(user.id, id, parsed.scene, body.version.trim() || "saved", body.rev);
    return NextResponse.json({ rev: d.rev, version: d.version });
  });
}
