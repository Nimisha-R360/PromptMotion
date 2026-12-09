import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { nanoid } from "nanoid";
import { exec, one, query } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/admin/auth";

/**
 * App accounts (users / user_sessions). Sign-up and sign-in return a session token that the client sends as
 * `Authorization: Bearer <token>`; requests carrying it are attributed to the user (projects they create, and the model
 * usage of those projects). Passwords are scrypt hashes; only a SHA-256 of each session token is stored.
 */

export interface PublicUser {
  id: string;
  name: string;
  email: string;
}

const SESSION_DAYS = 30;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD = 8;

export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const normEmail = (e: string) => e.trim().toLowerCase();

async function startSession(user: PublicUser) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await exec(`DELETE FROM user_sessions WHERE expires_at < now()`);
  await exec(`INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`, [sha256(token), user.id, expires]);
  await exec(`UPDATE users SET last_login_at = now() WHERE id = $1`, [user.id]);
  return { token, user, expiresAt: expires.toISOString() };
}

export async function signUp(nameIn: string, emailIn: string, password: string) {
  const name = nameIn.trim().slice(0, 80);
  const email = normEmail(emailIn);
  if (!name) throw new AuthError(400, "invalid_name", "Enter your name.");
  if (!EMAIL_RE.test(email)) throw new AuthError(400, "invalid_email", "Enter a valid email address.");
  if (password.length < MIN_PASSWORD) throw new AuthError(400, "weak_password", `Use at least ${MIN_PASSWORD} characters for the password.`);
  const id = nanoid(12);
  const inserted = await exec(`INSERT INTO users (id, name, email, password_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING`, [
    id,
    name,
    email,
    await hashPassword(password),
  ]);
  if (!inserted) throw new AuthError(409, "email_taken", "An account with this email already exists — sign in instead.");
  return startSession({ id, name, email });
}

// failed sign-ins: 10 per email + address in 15 minutes, then wait
const FAIL_MAX = 10;
const FAIL_WINDOW_MS = 15 * 60_000;
const fails = (globalThis.__pmUserFails ??= new Map<string, number[]>());
const recent = (k: string) => (fails.get(k) ?? []).filter((t) => Date.now() - t < FAIL_WINDOW_MS);
const DUMMY_HASH = `scrypt$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(64).toString("base64")}`;

export async function signIn(emailIn: string, password: string, ip: string) {
  const email = normEmail(emailIn);
  const key = `${email}|${ip}`;
  if (recent(key).length >= FAIL_MAX) throw new AuthError(429, "too_many_attempts", "Too many failed sign-ins. Wait 15 minutes and try again.");
  const row = await one<{ id: string; name: string; email: string; password_hash: string }>(`SELECT id, name, email, password_hash FROM users WHERE email = $1`, [email]);
  const ok = row ? await verifyPassword(password, row.password_hash) : (await verifyPassword(password, DUMMY_HASH), false);
  if (!row || !ok) {
    fails.set(key, [...recent(key), Date.now()]);
    throw new AuthError(401, "invalid_credentials", "That email and password don't match an account.");
  }
  fails.delete(key);
  return startSession({ id: row.id, name: row.name, email: row.email });
}

/** When a session token ends (null: unknown or ended). */
export async function sessionExpiry(token: string): Promise<string | null> {
  if (!token) return null;
  return (await one<{ expires_at: string }>(`SELECT expires_at FROM user_sessions WHERE token_hash = $1 AND expires_at > now()`, [sha256(token)]))?.expires_at ?? null;
}

export async function signOut(token: string) {
  if (token) await exec(`DELETE FROM user_sessions WHERE token_hash = $1`, [sha256(token)]);
}

const bearer = (req: Request) => req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
export const sessionToken = bearer;

/**
 * The session cookie: for what the browser loads by itself (preview iframe, media, export downloads), which can't send
 * the Bearer header. HttpOnly (scripts can't read it), SameSite=Strict, scoped to /api, and accepted on GET / HEAD only,
 * so it can never authorise a change (CSRF).
 */
export const SESSION_COOKIE = "pm_session";
const cookieToken = (req: Request) => {
  if (req.method !== "GET" && req.method !== "HEAD") return "";
  const m = req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
};
const secure = () => (process.env.NODE_ENV === "production" ? "; Secure" : "");
export const sessionCookie = (token: string, expiresAt: string) =>
  `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000))}${secure()}`;
export const clearSessionCookie = () => `${SESSION_COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure()}`;

/** The signed-in user of a request (null when it carries no valid session). */
export async function userFromRequest(req: Request): Promise<PublicUser | null> {
  const token = bearer(req) || cookieToken(req);
  if (!token) return null;
  return one<PublicUser>(
    `SELECT u.id, u.name, u.email FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  ).catch(() => null);
}

/**
 * Give the user projects that have no owner yet (projects made before accounts were on the server, which this browser
 * recorded as theirs). A project that already has an owner is never moved.
 */
export async function claimProjects(userId: string, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const rows = await query<{ id: string }>(`UPDATE projects SET user_id = $1 WHERE id = ANY($2::text[]) AND user_id IS NULL RETURNING id`, [userId, ids.slice(0, 500)]);
  if (rows.length) {
    // their earlier usage counts for them too
    await exec(`UPDATE llm_usage SET user_id = $1 WHERE user_id IS NULL AND project_id = ANY($2::text[])`, [userId, rows.map((r) => r.id)]);
    await exec(`UPDATE media_usage SET user_id = $1 WHERE user_id IS NULL AND project_id = ANY($2::text[])`, [userId, rows.map((r) => r.id)]);
  }
  return rows.length;
}

declare global {
  var __pmUserFails: Map<string, number[]> | undefined;
}
