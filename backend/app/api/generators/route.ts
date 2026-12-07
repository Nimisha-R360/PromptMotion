import { NextResponse } from "next/server";
import { mediaStatus } from "@agents/generate";

export const runtime = "nodejs";

/** Which service makes images and video clips, and whether each can run right now (the chat's output selector). */
export async function GET() {
  return NextResponse.json(await mediaStatus());
}
