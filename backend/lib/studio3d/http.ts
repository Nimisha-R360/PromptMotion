import "server-only";
import { apiError } from "@/lib/api";
import { userFromRequest } from "@/lib/users";
import { DesignError } from "./designs";
import { waitFor } from "./limit";

type User = NonNullable<Awaited<ReturnType<typeof userFromRequest>>>;

/** 3D Studio routes: signed-in users only, and a DesignError becomes its own answer. `limit`: how often per minute. */
export async function signedIn(req: Request, run: (user: User) => Promise<Response>, limit?: { what: string; perMinute: number }): Promise<Response> {
  const user = await userFromRequest(req);
  if (!user) return apiError(401, "unauthorized", "Sign in to use 3D Studio.");
  const wait = limit ? waitFor(limit.what, user.id, limit.perMinute) : 0;
  if (wait) return apiError(429, "rate_limited", `Too many requests: try again in ${wait} s.`);
  try {
    return await run(user);
  } catch (e) {
    if (e instanceof DesignError) return apiError(e.status, e.code, e.message);
    throw e;
  }
}
