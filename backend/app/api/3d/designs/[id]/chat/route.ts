import { NextResponse } from "next/server";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { MAX_MESSAGE, addMessage, getDesign, listMessages, saveScene } from "@/lib/studio3d/designs";
import { assetById, assetSize, searchAssets } from "@/lib/studio3d/assets";
import { blockedReason } from "@agents/moderation";
import { LlmRateLimitedError, LlmUnavailableError } from "@agents/llm";
import { runStudio3dTurn } from "@agents/studio3d/agent";
import type { AssetInfo } from "@/lib/studio3d/scene-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// the local model can take minutes on a large scene
export const maxDuration = 600;

type Ctx = { params: Promise<{ id: string }> };

declare global {
  var __pmStudio3dBusy: Set<string> | undefined;
}
/** designs with a chat turn running (one at a time per design, so two turns can't overwrite each other) */
const busy = (globalThis.__pmStudio3dBusy ??= new Set());

/**
 * One chat turn: `{ message }` → the agent changes the scene. Returns the design (a new version when something
 * changed) and the two new chat messages. Nothing is saved when the model fails, so the user can simply retry.
 */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  const body = (await req.json().catch(() => null)) as { message?: unknown } | null;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) return apiError(400, "invalid_body", "Type what to build or change.");
  if (message.length > MAX_MESSAGE) return apiError(400, "too_long", `Keep a message under ${MAX_MESSAGE} characters.`);
  const design = await getDesign(user.id, id);
  if (!design) return apiError(404, "not_found", "Design not found");
  const blocked = await blockedReason(message, "request");
  if (blocked) return apiError(422, "content_blocked", blocked);
  if (busy.has(id)) return apiError(409, "busy", "The agent is still working on your last message.");

  busy.add(id);
  try {
    const history = (await listMessages(id, 8)).map((m) => ({ role: m.role, content: m.content }));
    // the assets worth showing the model: those matching the message, plus those already in the scene
    const inScene = [...new Set(design.scene.objects.flatMap((o) => (o.asset ? [o.asset] : [])))].map(assetById).filter((a): a is AssetInfo => !!a);
    const matched = searchAssets(message, 40);
    const assets = [...new Map([...matched, ...inScene].map((a) => [a.id, a])).values()];
    const turn = await runStudio3dTurn({ userId: user.id, scene: design.scene, message, history, assets, assetSize, signal: req.signal });

    const saved = turn.applied ? await saveScene(user.id, id, turn.scene, message.slice(0, 200)) : design;
    const userMsg = await addMessage(id, "user", message);
    const reply = await addMessage(id, "assistant", turn.reply, {
      applied: turn.applied,
      ...(turn.skipped.length ? { skipped: turn.skipped.slice(0, 20) } : {}),
      ...(turn.applied ? { version: saved.version } : {}),
    });
    return NextResponse.json({ design: saved, messages: [userMsg, reply] });
  } catch (e) {
    if (e instanceof LlmUnavailableError) return apiError(503, "model_unavailable", e.message);
    if (e instanceof LlmRateLimitedError) return apiError(429, "rate_limited", e.message);
    if ((e as Error).name === "AbortError") return apiError(499, "cancelled", "Cancelled.");
    console.error("[studio3d] chat turn failed:", e);
    return apiError(500, "agent_failed", `The 3D agent failed: ${(e as Error).message}. Nothing was changed.`);
  } finally {
    busy.delete(id);
  }
}
