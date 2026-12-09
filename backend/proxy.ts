import { NextResponse, type NextRequest } from "next/server";

/**
 * API layer · the edge checks every request passes before a route runs (AgentDesign/09 · Security):
 *  - security headers: nosniff, no referrer, and a CSP that forbids framing / loading anything for the API's JSON
 *    (the preview, media and export routes set their own: they serve HTML or user files)
 *  - CSRF: a change (POST / PATCH / PUT / DELETE) must come from this app — never a cross-site page. The session
 *    cookie is GET-only (lib/users.ts) and changes need the Bearer header, so this is a second wall.
 *  - a change's body is JSON or multipart (file uploads) only
 *  - rate limits per session (or address) on the expensive routes: chat turns, generation, uploads, sign-in
 */

const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Routes with their own CSP (HTML pages and user files). */
const OWN_CSP = [/^\/api\/projects\/[^/]+\/(preview|export|media\/[^/]+)$/, /^\/api\/characters\/.+\/image$/, /^\/api\/films\/[^/]+\/(export|items\/[^/]+)$/];

type Limit = { name: string; test: RegExp; methods: string[]; perMinute: number; byIp?: boolean };
const LIMITS: Limit[] = [
  { name: "auth", test: /^\/api\/(auth\/(login|signup)|admin\/login)$/, methods: ["POST"], perMinute: 10, byIp: true },
  { name: "chat", test: /^\/api\/(projects\/[^/]+\/agent|films\/[^/]+\/chat)$/, methods: ["POST"], perMinute: 20 },
  {
    name: "generate",
    test: /^\/api\/(projects\/[^/]+\/(slides\/[^/]+\/(generate|clip|backdrop)|confirm\/[^/]+|outline(\/approve)?|shots\/[^/]+\/(generate|regenerate)|images(\/[^/]+\/edit)?|prompt\/expand)|films\/[^/]+\/generate|characters\/generate)$/,
    methods: ["POST"],
    perMinute: 30,
  },
  { name: "upload", test: /^\/api\/(uploads|projects\/[^/]+\/media|films\/[^/]+\/upload|characters(\/[^/]+)?)$/, methods: ["POST", "PUT", "PATCH"], perMinute: 30 },
];

declare global {
  var __pmRate: Map<string, number[]> | undefined;
}
const hits: Map<string, number[]> = (globalThis.__pmRate ??= new Map());

/** Seconds to wait, or 0 when the request may go (sliding one-minute window). */
function limited(key: string, perMinute: number): number {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= perMinute) {
    hits.set(key, recent);
    return Math.max(1, Math.ceil((60_000 - (now - recent[0])) / 1000));
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 60_000) hits.delete(k);
  return 0;
}

const ip = (req: NextRequest) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
const who = (req: NextRequest) => {
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  return bearer ? `t:${bearer.slice(-16)}` : `ip:${ip(req)}`;
};

const deny = (status: number, code: string, message: string, extra?: Record<string, string>) =>
  NextResponse.json({ error: { code, message } }, { status, headers: { "x-content-type-options": "nosniff", ...extra } });

/** Origins allowed to make changes besides this server's own (comma-separated, e.g. the client's dev server). */
function allowedOrigin(req: NextRequest, origin: string): boolean {
  try {
    const o = new URL(origin);
    if (o.host === req.headers.get("x-forwarded-host") || o.host === req.headers.get("host")) return true;
    const extra = (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000").split(",").map((s) => s.trim().replace(/\/$/, ""));
    return extra.includes(o.origin);
  } catch {
    return false;
  }
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const method = req.method.toUpperCase();

  if (WRITE.has(method)) {
    // CSRF: the browser says where the request came from; a cross-site page is refused
    const site = req.headers.get("sec-fetch-site");
    const origin = req.headers.get("origin");
    if (site === "cross-site" || (site !== "same-origin" && site !== "none" && origin && !allowedOrigin(req, origin)))
      return deny(403, "cross_site", "Requests from other sites aren't allowed.");
    // bodies: JSON or file uploads only (a form post from another page can't pass as one)
    const type = (req.headers.get("content-type") ?? "").toLowerCase();
    const hasBody = Number(req.headers.get("content-length") ?? 0) > 0 || req.headers.has("transfer-encoding");
    if (hasBody && !type.startsWith("application/json") && !type.startsWith("multipart/form-data"))
      return deny(415, "unsupported_media_type", "Send JSON or a file upload.");
  }

  for (const l of LIMITS) {
    if (!l.methods.includes(method) || !l.test.test(pathname)) continue;
    const wait = limited(`${l.name}|${l.byIp ? `ip:${ip(req)}` : who(req)}`, l.perMinute);
    if (wait) return deny(429, "rate_limited", `Too many requests: try again in ${wait} s.`, { "retry-after": String(wait) });
  }

  const res = NextResponse.next();
  res.headers.set("x-content-type-options", "nosniff");
  res.headers.set("referrer-policy", "no-referrer");
  if (!OWN_CSP.some((r) => r.test(pathname))) {
    res.headers.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    res.headers.set("x-frame-options", "DENY");
  }
  return res;
}

export const config = { matcher: "/api/:path*" };
