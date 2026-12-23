import { apiError } from "@/lib/api";
import { serveFile } from "@/lib/film/serve";
import { signedIn } from "@/lib/studio3d/http";
import { mediaPath, mediaRow } from "@/lib/studio3d/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** One of the user's files (?download to save it). */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    const r = await mediaRow(user.id, id);
    if (!r?.file || r.status !== "done") return apiError(404, "not_found", "That file doesn't exist.");
    return serveFile(req, mediaPath(r.file), r.mime!, `${r.name}.${r.file.split(".").pop()}`, new URL(req.url).searchParams.has("download"));
  });
}
