import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { latestJob } from "@/lib/jobs";
import { getProject, insertSlideAfter, restoreSlideAt, snapshotSlide, updateProject, type SlideSnapshot } from "@/lib/data/projects";
import { ActionError, deleteSlides, moveSlide, type Reporter } from "@agents/actions";
import { layoutFromFeedback } from "@agents/designer";
import { blockedReason } from "@agents/moderation";
import type { SlideBrief } from "@/lib/types";

export const runtime = "nodejs";

/**
 * Timeline edits (the studio's Flow-style timeline under the player): reorder a clip, duplicate it, or remove it.
 * No model call. Trimming a clip's length uses the slide PATCH (`duration`).
 * Undo: a removal answers with a `restoreToken`; `restore` with that token puts the slide back (design, status and
 * history) — the removed slide is kept on the server, so the client never sends slide content.
 * Add (the timeline's +): a new slide goes in after `after`, not designed yet — from the user's description, or (none)
 * the next slide of the story. The client then designs it with the usual slide generate route.
 */
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), index: z.number().int().min(0), to: z.number().int().min(0) }),
  z.object({ op: z.literal("duplicate"), index: z.number().int().min(0) }),
  z.object({ op: z.literal("delete"), index: z.number().int().min(0) }),
  z.object({ op: z.literal("restore"), index: z.number().int().min(0), token: z.string().min(1).max(64) }),
  z.object({ op: z.literal("add"), after: z.number().int().min(-1), prompt: z.string().trim().max(2000).optional() }),
]);

/** removed slides kept for undo (in memory, newest last; survives dev hot reloads) */
const TRASH_MAX = 200;
type Trashed = { projectId: string; slide: SlideSnapshot };
const g = globalThis as { __pmTimelineTrash?: Map<string, Trashed> };
const trash = (g.__pmTimelineTrash ??= new Map());
function keep(projectId: string, slide: SlideSnapshot) {
  const token = crypto.randomUUID();
  trash.set(token, { projectId, slide });
  while (trash.size > TRASH_MAX) trash.delete(trash.keys().next().value!);
  return token;
}

const quiet: Reporter = { status: () => {} };

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  // slide positions change: never while the AI is working on a slide of this project
  if ((await latestJob(id))?.status === "running") return apiError(409, "busy", "The AI is working on this video: edit the timeline when it's done.");
  const body = parsed.data;

  if (body.op === "restore") {
    const t = trash.get(body.token);
    if (!t || t.projectId !== id) return apiError(410, "gone", "That slide can't be restored anymore");
    if (body.index > project.slides.length) return apiError(409, "invalid_edit", "The slides changed since: nothing to undo there");
    trash.delete(body.token);
    await restoreSlideAt(id, body.index, t.slide);
    await updateProject(id, { currentIndex: body.index, ...(project.stage === "complete" && t.slide.status !== "approved" ? { stage: "designing" as const } : {}) });
    return NextResponse.json(await getProject(id));
  }

  if (body.op === "add") {
    if (project.stage !== "designing" && project.stage !== "complete") return apiError(409, "invalid_stage", "Approve the outline first");
    if (body.after >= project.slides.length) return apiError(404, "not_found", "Slide not found");
    const prompt = body.prompt || undefined;
    // content safety: a harmful description never becomes a slide
    const blocked = await blockedReason(prompt, "request");
    if (blocked) return apiError(422, "content_blocked", blocked);
    const before = project.slides[body.after];
    const prevTitle = before?.spec?.title ?? before?.brief.title;
    const brief: SlideBrief = prompt
      ? { title: prompt.split(/[.\n!?]/)[0].trim().slice(0, 80) || prompt.slice(0, 80), goal: prompt, layout: layoutFromFeedback(prompt) }
      : {
          title: "Next slide",
          goal: `Continue the video's story with the next logical slide${prevTitle ? ` after “${prevTitle}”` : ""}: something the other slides don't cover yet.`,
        };
    const at = body.after + 1;
    await restoreSlideAt(id, at, { brief, spec: null, status: "pending", revision: 0, history: [] });
    await updateProject(id, { currentIndex: at, ...(project.stage === "complete" ? { stage: "designing" as const } : {}) });
    return NextResponse.json(await getProject(id));
  }

  if (!project.slides[body.index]) return apiError(404, "not_found", "Slide not found");

  let restoreToken: string | undefined;
  try {
    if (body.op === "move") await moveSlide(id, body.index, body.to, quiet);
    else if (body.op === "delete") {
      const snap = await snapshotSlide(id, body.index);
      await deleteSlides(id, [body.index], quiet);
      if (snap) restoreToken = keep(id, snap);
    } else {
      const slide = project.slides[body.index];
      if (!slide.spec) return apiError(409, "not_designed", "Design this slide before duplicating it");
      // the copy goes right after the original, in review like any new design
      await insertSlideAfter(id, body.index, { ...slide.brief }, { ...slide.spec });
      await updateProject(id, { currentIndex: body.index + 1, ...(project.stage === "complete" ? { stage: "designing" as const } : {}) });
    }
  } catch (e) {
    if (e instanceof ActionError) return apiError(409, "invalid_edit", e.message);
    throw e;
  }
  return NextResponse.json(restoreToken ? { ...(await getProject(id)), restoreToken } : await getProject(id));
}
