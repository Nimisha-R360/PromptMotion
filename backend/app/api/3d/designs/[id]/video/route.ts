import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { getDesign } from "@/lib/studio3d/designs";
import { signedIn } from "@/lib/studio3d/http";
import { startVideo, stopVideo, videoJob } from "@/lib/studio3d/video";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const maxDuration = 600;
type Ctx = { params: Promise<{ id: string }> };

/** The walkthrough video: being made, finished, or null. */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => NextResponse.json({ job: await videoJob(user.id, id) }));
}

/** Make a walkthrough video: `{ seconds, height }`. */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    const body = (await req.json().catch(() => ({}))) as { seconds?: unknown; height?: unknown };
    await startVideo(user.id, id, Number(body.seconds), Number(body.height));
    return NextResponse.json({ job: await videoJob(user.id, id) }, { status: 202 });
  });
}

/** Stop making it. */
export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => ((await getDesign(user.id, id)) ? NextResponse.json({ stopped: stopVideo(id) }) : apiError(404, "not_found", "Design not found")));
}
