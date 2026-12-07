import { useSyncExternalStore } from "react";

/**
 * Accounts live on the server (POST /api/auth/signup · /login · /logout): sign-in returns a session token, kept in this
 * browser's localStorage and sent with every API request (`Authorization: Bearer …`, see lib/api.ts), so the server
 * knows whose projects and model usage it is. Sessions last 30 days; an ended session signs out here.
 */

export interface Session {
  name: string;
  email: string;
  signedInAt: number;
  /** the server's session token */
  token: string;
  userId: string;
}

const SESSION_KEY = "pm-session";
// accounts kept in the browser only, before they moved to the server: no longer used
const LEGACY_KEYS = ["pm-dummy-session", "pm-dummy-users"];

const read = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const write = (key: string, value: unknown) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked: the session lasts for this page only */
  }
};
LEGACY_KEYS.forEach((k) => write(k, null));

const validSession = (s: Session | null) => (s?.token && s.userId ? s : null);

// ── a tiny store so every component sees sign-in / sign-out at once
const listeners = new Set<() => void>();
let session: Session | null = validSession(read<Session | null>(SESSION_KEY, null));
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  // another tab signed in or out
  const onStorage = (e: StorageEvent) => {
    if (e.key === SESSION_KEY) {
      session = validSession(read<Session | null>(SESSION_KEY, null));
      l();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
};

export const useSession = () => useSyncExternalStore(subscribe, () => session);
/** For pages outside the app (the landing page): is someone signed in on this browser? */
export const hasSession = () => !!validSession(read<Session | null>(SESSION_KEY, null));
/** The session token for API requests (empty when signed out). */
export const authToken = () => session?.token ?? "";

/** Where things live: the landing page is the public front door, the app (index.html) sits behind sign-in. */
export const ROUTES = {
  landing: "/landing",
  app: "/",
  login: "/#/login",
  signup: "/#/signup",
} as const;

export class AuthError extends Error {}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD = 8;

type AuthReply = { token: string; user: { id: string; name: string; email: string } };

async function authCall(path: string, body: unknown): Promise<AuthReply> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new AuthError("Can't reach the Prompt Motion server. Make sure the backend is running, then try again.");
  }
  const data = (await res.json().catch(() => null)) as (AuthReply & { error?: { message: string } }) | null;
  if (!res.ok || !data?.token) throw new AuthError(data?.error?.message ?? `Sign-in failed (${res.status}).`);
  return data;
}

function start(r: AuthReply) {
  session = { name: r.user.name, email: r.user.email, signedInAt: Date.now(), token: r.token, userId: r.user.id };
  write(SESSION_KEY, session);
  emit();
  // projects this browser recorded as this user's before accounts were on the server: now theirs on the server too
  const mine = [...ownedProjectIds()];
  if (mine.length) void claimOnServer(mine);
}

export async function signUp(name: string, email: string, password: string) {
  if (!name.trim()) throw new AuthError("Enter your name.");
  if (!EMAIL_RE.test(email.trim().toLowerCase())) throw new AuthError("Enter a valid email address.");
  if (password.length < MIN_PASSWORD) throw new AuthError(`Use at least ${MIN_PASSWORD} characters for the password.`);
  start(await authCall("/api/auth/signup", { name: name.trim(), email: email.trim(), password }));
}

export async function signIn(email: string, password: string) {
  start(await authCall("/api/auth/login", { email: email.trim(), password }));
}

async function claimOnServer(ids: string[]) {
  if (!session) return;
  await fetch("/api/auth/claim", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${session.token}` },
    body: JSON.stringify({ ids }),
  }).catch(() => {});
}

// an ended session (expired, signed out elsewhere) signs out here
if (session)
  void fetch("/api/auth/me", { headers: { authorization: `Bearer ${session.token}` } })
    .then((r) => {
      if (r.status === 401) signOut();
    })
    .catch(() => {});

// ── project ownership in this browser: which projects each signed-in user created (the lists show only those).
// The server also records the owner (projects.user_id), which is what usage is counted by.
const OWNED_KEY = "pm-dummy-owned";

/** Record that the signed-in user created this project. */
export function claimProject(id: string) {
  if (!session) return;
  const owned = read<Record<string, string[]>>(OWNED_KEY, {});
  const mine = owned[session.email] ?? [];
  if (!mine.includes(id)) write(OWNED_KEY, { ...owned, [session.email]: [...mine, id] });
}

/** Add several existing projects to the signed-in user (e.g. videos made before accounts existed). */
export function claimProjects(ids: string[]) {
  if (!session) return;
  const owned = read<Record<string, string[]>>(OWNED_KEY, {});
  const mine = new Set(owned[session.email] ?? []);
  ids.forEach((id) => mine.add(id));
  write(OWNED_KEY, { ...owned, [session.email]: [...mine] });
  void claimOnServer(ids);
}

/** Ids of projects that belong to any account on this browser (the rest were made before accounts existed). */
export function projectIdsOfAnyAccount(): Set<string> {
  return new Set(Object.values(read<Record<string, string[]>>(OWNED_KEY, {})).flat());
}

/** Ids of the projects the signed-in user created (empty when signed out). */
export function ownedProjectIds(): Set<string> {
  if (!session) return new Set();
  return new Set(read<Record<string, string[]>>(OWNED_KEY, {})[session.email] ?? []);
}

export function signOut() {
  if (session) void fetch("/api/auth/logout", { method: "POST", headers: { authorization: `Bearer ${session.token}` } }).catch(() => {});
  session = null;
  write(SESSION_KEY, null);
  emit();
}
