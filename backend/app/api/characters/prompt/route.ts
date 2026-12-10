import { z } from "zod";
import { apiError, sse } from "@/lib/api";
import { requireUser } from "@/lib/access";
import { isMediaModelEnabled } from "@/lib/admin/catalog";
import { CharacterError, MAX_DESCRIPTION, MAX_NAME } from "@/lib/characters";
import { ActionError } from "@agents/actions-error";
import { CHARACTER_FORMATS, writeCharacterPrompt } from "@agents/services/character";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const Body = z.object({
  /** the description; empty for a template click (the template decides the character) */
  prompt: z.string().trim().max(MAX_DESCRIPTION),
  format: z.enum(CHARACTER_FORMATS),
  theme: z.string().max(40).optional(),
  model: z.string().max(80).optional(),
  /** names already made from this template on the page: the agent designs a different character */
  avoid: z.array(z.string().max(MAX_NAME)).max(8).optional(),
});

/**
 * Step 1 of the New character page, streamed as SSE: the character agent writes the image prompt (nothing is generated).
 *   status {text} · token {text} (the next words of the prompt) · done {prompt, name, via}
 * The user reads / edits it, then generates the takes with /api/characters/generate (`approved: true`).
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", "Describe the character or pick a template.");
  const input = parsed.data;
  if (input.model && !(await isMediaModelEnabled("image", input.model))) return apiError(400, "invalid_model", "That image model isn't available.");

  return sse(async (send) => {
    try {
      const res = await writeCharacterPrompt(
        user.id,
        input,
        { status: (text) => send("status", { text }), token: (text) => send("token", { text }) },
        req.signal,
      );
      send("done", { prompt: res.prompt, name: res.name, via: res.via });
    } catch (e) {
      if (e instanceof ActionError || e instanceof CharacterError) send("error", { message: e.message });
      else throw e;
    }
  });
}
