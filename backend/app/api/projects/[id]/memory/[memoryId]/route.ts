import { apiError } from "@/lib/api";
import { deleteMemories } from "@/lib/data/memory";

export const runtime = "nodejs";

/** Delete one memory (logged in memory_events as a user action). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string; memoryId: string }> }) {
  const { id, memoryId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(memoryId)) return apiError(400, "invalid_id", "Invalid memory id");
  if (!(await deleteMemories({ projectId: id }, [memoryId], "user"))) return apiError(404, "not_found", "Memory not found");
  return new Response(null, { status: 204 });
}
