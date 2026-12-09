import { NextResponse } from "next/server";
import { requireUserOrAdmin } from "@/lib/access";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { checkStockKey, getStockSettings, publicStockSettings, saveStockSettings, STOCK_PROVIDERS, type StockProvider } from "@/lib/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stock videos (Pixabay / Pexels): which library is used, whether keys are set (never the keys), auto-pick on/off. */
export async function GET(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  return NextResponse.json(publicStockSettings(await getStockSettings()));
}

const PatchBody = z.object({
  provider: z.enum(STOCK_PROVIDERS as [StockProvider, ...StockProvider[]]).optional(),
  /** that library's key; "" removes it */
  apiKey: z.string().max(200).optional(),
  auto: z.boolean().optional(),
});

export async function PATCH(req: Request) {
  const denied = await requireUserOrAdmin(req);
  if (denied) return denied;
  const parsed = PatchBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_body", parsed.error.issues[0]?.message ?? "Invalid body");
  const { provider, apiKey, auto } = parsed.data;
  if (apiKey !== undefined && !provider) return apiError(400, "invalid_body", "Say which library the key is for");
  // a new key is checked with one free request before it's saved: a wrong key is refused with the reason
  if (provider && apiKey?.trim()) {
    const check = await checkStockKey(provider, apiKey.trim());
    if (!check.ok) return apiError(check.reachable ? 400 : 503, check.reachable ? "invalid_key" : "unreachable", check.error ?? "This key could not be checked.");
  }
  // switching library: only to one that has a key
  if (provider && apiKey === undefined && !(await getStockSettings()).keys[provider]) return apiError(400, "missing_key", "Add that library's key first");
  return NextResponse.json(publicStockSettings(await saveStockSettings({ provider, apiKey, auto })));
}
