import "server-only";
import { nanoid } from "nanoid";
import { exec, one } from "@backend/lib/db";

/**
 * Short leases in Postgres (table service_locks) for work that has no project job to lock on, e.g. one character
 * generation per user at a time, across every server instance. A lease that its holder never released (crash)
 * expires after `ttlMs` and can be taken again. Not a queue: a busy lease is refused, the caller says "busy".
 */

export class LeaseBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeaseBusyError";
  }
}

export async function withLease<T>(key: string, ttlMs: number, busyMessage: string, fn: () => Promise<T>): Promise<T> {
  const owner = nanoid(12);
  const got = await one<{ owner: string }>(
    `INSERT INTO service_locks (key, owner, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))
     ON CONFLICT (key) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at WHERE service_locks.expires_at < now()
     RETURNING owner`,
    [key, owner, ttlMs / 1000],
  );
  if (got?.owner !== owner) throw new LeaseBusyError(busyMessage);
  try {
    return await fn();
  } finally {
    await exec(`DELETE FROM service_locks WHERE key = $1 AND owner = $2`, [key, owner]).catch((e) => console.warn("[lease] couldn't release", key, (e as Error).message));
  }
}
