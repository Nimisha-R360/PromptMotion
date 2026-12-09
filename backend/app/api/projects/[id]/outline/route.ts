import { z } from "zod";
import { apiError, sse } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { startJob } from "@/lib/jobs";
import { addMessage, getProject } from "@/lib/data/projects";
import { planOutline } from "@agents/actions";
import { setActivity } from "@agents/llm";
import { trackPrompt } from "@agents/usage";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ feedback: z.string().trim().max(2000).optional() });

/** Generate (or revise with feedback) the slide outline — streamed as SSE. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  if (project.mode !== "prompt") return apiError(409, "invalid_stage", "Uploaded projects use their own slides as the outline");
  if (project.stage !== "outline" && project.stage !== "outline_review") return apiError(409, "invalid_stage", "The outline is already approved");
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return apiError(400, "invalid_body", "Invalid feedback");
  const feedback = parsed.data.feedback || undefined;
  // one running job per project (durable, across server instances); the work survives a dropped stream
  const job = await startJob(id, "outline", feedback ? "Revising the outline…" : "Planning the video…");
  if (!job) return apiError(409, "busy", "A generation is already running for this project");

  return sse(async (send) => {
    const started = Date.now();
    const beat = setInterval(() => send("progress", { tokens: 0, elapsed: Math.round((Date.now() - started) / 1000) }), 2000);
    try {
      await job.run(async () => {
        if (feedback) await addMessage(id, "user", "text", feedback);
        await trackPrompt(id, () =>
          planOutline(id, feedback, {
            status: (phase, text) => {
              setActivity({ projectId: id, phase, label: text });
              job.setLabel(text);
              send("status", { text, phase });
            },
            progress: (tokens) => send("progress", { tokens }),
          }),
        );
        send("done", await getProject(id));
      });
    } finally {
      clearInterval(beat);
      setActivity(null);
    }
  });
}
