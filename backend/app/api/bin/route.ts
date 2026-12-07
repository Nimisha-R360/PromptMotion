import { NextResponse } from "next/server";
import { purgeBin } from "@/lib/bin";
import { BIN_DAYS, listBin } from "@/lib/data/projects";

export const runtime = "nodejs";

/** The Bin: deleted videos, restorable for 30 days (expired ones are removed first). */
export async function GET() {
  await purgeBin().catch(() => 0);
  return NextResponse.json({ data: await listBin(), days: BIN_DAYS });
}
