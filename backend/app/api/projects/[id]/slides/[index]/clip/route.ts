import { z } from "zod";
import { apiError, sse } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { startJob } from "@/lib/jobs";
import { addMessage, getProject } from "@/lib/data/projects";
import { ActionError, generateMedia } from "@agents/actions";
import { withUsage } from "@agents/usage";
import { setActivity } from "@agents/llm";

export const runtime = "nodejs";
// a clip takes minutes on a GPU and ~20+ minutes on a laptop CPU
export const maxDuration = 5400;

const Body = z.object({ prompt: z.string().trim().max(1000).optional(), kind: z.enum(["image", "video"]).optional() });
type Ctx = { params: Promise<{ id: string; index: string }> };

/**
 * Generate an image or video clip for one slide with the image / video agents and
 * place it on the slide — streamed as SSE like /generate (status · progress · done · error). `prompt` is optional:
 * without it the shot writer writes it from the slide. `kind` defaults to video.
 */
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
  if (!parsed.success) return apiError(400, "invalid_body", "Invalid prompt");
  const prompt = parsed.data.prompt || undefined;
  const kind = parsed.data.kind ?? "video";
  const what = kind === "video" ? "video clip" : "image";
  // one running job per project (durable, across server instances); Stop cancels the clip on the generator too
  const job = await startJob(id, "slide", `Generating a ${what} for slide ${index + 1}…`);
  if (!job) return apiError(409, "busy", "A generation is already running for this project");

  return sse(async (send) => {
    const started = Date.now();
    const beat = setInterval(() => send("progress", { tokens: 0, elapsed: Math.round((Date.now() - started) / 1000) }), 2000);
    try {
      await job.run(async () => {
        await addMessage(id, "user", "text", prompt ? `Generate a ${what} for slide ${index + 1}: ${prompt}` : `Generate a ${what} for slide ${index + 1}`, { index });
        // counted for this project (and its owner): the shot prompt's model calls and the generation
        await withUsage({ projectId: id }, () => generateMedia(id, index, kind, { description: prompt }, {
          status: (phase, text) => {
            setActivity({ projectId: id, phase, label: text });
            job.setLabel(text);
            send("status", { text, phase });
          },
          progress: (tokens) => send("progress", { tokens }),
        }));
        send("done", await getProject(id));
      });
    } catch (e) {
      // generator not running, request refused, Stop, content blocked: say so in the chat (like the agent route)
      if (!(e instanceof ActionError)) throw e;
      await addMessage(id, "assistant", "text", e.message);
      send("done", await getProject(id));
    } finally {
      clearInterval(beat);
      setActivity(null);
    }
  });
}
