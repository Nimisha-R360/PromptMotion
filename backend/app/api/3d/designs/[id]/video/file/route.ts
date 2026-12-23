import { apiError } from "@/lib/api";
import { serveFile } from "@/lib/film/serve";
import { signedIn } from "@/lib/studio3d/http";
import { videoFile } from "@/lib/studio3d/video";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The finished walkthrough video (?download to save it). */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    const v = await videoFile(user.id, id);
    return v ? serveFile(req, v.file, "video/mp4", `${v.title}.mp4`, new URL(req.url).searchParams.has("download")) : apiError(404, "not_found", "There is no video yet.");
  });
}
