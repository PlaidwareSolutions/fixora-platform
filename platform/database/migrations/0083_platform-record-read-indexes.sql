-- 0083_platform-record-read-indexes.sql (FIX-PLAT-009)
-- owner: platform
--
-- The read indexes of the staff reads of platform.audit_events and platform.job_failures (plan
-- docs/implementation/FIX-PLAT-009-plan.md D-4, D-9). Expand only: four indexes, no column, no
-- function, no row. Each read is one keyset page, newest first, optionally narrowed by its actor or
-- its subject; these indexes serve the order and those filters so a page is a bounded index range
-- scan. A plain CREATE INDEX (CONCURRENTLY is refused inside the migration transaction) holds new
-- inserts for the build's duration once, at deploy; the reads themselves take only the lock of an
-- ordinary SELECT. The statements touch audit_events before job_failures, the order running code
-- writes them in when both are written (FIX-DATA-007 D13). Only SQL valid on PostgreSQL 16 and 18.
--
-- lock_timeout (review round): a build that cannot take its lock within five seconds fails this
-- migration (the runner rolls the file back with its ledger row, and the deploy stops) instead of
-- queueing behind a long transaction while every audited request queues behind it. SET LOCAL lasts
-- only for this file's own transaction (the runner opens one per file); it is a technical bound,
-- not policy.
SET LOCAL lock_timeout = '5s';

CREATE INDEX audit_events_occurred_idx ON platform.audit_events (occurred_at DESC, audit_id DESC);

CREATE INDEX audit_events_actor_idx ON platform.audit_events (actor_id, occurred_at DESC, audit_id DESC);

CREATE INDEX audit_events_resource_idx
  ON platform.audit_events (resource_type, resource_id, occurred_at DESC, audit_id DESC);

CREATE INDEX job_failures_last_failed_idx ON platform.job_failures (last_failed_at DESC, id DESC);
