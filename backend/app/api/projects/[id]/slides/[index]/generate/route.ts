import { z } from "zod";
import { apiError, sse } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { startJob } from "@/lib/jobs";
import { addMessage, getProject } from "@/lib/data/projects";
import { ActionError, designScene } from "@agents/actions";
import { setActivity } from "@agents/llm";
import { trackPrompt } from "@agents/usage";

export const runtime = "nodejs";
// an image / video slide waits for the generator (can take minutes)
export const maxDuration = 5400;

const Body = z.object({ feedback: z.string().trim().max(2000).optional() });
type Ctx = { params: Promise<{ id: string; index: string }> };

/** Design (or redesign with feedback) one slide — streamed as SSE. Follows the project's output mode (slides / image / video). */
export async function POST(req: Request, { params }: Ctx) {
  const { id, index: idxStr } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const index = Number(idxStr);
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  if (!Number.isInteger(index) || !project.slides[index]) return apiError(404, "not_found", "Slide not found");
  if (project.stage !== "designing" && project.stage !== "complete") return apiError(409, "invalid_stage", "Approve the outline first");
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return apiError(400, "invalid_body", "Invalid feedback");
  const feedback = parsed.data.feedback || undefined;
  // one running job per project (durable, across server instances); the work survives a dropped stream
  const job = await startJob(id, "slide", `Designing slide ${index + 1}…`);
  if (!job) return apiError(409, "busy", "A generation is already running for this project");

  return sse(async (send) => {
    const started = Date.now();
    const beat = setInterval(() => send("progress", { tokens: 0, elapsed: Math.round((Date.now() - started) / 1000) }), 2000);
    try {
      await job.run(async () => {
        if (feedback) await addMessage(id, "user", "text", feedback, { index });
        await trackPrompt(id, () =>
          designScene(id, index, feedback, {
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
    } catch (e) {
      // e.g. the image / video generator isn't set up: say so in the chat (like the agent route)
      if (!(e instanceof ActionError)) throw e;
      await addMessage(id, "assistant", "text", e.message);
      send("done", await getProject(id));
    } finally {
      clearInterval(beat);
      setActivity(null);
    }
  });
}
