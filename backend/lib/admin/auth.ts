import "server-only";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { exec, one, query } from "@/lib/db";
import { apiError } from "@/lib/api";
import { MIN_ADMIN_PASSWORD, type AdminAccount } from "./types";

/**
 * Admin console access: admins sign in with email + password (table admin_users, scrypt hashes) and get a session token
 * (12 h; only its SHA-256 is stored), sent as the `x-admin-token` header. The server's ADMIN_TOKEN, when set, is
 * accepted too (for scripts). The default admin is created on first use when there is no admin yet, with the
 * starting password below: it (and every admin added with a temporary password) must choose their own password before
 * the console can be used (`must_change_password`; the API refuses everything else until then).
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
    await exec(`INSERT INTO admin_users (email, password_hash, is_default, must_change_password) VALUES ($1, $2, true, true) ON CONFLICT (email) DO NOTHING`, [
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
export async function login(emailIn: string, password: string, ip: string): Promise<{ token: string; email: string; expiresAt: string; mustChangePassword: boolean }> {
  await ensureDefaultAdmin();
  const email = normEmail(emailIn);
  const key = `${email}|${ip}`;
  if (recent(key).length >= FAIL_MAX) throw new LoginError(429, "too_many_attempts", "Too many failed sign-ins. Wait 15 minutes and try again.");
  const user = await one<{ id: string; password_hash: string; must_change_password: boolean }>(`SELECT id, password_hash, must_change_password FROM admin_users WHERE email = $1`, [email]);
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
  return { token, email, expiresAt: expires.toISOString(), mustChangePassword: user.must_change_password };
}
const DUMMY_HASH = `scrypt$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(64).toString("base64")}`;

export async function logout(token: string) {
  if (token) await exec(`DELETE FROM admin_sessions WHERE token_hash = $1`, [sha256(token)]);
}

export interface Admin {
  /** null: the server's ADMIN_TOKEN (no account) */
  id: string | null;
  email: string;
  viaServerToken: boolean;
  /** still on the starting or a temporary password: only the password can be changed until it is */
  mustChangePassword: boolean;
}

/** The signed-in admin for a request (null when not signed in). */
export async function currentAdmin(req: Request): Promise<Admin | null> {
  const got = req.headers.get("x-admin-token")?.trim() ?? "";
  if (!got) return null;
  const server = process.env.ADMIN_TOKEN?.trim();
  if (server) {
    const a = Buffer.from(got);
    const b = Buffer.from(server);
    if (a.length === b.length && timingSafeEqual(a, b)) return { id: null, email: "server token", viaServerToken: true, mustChangePassword: false };
  }
  const row = await one<{ id: string; email: string; must_change_password: boolean }>(
    `SELECT u.id::text AS id, u.email, u.must_change_password FROM admin_sessions s JOIN admin_users u ON u.id = s.admin_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(got)],
  );
  return row ? { id: row.id, email: row.email, viaServerToken: false, mustChangePassword: row.must_change_password } : null;
}

/** null when the request may use the admin API, else the error response to return. */
export async function requireAdmin(req: Request): Promise<Response | null> {
  const admin = await currentAdmin(req);
  if (!admin) return apiError(401, "admin_unauthorized", "Sign in to the admin console.");
  if (admin.mustChangePassword) return apiError(403, "password_change_required", "Choose your own password first.");
  return null;
}

// ───────────── passwords and admins ─────────────

/** why a new password can't be used (null: it can) */
export function weakPassword(password: string): string | null {
  if (password.length < MIN_ADMIN_PASSWORD) return `Use at least ${MIN_ADMIN_PASSWORD} characters.`;
  if (password.length > 200) return "Use at most 200 characters.";
  if (password === DEFAULT_ADMIN.password) return "Choose a password other than the starting one.";
  if (!/[a-z]/i.test(password) || !/[^a-z]/i.test(password)) return "Mix letters with numbers or symbols.";
  return null;
}

/** Change the signed-in admin's password (the current one is asked again). Their other sessions are signed out. */
export async function changePassword(admin: Admin, sessionToken: string, current: string, next: string) {
  if (!admin.id) throw new LoginError(400, "no_account", "The server token has no password to change.");
  const row = await one<{ password_hash: string }>(`SELECT password_hash FROM admin_users WHERE id = $1`, [admin.id]);
  if (!row || !(await verifyPassword(current, row.password_hash))) throw new LoginError(400, "wrong_password", "Your current password isn't right.");
  if (current === next) throw new LoginError(400, "same_password", "Choose a password other than your current one.");
  const weak = weakPassword(next);
  if (weak) throw new LoginError(400, "weak_password", weak);
  await exec(`UPDATE admin_users SET password_hash = $2, must_change_password = false WHERE id = $1`, [admin.id, await hashPassword(next)]);
  await exec(`DELETE FROM admin_sessions WHERE admin_id = $1 AND token_hash <> $2`, [admin.id, sha256(sessionToken)]);
}

export async function listAdmins(): Promise<AdminAccount[]> {
  return query<AdminAccount>(
    `SELECT id::text AS id, email, created_at AS "createdAt", last_login_at AS "lastLoginAt", must_change_password AS "mustChangePassword" FROM admin_users ORDER BY created_at`,
  );
}

/** Add an admin with a temporary password (they choose their own when they first sign in). */
export async function addAdmin(emailIn: string, password: string): Promise<AdminAccount[]> {
  const email = normEmail(emailIn);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new LoginError(400, "invalid_email", "Enter a valid email.");
  const weak = weakPassword(password);
  if (weak) throw new LoginError(400, "weak_password", weak);
  const added = await one(`INSERT INTO admin_users (email, password_hash, must_change_password) VALUES ($1, $2, true) ON CONFLICT (email) DO NOTHING RETURNING id`, [
    email,
    await hashPassword(password),
  ]);
  if (!added) throw new LoginError(409, "exists", "That email is already an admin.");
  return listAdmins();
}

/** Remove an admin (never yourself, never the last one). Their sessions end with them. */
export async function removeAdmin(by: Admin, id: string): Promise<AdminAccount[]> {
  if (by.id === id) throw new LoginError(400, "self", "You can't remove yourself. Ask another admin.");
  const left = await one<{ n: number }>(`SELECT count(*)::int AS n FROM admin_users`);
  if ((left?.n ?? 0) <= 1) throw new LoginError(400, "last_admin", "There must be at least one admin.");
  const gone = await one(`DELETE FROM admin_users WHERE id = $1 RETURNING id`, [id]);
  if (!gone) throw new LoginError(404, "not_found", "That admin doesn't exist.");
  return listAdmins();
}

declare global {
  var __pmAdminSeeded: boolean | undefined;
  var __pmAdminFails: Map<string, number[]> | undefined;
}
