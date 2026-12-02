-- Long-running work on a project (agent turn, outline, slide design, voiceover) as a durable job.
--
--  * At most one running job per project, across every server instance (partial unique index) — replaces the
--    in-memory lock, which only worked with a single server.
--  * The server that runs a job refreshes heartbeat_at; a job whose heartbeat is older than ~45s belonged to a
--    server that stopped, and is marked failed the next time someone starts work on that project.
--  * cancel_requested is how the Stop button reaches the job on whichever instance runs it (checked on heartbeat).
--  * label is the latest status text, so a client that reconnects (reload, dropped stream) can show progress and
--    pick up the result when the job finishes.
CREATE TABLE IF NOT EXISTS project_jobs (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('agent', 'outline', 'slide', 'voice')),
  status           TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'cancelled')),
  label            TEXT,
  cancel_requested BOOLEAN NOT NULL DEFAULT false,
  error            TEXT,
  started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  heartbeat_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at      TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS project_jobs_one_running ON project_jobs (project_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS project_jobs_by_project ON project_jobs (project_id, started_at DESC);
