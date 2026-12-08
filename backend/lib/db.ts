import "server-only";
import fs from "node:fs";
import path from "node:path";
import { Pool, types, type PoolClient, type QueryResultRow } from "pg";

/**
 * PostgreSQL (+ pgvector) access: one connection pool per server process, migrations applied once under an
 * advisory lock (safe when several instances start together), and small typed helpers.
 */

export const DATA_DIR = process.env.DATA_DIR ?? path.join(process.cwd(), "data");
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://prompt_motion:prompt_motion@127.0.0.1:5433/prompt_motion";
const MIGRATIONS_DIR = path.join(process.cwd(), "db", "migrations");
/** any constant: serialises migrations across instances */
const MIGRATION_LOCK = 727_274_001;

// int8 (COUNT, BIGSERIAL ids) → number (ids stay far below 2^53); timestamptz → ISO string (what the API returns)
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1184, (v) => new Date(v).toISOString());

declare global {
  var __pmPool: Pool | undefined;
  var __pmMigrated: Promise<void> | undefined;
}

function createPool() {
  const pool = new Pool({
    connectionString: DATABASE_URL,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // an idle client losing its connection must not crash the server
  pool.on("error", (e) => console.error("[db] idle client error", e.message));
  return pool;
}

export const pool = (globalThis.__pmPool ??= createPool());
// a dev server keeps its pool across reloads: still apply migrations added since it started
if (process.env.NODE_ENV !== "production") globalThis.__pmMigrated = undefined;

async function migrate() {
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const applied = new Set((await c.query<{ version: string }>("SELECT version FROM schema_migrations")).rows.map((r) => r.version));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files) {
      if (applied.has(f)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
      await c.query("BEGIN");
      try {
        await c.query(sql);
        await c.query("INSERT INTO schema_migrations (version) VALUES ($1)", [f]);
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK");
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await c.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => {});
    c.release();
  }
}

/** dev only: migration files seen at the last check (a new one added while the server runs is applied) */
let seen = "";
let checkedAt = 0;
function newMigrationFiles(): boolean {
  if (process.env.NODE_ENV === "production" || Date.now() - checkedAt < 3000) return false;
  checkedAt = Date.now();
  const now = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort().join("|");
  const changed = seen !== "" && now !== seen;
  seen = now;
  return changed;
}

/** Resolves once the schema is up to date (retried on the next call after a failure). */
export function ready(): Promise<void> {
  if (newMigrationFiles()) globalThis.__pmMigrated = undefined;
  globalThis.__pmMigrated ??= migrate().catch((e) => {
    globalThis.__pmMigrated = undefined;
    throw e;
  });
  return globalThis.__pmMigrated;
}

/** Anything that runs a query: the pool, or a client inside a transaction. */
export type Db = Pick<PoolClient, "query">;

export async function query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = [], db: Db = pool): Promise<T[]> {
  await ready();
  return (await db.query<T>(sql, params)).rows;
}

export async function one<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = [], db: Db = pool): Promise<T | null> {
  return (await query<T>(sql, params, db))[0] ?? null;
}

/** Number of rows changed by an INSERT / UPDATE / DELETE. */
export async function exec(sql: string, params: unknown[] = [], db: Db = pool): Promise<number> {
  await ready();
  return (await db.query(sql, params)).rowCount ?? 0;
}

/** Run `fn` in one transaction (rolled back if it throws). */
export async function tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  await ready();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
