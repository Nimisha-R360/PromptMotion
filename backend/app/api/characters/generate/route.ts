import { z } from "zod";
import { apiError, sse } from "@/lib/api";
import { requireUser } from "@/lib/access";
import { isMediaModelEnabled } from "@/lib/admin/catalog";
import { CharacterError, MAX_DESCRIPTION, MAX_NAME } from "@/lib/characters";
import { ActionError } from "@agents/actions-error";
import { LeaseBusyError } from "@agents/services/lease";
import { CHARACTER_FORMATS, generateCharacterTakes, MAX_IMAGE_PROMPT } from "@agents/services/character";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// the image agent makes the takes in parallel; a slow model plus retries can take a few minutes
export const maxDuration = 900;

const Body = z.object({
  /** the description in the prompt box (typed, or a template's sample prompt, maybe edited) */
  prompt: z.string().trim().min(1).max(MAX_IMAGE_PROMPT),
  format: z.enum(CHARACTER_FORMATS),
  /** the New character page's template id (a style hint for the prompt writer) */
  theme: z.string().max(40).optional(),
  model: z.string().max(80).optional(),
  count: z.number().int().min(1).max(4).optional(),
  /** `prompt` is the image prompt the user approved (step 2): used as it is */
  approved: z.boolean().optional(),
  /** the name the agent gave the character in step 1 */
  name: z.string().trim().max(MAX_NAME).optional(),
  avoid: z.array(z.string().max(MAX_NAME)).max(8).optional(),
}).refine((b) => b.prompt.length <= (b.approved ? MAX_IMAGE_PROMPT : MAX_DESCRIPTION));

/**
 * Generate a new character (New character page, Google Flow's Generate), streamed as SSE: the character agent writes the
 * image prompt from the description, then the image agent makes the takes.
 *   status {text} · prompt {prompt, name, via} (step 1 done, before the pictures) · done {batchId, prompt, takes, failed}
 * A closed page stops it (the request's signal). The user picks one take with /takes/[takeId]/pick.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", "Describe the character and pick a format.");
  const input = parsed.data;
  if (input.model && !(await isMediaModelEnabled("image", input.model))) return apiError(400, "invalid_model", "That image model isn't available.");

  return sse(async (send) => {
    try {
      const res = await generateCharacterTakes(
        user.id,
        input,
        {
          status: (text) => send("status", { text }),
          prompt: (w) => send("prompt", { prompt: w.prompt, name: w.spec.name, via: w.via }),
        },
        req.signal,
      );
      send("done", {
        batchId: res.batchId,
        name: res.spec.name,
        prompt: res.prompt,
        via: res.via,
        takes: res.takes,
        failed: res.failed,
      });
    } catch (e) {
      // refusals, "already generating" and generator problems (no Kie.ai key …) are shown as they are; anything else is logged by sse()
      if (e instanceof ActionError || e instanceof CharacterError || e instanceof LeaseBusyError) send("error", { message: e.message });
      else throw e;
    }
  });
}
