import { useSyncExternalStore } from "react";

/**
 * DUMMY authentication — a placeholder until SSO replaces sign-in and sign-up.
 *
 * Accounts and the session live in this browser's localStorage only: nothing is sent to the server, the backend does
 * not check it, and it protects nothing. Passwords are stored as a SHA-256 hash so they are not kept in plain text,
 * but this is not real security. When SSO lands, replace `signIn` / `signUp` / `signOut` / `useSession` with the SSO
 * client and delete the local account store.
 */

export interface Session {
  name: string;
  email: string;
  signedInAt: number;
}

interface StoredUser {
  name: string;
  email: string;
  passwordHash: string;
}

const USERS_KEY = "pm-dummy-users";
const SESSION_KEY = "pm-dummy-session";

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

// ── a tiny store so every component sees sign-in / sign-out at once
const listeners = new Set<() => void>();
let session: Session | null = read<Session | null>(SESSION_KEY, null);
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  // another tab signed in or out
  const onStorage = (e: StorageEvent) => {
    if (e.key === SESSION_KEY) {
      session = read<Session | null>(SESSION_KEY, null);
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
export const hasSession = () => !!read<Session | null>(SESSION_KEY, null);

/** Where things live: the landing page is the public front door, the app (index.html) sits behind sign-in. */
export const ROUTES = {
  landing: "/landing",
  app: "/",
  login: "/#/login",
  signup: "/#/signup",
} as const;

async function hash(text: string): Promise<string> {
  const data = new TextEncoder().encode(`pm-dummy:${text}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class AuthError extends Error {}

const normEmail = (e: string) => e.trim().toLowerCase();
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD = 8;

function start(user: { name: string; email: string }) {
  session = { name: user.name, email: user.email, signedInAt: Date.now() };
  write(SESSION_KEY, session);
  emit();
}

export async function signUp(name: string, email: string, password: string) {
  const users = read<StoredUser[]>(USERS_KEY, []);
  const e = normEmail(email);
  if (!name.trim()) throw new AuthError("Enter your name.");
  if (!EMAIL_RE.test(e)) throw new AuthError("Enter a valid email address.");
  if (password.length < MIN_PASSWORD) throw new AuthError(`Use at least ${MIN_PASSWORD} characters for the password.`);
  if (users.some((u) => u.email === e)) throw new AuthError("An account with this email already exists — sign in instead.");
  const user = { name: name.trim(), email: e, passwordHash: await hash(password) };
  write(USERS_KEY, [...users, user]);
  start(user);
}

export async function signIn(email: string, password: string) {
  const e = normEmail(email);
  const user = read<StoredUser[]>(USERS_KEY, []).find((u) => u.email === e);
  if (!user || user.passwordHash !== (await hash(password))) throw new AuthError("That email and password don't match an account.");
  start(user);
}

// ── project ownership (dummy): which projects each signed-in user created, kept in this browser
// The backend has no users yet, so the client records the projects a user creates and lists only those. With SSO,
// the backend should own this (a user_id on every project) and this map goes away.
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
  session = null;
  write(SESSION_KEY, null);
  emit();
}
