// Import this FIRST in a test that uses the database. lib/db.ts reads DATABASE_URL (and lib/assets.ts DATA_DIR) when it
// is first loaded, often through a chain of static imports, so the test's own database and data folder must be set
// before any other import runs; otherwise the test writes into the developer's database.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const ADMIN_URL = process.env.DATABASE_URL ?? "postgres://prompt_motion:prompt_motion@127.0.0.1:5433/prompt_motion";
export const TEST_DB = `pm_${path.basename(process.argv[1] ?? "test").replace(/\W+/g, "_").slice(0, 30)}_${process.pid}`.toLowerCase();
export const TEST_URL = ADMIN_URL.replace(/\/[^/?]+(\?|$)/, `/${TEST_DB}$1`);
export const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pm-test-"));

process.env.DATABASE_URL = TEST_URL;
process.env.DATA_DIR = TEST_DATA_DIR;
// no language model: rule-based fallbacks, fast and deterministic
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";

/** Refuse to go on unless the pool really points at the throwaway database. */
export function assertTestDatabase(pool: { options?: { connectionString?: string } }) {
  const url = pool.options?.connectionString ?? "";
  if (!url.includes(`/${TEST_DB}`)) throw new Error(`refusing to run: the database pool points at ${url.replace(/\/\/[^@]*@/, "//***@")}, not the test database`);
}
