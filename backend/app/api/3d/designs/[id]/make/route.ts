import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { signedIn } from "@/lib/studio3d/http";
import { startMake } from "@/lib/studio3d/make";
import type { Make } from "@/lib/studio3d/scene-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Make a texture, model, clip or cinematic on Kie.ai: `{ make, prompt, target?, options, credits, frame? }`. `credits` is
 * the estimate the user confirmed (-1: the price isn't known); `frame` the camera's view as a data URL (cinematic).
 */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  return signedIn(
    req,
    async (user) => {
      const b = (await req.json().catch(() => null)) as { make?: unknown; prompt?: unknown; target?: unknown; options?: unknown; credits?: unknown; frame?: unknown } | null;
      if (typeof b?.make !== "string" || typeof b.prompt !== "string" || typeof b.credits !== "number") return apiError(400, "invalid_body", "Expected { make, prompt, credits }");
      const frame = typeof b.frame === "string" ? /^data:image\/(?:jpeg|png);base64,(.+)$/.exec(b.frame)?.[1] : undefined;
      const media = await startMake(user.id, {
        designId: id,
        make: b.make as Make,
        prompt: b.prompt,
        target: typeof b.target === "string" ? b.target.slice(0, 40) : null,
        options: b.options,
        confirmed: b.credits,
        frame: frame ? Buffer.from(frame, "base64") : null,
      });
      return NextResponse.json(media, { status: 202 });
    },
    { what: "make", perMinute: 10 },
  );
}
