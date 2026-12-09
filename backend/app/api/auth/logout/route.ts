import { clearSessionCookie, sessionToken, signOut } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sign out: ends this session. */
export async function POST(req: Request) {
  await signOut(sessionToken(req));
  return new Response(null, { status: 204, headers: { "set-cookie": clearSessionCookie() } });
}
