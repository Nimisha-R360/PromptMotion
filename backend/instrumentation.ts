/** Runs once when a server instance starts: apply database migrations, start the agent's memory worker and the Bin's purge. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ready } = await import("@/lib/db");
  try {
    await ready();
  } catch (e) {
    // the API still starts (requests retry the migration) — but say why the database is unusable
    console.error("[db] migrations failed:", (e as Error).message);
  }
  const { startMemoryWorker } = await import("@agents/memory/worker");
  startMemoryWorker();
  // videos kept in the Bin for 30 days are removed for good
  const { startBinPurger } = await import("@/lib/bin");
  startBinPurger();
}
