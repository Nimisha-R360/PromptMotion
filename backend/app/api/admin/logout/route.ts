import { logout } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Admin sign-out: ends this session. */
export async function POST(req: Request) {
  await logout(req.headers.get("x-admin-token")?.trim() ?? "");
  return new Response(null, { status: 204 });
}
