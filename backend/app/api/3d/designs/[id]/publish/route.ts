import { NextResponse } from "next/server";
import { getBuild, publish, unpublish } from "@/lib/studio3d/build";
import { signedIn } from "@/lib/studio3d/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** The design's play link (null: not published). */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => NextResponse.json({ build: await getBuild(user.id, id) }));
}

/** Publish the design as it is now (the link stays the same). */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => NextResponse.json({ build: await publish(user.id, id) }), { what: "publish", perMinute: 20 });
}

/** Take the play link offline. */
export async function DELETE(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(req, async (user) => {
    await unpublish(user.id, id);
    return NextResponse.json({ build: null });
  });
}
