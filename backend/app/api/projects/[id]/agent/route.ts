import { z } from "zod";
import { apiError, sse } from "@/lib/api";
import { denyProject } from "@/lib/access";
import { startJob } from "@/lib/jobs";
import { addMessage, getProject } from "@/lib/data/projects";
import { runAgentTurn } from "@agents/director";
import { ActionError } from "@agents/actions";
import { setActivity } from "@agents/llm";
import { trackPrompt } from "@agents/usage";

export const runtime = "nodejs";
export const maxDuration = 600;

const Body = z.object({
  message: z.string().trim().min(1).max(4000),
  /** 0-based index of the slide the user is looking at */
  slide: z.number().int().min(0).optional(),
  /** false when the message is already in the chat (e.g. the prompt that created the project) */
  record: z.boolean().optional(),
  /** `asset:` refs of images / video clips attached to this message (uploaded via /media first) */
  media: z.array(z.string().regex(/^asset:[\w-]+$/)).max(20).optional(),
});

/**
 * One chat turn handled by the Director agent (Strands). Streams live phases as SSE:
 *   status {phase, text} · tool {name, args} · progress {elapsed} · done {project, via, tools} · error
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // API layer: an owned project is only for its owner (lib/access.ts)
  const denied = await denyProject(req, id);
  if (denied) return denied;
  const project = await getProject(id);
  if (!project) return apiError(404, "not_found", "Project not found");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  // one running job per project (durable, across server instances); the work survives a dropped stream
  const job = await startJob(id, "agent", "Understanding your request…");
  if (!job) return apiError(409, "busy", "The agent is already working on this project");
  const { message } = parsed.data;
  const slide = parsed.data.slide ?? project.currentIndex;

  return sse(async (send) => {
    const started = Date.now();
    const beat = setInterval(() => send("progress", { tokens: 0, elapsed: Math.round((Date.now() - started) / 1000) }), 2000);
    try {
      await job.run(async () => {
        const media = parsed.data.media ?? [];
        const messageId = parsed.data.record !== false ? await addMessage(id, "user", "text", message, { index: slide, ...(media.length ? { media } : {}) }) : null;
        // the turn's model calls are counted together and shown under the reply
        const res = await trackPrompt(id, () =>
          runAgentTurn(id, message, slide, {
            status: (phase, text) => {
              setActivity({ projectId: id, phase, label: text });
              job.setLabel(text);
              send("status", { phase, text });
            },
            tool: (name, args) => send("tool", { name, args }),
          }, media, messageId),
        );
        send("done", { ...(await getProject(id)), agent: res });
      });
    } catch (e) {
      if (e instanceof ActionError) {
        await addMessage(id, "assistant", "text", e.message);
        send("done", await getProject(id));
      } else throw e;
    } finally {
      clearInterval(beat);
      setActivity(null);
    }
  });
}
