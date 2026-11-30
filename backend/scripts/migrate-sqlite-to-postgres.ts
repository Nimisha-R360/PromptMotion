/**
 * One-off copy of the old SQLite database (data/prompt-motion.db) into PostgreSQL.
 *
 *   npm run db:import-sqlite                      # uses DATABASE_URL and data/prompt-motion.db
 *   SQLITE_PATH=/path/to/old.db npm run db:import-sqlite
 *
 * Idempotent: rows that already exist in Postgres are skipped, so it can be re-run safely. Uploaded files stay where
 * they are (data/uploads); only their rows are copied. Applies the Postgres migrations first.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { Client } from "pg";

const DATA_DIR = process.env.DATA_DIR ?? path.join(process.cwd(), "data");
const SQLITE_PATH = process.env.SQLITE_PATH ?? path.join(DATA_DIR, "prompt-motion.db");
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://prompt_motion:prompt_motion@127.0.0.1:5433/prompt_motion";
const MIGRATIONS_DIR = path.join(process.cwd(), "db", "migrations");

type Row = Record<string, unknown>;
const parse = (v: unknown, fallback: unknown) => {
  if (typeof v !== "string" || !v) return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};
const j = (v: unknown) => JSON.stringify(v ?? null);

async function migrate(pg: Client) {
  await pg.query("SELECT pg_advisory_lock(727274001)");
  try {
    await pg.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const applied = new Set((await pg.query<{ version: string }>("SELECT version FROM schema_migrations")).rows.map((r) => r.version));
    for (const f of fs.readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith(".sql")).sort()) {
      if (applied.has(f)) continue;
      await pg.query("BEGIN");
      await pg.query(fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));
      await pg.query("INSERT INTO schema_migrations (version) VALUES ($1)", [f]);
      await pg.query("COMMIT");
      console.log(`applied ${f}`);
    }
  } finally {
    await pg.query("SELECT pg_advisory_unlock(727274001)");
  }
}

async function main() {
  if (!fs.existsSync(SQLITE_PATH)) {
    console.log(`No SQLite database at ${SQLITE_PATH} — nothing to import.`);
    return;
  }
  const lite = new Database(SQLITE_PATH, { readonly: true, fileMustExist: true });
  const has = (table: string) => !!lite.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
  const all = (sql: string) => lite.prepare(sql).all() as Row[];
  const pg = new Client({ connectionString: DATABASE_URL });
  await pg.connect();
  await migrate(pg);

  const counts: Record<string, number> = {};
  const add = (k: string, n: number | null) => (counts[k] = (counts[k] ?? 0) + (n ?? 0));
  await pg.query("BEGIN");
  try {
    for (const p of all(`SELECT * FROM projects`)) {
      const r = await pg.query(
        `INSERT INTO projects (id, title, mode, prompt, theme, mood, stage, current_index, source_name, options, voice, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (id) DO NOTHING`,
        [p.id, p.title, p.mode, p.prompt, p.theme, p.mood, p.stage, p.current_index, p.source_name, j(parse(p.options_json, {})), j(parse(p.voice_json, {})), p.created_at, p.updated_at],
      );
      add("projects", r.rowCount);
    }
    for (const s of all(`SELECT * FROM slides ORDER BY id`)) {
      const r = await pg.query(
        `INSERT INTO slides (id, project_id, idx, status, brief, spec, revision, history, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT DO NOTHING`,
        [s.id, s.project_id, s.idx, s.status, j(parse(s.brief_json, {})), s.spec_json ? j(parse(s.spec_json, null)) : null, s.revision, j(parse(s.history_json, [])), s.updated_at],
      );
      add("slides", r.rowCount);
    }
    for (const m of all(`SELECT * FROM messages ORDER BY id`)) {
      const r = await pg.query(
        `INSERT INTO messages (id, project_id, role, kind, content, meta, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
        [m.id, m.project_id, m.role, m.kind, m.content, m.meta_json ? j(parse(m.meta_json, null)) : null, m.created_at],
      );
      add("messages", r.rowCount);
    }
    for (const a of all(`SELECT * FROM assets ORDER BY created_at, rowid`)) {
      const r = await pg.query(`INSERT INTO assets (id, project_id, mime, file, bytes, name, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`, [
        a.id,
        a.project_id,
        a.mime,
        a.file,
        a.bytes,
        a.name ?? "",
        a.created_at,
      ]);
      add("assets", r.rowCount);
    }
    if (has("app_settings"))
      for (const s of all(`SELECT * FROM app_settings`)) {
        const r = await pg.query(`INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING`, [s.key, s.value, s.updated_at]);
        add("app_settings", r.rowCount);
      }
    if (has("agent_memory"))
      for (const m of all(`SELECT * FROM agent_memory`)) {
        const r = await pg.query(`INSERT INTO agent_memory (project_id, messages, version, updated_at) VALUES ($1, $2, 1, $3) ON CONFLICT (project_id) DO NOTHING`, [
          m.project_id,
          j(parse(m.messages_json, [])),
          m.updated_at,
        ]);
        add("agent_memory", r.rowCount);
      }
    // explicit ids were inserted: move the sequences past them
    for (const [table, col] of [["slides", "id"], ["messages", "id"]])
      await pg.query(`SELECT setval(pg_get_serial_sequence('${table}', '${col}'), GREATEST((SELECT COALESCE(MAX(${col}), 0) FROM ${table}), 1))`);
    await pg.query("COMMIT");
  } catch (e) {
    await pg.query("ROLLBACK");
    throw e;
  } finally {
    lite.close();
    await pg.end();
  }
  console.log("Imported:", counts);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
