import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { one } from "@/lib/db";
import { denyProject } from "@/lib/access";

/**
 * Signed, short-lived view tokens for one project's files (AgentDesign/09: "signed, short-lived URLs for assets").
 * For what loads a project without a user session — the MP4 recorder's hidden Chrome (scripts/record-mp4.ts) — a
 * token in `?view=` opens the preview, and is then kept in a cookie scoped to that project's API path, so the media the
 * preview loads work too. Read-only: accepted on GET / HEAD of the view routes only.
 *
 * The signing secret is APP_SECRET, else one generated once and kept in app_settings.
 */

const VIEW_COOKIE = "pm_view";

declare global {
  var __pmSigningSecret: Promise<string> | undefined;
}

function secret(): Promise<string> {
  if (process.env.APP_SECRET) return Promise.resolve(process.env.APP_SECRET);
  return (globalThis.__pmSigningSecret ??= (async () => {
    const fresh = randomBytes(32).toString("base64url");
    const row = await one<{ value: string }>(
      `INSERT INTO app_settings (key, value) VALUES ('security.signing_secret', $1)
       ON CONFLICT (key) DO UPDATE SET key = excluded.key RETURNING value`,
      [fresh],
    );
    return row!.value;
  })().catch((e) => {
    globalThis.__pmSigningSecret = undefined;
    throw e;
  }));
}

const mac = async (projectId: string, exp: number) => createHmac("sha256", await secret()).update(`view|${projectId}|${exp}`).digest("base64url");

/** A token that opens this project's preview, media and export for `ttlSeconds`. */
export async function signProjectView(projectId: string, ttlSeconds = 3600): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${exp}.${await mac(projectId, exp)}`;
}

export async function verifyProjectView(projectId: string, token: string | null | undefined): Promise<boolean> {
  const [expStr, sig] = (token ?? "").split(".");
  const exp = Number(expStr);
  if (!sig || !Number.isInteger(exp) || exp < Date.now() / 1000) return false;
  const want = Buffer.from(await mac(projectId, exp));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

const cookieValue = (req: Request) => req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${VIEW_COOKIE}=([^;]+)`))?.[1];

/**
 * Access for the project's view routes (GET): the user's own session, or a valid view token (query or cookie).
 * Returns the error response, or null plus the cookie to set when the token came in the URL.
 */
export async function denyProjectView(req: Request, projectId: string): Promise<{ denied: Response | null; setCookie?: string }> {
  const denied = await denyProject(req, projectId);
  if (!denied) return { denied: null };
  if (req.method !== "GET" && req.method !== "HEAD") return { denied };
  const fromQuery = new URL(req.url).searchParams.get("view");
  if (fromQuery && (await verifyProjectView(projectId, fromQuery))) {
    const exp = Number(fromQuery.split(".")[0]);
    const maxAge = Math.max(0, exp - Math.floor(Date.now() / 1000));
    return { denied: null, setCookie: `${VIEW_COOKIE}=${fromQuery}; Path=/api/projects/${encodeURIComponent(projectId)}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}` };
  }
  const fromCookie = cookieValue(req);
  if (fromCookie && (await verifyProjectView(projectId, decodeURIComponent(fromCookie)))) return { denied: null };
  return { denied };
}

/** Add the view cookie (when one was issued) to a response. */
export function withViewCookie(res: Response, setCookie?: string): Response {
  if (setCookie) res.headers.append("set-cookie", setCookie);
  return res;
}
