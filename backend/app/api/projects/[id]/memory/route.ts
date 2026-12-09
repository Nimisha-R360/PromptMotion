import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { getProject } from "@/lib/data/projects";
import { getWindow, listMemories, listSignals } from "@/lib/data/memory";

export const runtime = "nodejs";

/** What the agent remembers about this project: long-term memories, learned signals and the rolling summary. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  if (!(await getProject(id))) return apiError(404, "not_found", "Project not found");
  const [memories, signals, window] = await Promise.all([listMemories({ projectId: id }), listSignals(id), getWindow(id)]);
  return NextResponse.json({ memories, signals, summary: window.summary, window: { messages: window.messages.length, version: window.version } });
}
