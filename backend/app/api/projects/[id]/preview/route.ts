import { apiError } from "@/lib/api";
import { composeHtml } from "@/lib/compose";
import { getProject } from "@/lib/data/projects";
import { buildVideoSpec } from "@/lib/video";
import { denyProjectView, withViewCookie } from "@/lib/signed";

export const runtime = "nodejs";

/**
 * HTML preview for the center player. ?scope=slide&index=N (focused loop) or ?scope=all · ?format=web for the web page ·
 * ?edit=1 click-to-edit text · ?bare=1 thumbnail without player controls · ?controls=0 no control bar (the studio
 * timeline plays it) · ?record=1 recording mode for the MP4 export (every designed slide; ?approved=1 only the approved
 * ones; ?captions=0 without captions)
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // the studio's iframe (session cookie) or the MP4 recorder (signed view token, then a cookie for the media it loads)
  const { denied, setCookie } = await denyProjectView(req, id);
  if (denied) return denied;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  const sp = new URL(req.url).searchParams;
  const record = sp.get("record") === "1";
  const scope = record ? (sp.get("approved") === "1" ? "approved" : "all") : sp.get("scope") === "all" ? "all" : "slide";
  const index = Number(sp.get("index") ?? project.currentIndex) || 0;
  const format = record ? "video" : sp.get("format") === "web" ? "web" : "video";
  const spec = await buildVideoSpec(project, scope, index, format, {
    editable: !record && sp.get("edit") === "1",
    linkVideo: true,
    bare: !record && sp.get("bare") === "1",
    controls: record || sp.get("controls") !== "0",
  });
  if (!spec) return apiError(404, "not_found", scope === "approved" ? "No approved slides yet: approve at least one slide (or record the draft)" : "Nothing designed yet");
  if (record) Object.assign(spec, { record: true, autoplay: false, loop: false, focus: undefined, captions: spec.captions && sp.get("captions") !== "0" });
  return withViewCookie(
    new Response(composeHtml(spec), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }),
    setCookie,
  );
}
