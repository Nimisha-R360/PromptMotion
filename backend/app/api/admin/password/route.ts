import { z } from "zod";
import { apiError } from "@/lib/api";
import { changePassword, currentAdmin, LoginError } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) });

/** Change your own admin password (also allowed while it still has to be changed). Your other sessions end. */
export async function POST(req: Request) {
  const admin = await currentAdmin(req);
  if (!admin) return apiError(401, "admin_unauthorized", "Sign in to the admin console.");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", "Enter your current password and a new one.");
  try {
    await changePassword(admin, req.headers.get("x-admin-token")?.trim() ?? "", parsed.data.current, parsed.data.next);
    return new Response(null, { status: 204 });
  } catch (e) {
    if (e instanceof LoginError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
