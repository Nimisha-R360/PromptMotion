import { NextResponse } from "next/server";
import { requireUserOrAdmin } from "@/lib/access";
import { llmStatus, warmUp } from "@agents/llm";
import { DESIGNER_SYSTEM } from "@agents/designer/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Model status + what it is doing right now (thinking / planning / designing …). Also pre-reads the design guide in the background. */
export async function GET(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  const status = await llmStatus(DESIGNER_SYSTEM);
  // pre-read the design guide so the first design request only pays for its own tokens
  if (status.online && !status.warm && !status.activity) void warmUp(DESIGNER_SYSTEM);
  return NextResponse.json(status);
}
