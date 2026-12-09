import { NextResponse } from "next/server";
import { requireUserOrAdmin } from "@/lib/access";
import { mediaStatus } from "@agents/generate";

export const runtime = "nodejs";

/** Which service makes images and video clips, and whether each can run right now (the chat's output selector). */
export async function GET(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  return NextResponse.json(await mediaStatus());
}
