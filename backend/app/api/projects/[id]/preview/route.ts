import { apiError } from "@/lib/api";
import { composeHtml } from "@/lib/compose";
import { getProject } from "@/lib/data/projects";
import { buildVideoSpec } from "@/lib/video";

export const runtime = "nodejs";

/** HTML preview for the center player. ?scope=slide&index=N (focused loop) or ?scope=all · ?format=web for the web page · ?edit=1 click-to-edit text · ?bare=1 thumbnail without player controls · ?controls=0 no control bar (the studio timeline plays it) */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  const sp = new URL(req.url).searchParams;
  const scope = sp.get("scope") === "all" ? "all" : "slide";
  const index = Number(sp.get("index") ?? project.currentIndex) || 0;
  const format = sp.get("format") === "web" ? "web" : "video";
  const spec = await buildVideoSpec(project, scope, index, format, { editable: sp.get("edit") === "1", linkVideo: true, bare: sp.get("bare") === "1", controls: sp.get("controls") !== "0" });
  if (!spec) return apiError(404, "not_found", "Nothing designed yet");
  return new Response(composeHtml(spec), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
