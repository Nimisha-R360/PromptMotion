import "server-only";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { exec, one } from "@/lib/db";
import { apiError } from "@/lib/api";

/**
 * Admin console access: admins sign in with email + password (table admin_users, scrypt hashes) and get a session token
 * (12 h; only its SHA-256 is stored), sent as the `x-admin-token` header. The server's ADMIN_TOKEN, when set, is
 * accepted too (for scripts). The default admin is created on first use when there is no admin yet.
 */

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const DEFAULT_ADMIN = { email: "admin@reward360.co", password: "admin@1234" } as const;
const SESSION_HOURS = 12;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(password, Buffer.from(salt, "base64"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const normEmail = (e: string) => e.trim().toLowerCase();

/** Create the default admin when there is no admin at all (first start). */
async function ensureDefaultAdmin() {
  if (globalThis.__pmAdminSeeded) return;
  const any = await one(`SELECT 1 FROM admin_users LIMIT 1`);
  if (!any)
    await exec(`INSERT INTO admin_users (email, password_hash, is_default) VALUES ($1, $2, true) ON CONFLICT (email) DO NOTHING`, [
      DEFAULT_ADMIN.email,
      await hashPassword(DEFAULT_ADMIN.password),
    ]);
  globalThis.__pmAdminSeeded = true;
}

// failed sign-ins: 5 per email + address in 15 minutes, then wait
const FAIL_MAX = 5;
const FAIL_WINDOW_MS = 15 * 60_000;
const fails = (globalThis.__pmAdminFails ??= new Map<string, number[]>());
const recent = (k: string) => (fails.get(k) ?? []).filter((t) => Date.now() - t < FAIL_WINDOW_MS);

export class LoginError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Sign in: a new session token for a right email + password. */
export async function login(emailIn: string, password: string, ip: string): Promise<{ token: string; email: string; expiresAt: string }> {
  await ensureDefaultAdmin();
  const email = normEmail(emailIn);
  const key = `${email}|${ip}`;
  if (recent(key).length >= FAIL_MAX) throw new LoginError(429, "too_many_attempts", "Too many failed sign-ins. Wait 15 minutes and try again.");
  const user = await one<{ id: string; password_hash: string }>(`SELECT id, password_hash FROM admin_users WHERE email = $1`, [email]);
  // a dummy check when the email is unknown, so timing doesn't tell which emails exist
  const ok = user ? await verifyPassword(password, user.password_hash) : (await verifyPassword(password, DUMMY_HASH), false);
  if (!user || !ok) {
    fails.set(key, [...recent(key), Date.now()]);
    throw new LoginError(401, "invalid_credentials", "Wrong email or password.");
  }
  fails.delete(key);
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_HOURS * 3_600_000);
  await exec(`DELETE FROM admin_sessions WHERE expires_at < now()`);
  await exec(`INSERT INTO admin_sessions (token_hash, admin_id, expires_at) VALUES ($1, $2, $3)`, [sha256(token), user.id, expires]);
  await exec(`UPDATE admin_users SET last_login_at = now() WHERE id = $1`, [user.id]);
  return { token, email, expiresAt: expires.toISOString() };
}
const DUMMY_HASH = `scrypt$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(64).toString("base64")}`;

export async function logout(token: string) {
  if (token) await exec(`DELETE FROM admin_sessions WHERE token_hash = $1`, [sha256(token)]);
}

/** The signed-in admin for a request (null when not signed in). */
export async function currentAdmin(req: Request): Promise<{ email: string; viaServerToken: boolean } | null> {
  const got = req.headers.get("x-admin-token")?.trim() ?? "";
  if (!got) return null;
  const server = process.env.ADMIN_TOKEN?.trim();
  if (server) {
    const a = Buffer.from(got);
    const b = Buffer.from(server);
    if (a.length === b.length && timingSafeEqual(a, b)) return { email: "server token", viaServerToken: true };
  }
  const row = await one<{ email: string }>(
    `SELECT u.email FROM admin_sessions s JOIN admin_users u ON u.id = s.admin_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(got)],
  );
  return row ? { email: row.email, viaServerToken: false } : null;
}

/** null when the request may use the admin API, else the error response to return. */
export async function requireAdmin(req: Request): Promise<Response | null> {
  return (await currentAdmin(req)) ? null : apiError(401, "admin_unauthorized", "Sign in to the admin console.");
}

declare global {
  var __pmAdminSeeded: boolean | undefined;
  var __pmAdminFails: Map<string, number[]> | undefined;
}
