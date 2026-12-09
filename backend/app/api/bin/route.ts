import { NextResponse } from "next/server";
import { purgeBin } from "@/lib/bin";
import { BIN_DAYS, listBin } from "@/lib/data/projects";
import { requireUser } from "@/lib/access";

export const runtime = "nodejs";

/** The Bin: deleted videos, restorable for 30 days (expired ones are removed first). */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  await purgeBin().catch(() => 0);
  return NextResponse.json({ data: await listBin(user.id), days: BIN_DAYS });
}
