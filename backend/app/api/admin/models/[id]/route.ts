import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { allModels, deleteModel, updateModel } from "@/lib/admin/catalog";
import { activeCloud } from "@agents/llm-providers";
import { DEFAULT_MEDIA_MODELS } from "@/lib/media-models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const price = z.number().finite().min(0).max(100_000).nullable().optional();
const Body = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  inputPrice: price,
  cachedPrice: price,
  outputPrice: price,
});

/** The agents' current model, and the default image / video models, can't be switched off or removed. */
async function inUse(id: string): Promise<string | null> {
  const m = (await allModels()).find((x) => x.id === id);
  if (!m) return null;
  const cloud = await activeCloud();
  if (m.kind === "llm" && cloud && cloud.provider === m.provider && cloud.model === m.modelId) return `${m.name} is the model the agents use: choose another one under API keys first.`;
  if (m.kind !== "llm" && DEFAULT_MEDIA_MODELS[m.kind] === m.modelId) return `${m.name} is the default ${m.kind} model for new videos.`;
  return null;
}

export async function PATCH(req: Request, { params }: Ctx) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  if (parsed.data.enabled === false) {
    const why = await inUse(id);
    if (why) return apiError(409, "in_use", why);
  }
  const m = await updateModel(id, parsed.data);
  if (!m) return apiError(404, "not_found", "Model not found");
  return NextResponse.json(m);
}

export async function DELETE(req: Request, { params }: Ctx) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { id } = await params;
  const why = await inUse(id);
  if (why) return apiError(409, "in_use", why);
  if (!(await deleteModel(id))) return apiError(404, "not_found", "Model not found");
  return new Response(null, { status: 204 });
}
