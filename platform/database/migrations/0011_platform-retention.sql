-- 0011_platform-retention.sql (FIX-DATA-007)
-- owner: platform
--
-- The storage side of the retention registry and the scheduled expiry job (FD-14 statement 8;
-- Initial Deployment Specification sections 62 and 63). Expand only: three partial indexes that
-- bound every expiry scan, the resolution time of a job failure, and the run-state table of the
-- worker's scheduler. No row is deleted here; the windows live only in the registry of
-- @fixora/platform-retention, never in SQL. The statements touch the tables in the order running
-- code locks them (an idempotent request claims idempotency_records before its command writes
-- outbox_events; a dispatcher tick writes outbox_events and then, when it parks, job_failures), so
-- this transaction never waits on them in the opposite order from a running one (FIX-DATA-007 D13).

-- HTTP idempotency records written before FIX-DATA-007 have a null expires_at; the expiry operation
-- of @fixora/platform-idempotency finds them by creation time through this index (decision D5). It
-- holds only those rows, so it empties itself 30 days after this build ships.
CREATE INDEX idempotency_records_http_unexpired_idx ON platform.idempotency_records (created_at)
  WHERE expires_at IS NULL AND operation LIKE 'http:%';

-- Delivered rows expire 30 days after published_at; unpublished and parked rows (published_at null)
-- are outside this index and never expire.
CREATE INDEX outbox_events_published_idx ON platform.outbox_events (published_at)
  WHERE published_at IS NOT NULL;

-- When a failure record was resolved (decision D6): set on resolution, cleared when the job fails
-- again. Rows resolved before this migration take the migration time, so none of them expires before
-- one year after it. No CHECK ties it to status: an older build resolving a row during a rolling
-- deploy must not be refused.
ALTER TABLE platform.job_failures ADD COLUMN resolved_at timestamptz;

UPDATE platform.job_failures SET resolved_at = now() WHERE status = 'resolved' AND resolved_at IS NULL;

CREATE INDEX job_failures_resolved_idx ON platform.job_failures (resolved_at)
  WHERE status = 'resolved';

COMMENT ON COLUMN platform.job_failures.resolved_at IS 'When the record was resolved (FIX-DATA-007); null while open. Resolved records expire one year after it (FD-14 statement 8).';

-- One row per scheduled job of the worker's scheduler (decision D7): the lease that keeps two
-- replicas from running the same job at once, and the record of the last run. Overwritten on every
-- run, so the table cannot grow and needs no retention class (decision D15).
CREATE TABLE platform.scheduled_jobs (
  job_name text PRIMARY KEY CHECK (job_name ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  lease_token uuid,
  lease_expires_at timestamptz,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_succeeded_at timestamptz,
  last_outcome text CHECK (last_outcome IN ('running', 'succeeded', 'partial', 'failed', 'interrupted')),
  last_summary jsonb,
  last_correlation_id uuid,
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))
);

COMMENT ON TABLE platform.scheduled_jobs IS 'Run state of the scheduled jobs of fixora-worker (FIX-DATA-007): one row per job, holding the run lease (token and expiry, null together when free) and the last run''s start, end, outcome, per-class summary and correlation. Internal; overwritten on every run; never authoritative business data.';
