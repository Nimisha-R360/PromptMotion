import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { requireAdmin } from "@/lib/admin/auth";
import { allModels, CatalogError, createModel } from "@/lib/admin/catalog";
import { LLM_PROVIDER_IDS } from "@/lib/admin/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The whole catalog (disabled models and prices included). */
export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json({ data: await allModels() });
}

const price = z.number().finite().min(0).max(100_000).nullable().optional();
const Body = z
  .object({
    kind: z.enum(["llm", "image", "video"]),
    provider: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, "Provider: letters, digits, . _ - (e.g. openai)"),
    modelId: z.string().trim().min(1, "Enter the model id").max(120),
    name: z.string().trim().min(1, "Enter a name").max(80),
    enabled: z.boolean().optional(),
    inputPrice: price,
    cachedPrice: price,
    outputPrice: price,
  })
  // the agents can only call the language-model providers they have a client for
  .refine((b) => b.kind !== "llm" || (LLM_PROVIDER_IDS as readonly string[]).includes(b.provider), {
    message: `Language models must use one of the connected providers: ${LLM_PROVIDER_IDS.join(", ")}.`,
    path: ["provider"],
  });

/** Add a model. */
export async function POST(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  try {
    return NextResponse.json(await createModel(parsed.data), { status: 201 });
  } catch (e) {
    if (e instanceof CatalogError) return apiError(409, "exists", e.message);
    throw e;
  }
}
