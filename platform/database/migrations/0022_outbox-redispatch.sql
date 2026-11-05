-- 0022_outbox-redispatch.sql (FIX-EVT-003B)
-- owner: platform
--
-- The redispatch sweep's completion mark on the outbox (FIX-EVT-003B decision D2). Expand only: one
-- delivery column and one partial index. redispatch_settled_at is set by the worker's redispatch
-- sweep once PostgreSQL shows nothing more to send for a published row: every registered consumer
-- that reads the event has applied it (its marker exists), has an open failure record (an operator
-- owns it), or does not read the version; or the row aged past the redelivery cutoff and was
-- recorded for an operator check. A row with a null value and a published_at is one the sweep still
-- watches. published_at itself is never changed by the sweep (the dispatcher's publication mark is
-- untouched). The immutability trigger names only the fourteen event columns, so the new delivery
-- column is writable without re-creating it.
-- Rows already published when this migration runs take their own published_at: the sweep did not
-- exist for them, and no homeowner outside the team has used the platform yet (FIX-EVT-003B). The
-- column lives and dies with its row, so the retention class delivered-outbox-event covers it.
-- Locking and the backfill's limit: the ADD COLUMN, the backfill UPDATE and the CREATE INDEX run in
-- this one migration transaction, and the ADD COLUMN takes ACCESS EXCLUSIVE on platform.outbox_events
-- for its length. At pre-launch scale (Development and Staging hold a handful of rows, no homeowner
-- outside the team) that is milliseconds and acceptable; a table of real volume would need the steps
-- split (add the column, backfill in batches, build the index concurrently). Because the backfill
-- marks every existing published row settled, a job already lost from Redis before this migration
-- stays lost: the sweep never examines those rows. Accepted because nothing real depends on them.
ALTER TABLE platform.outbox_events ADD COLUMN redispatch_settled_at timestamptz;

UPDATE platform.outbox_events SET redispatch_settled_at = published_at WHERE published_at IS NOT NULL;

-- The sweep's scan: published rows it still watches, oldest first. It empties as rows settle.
CREATE INDEX outbox_events_redispatch_idx ON platform.outbox_events (published_at, id)
  WHERE published_at IS NOT NULL AND redispatch_settled_at IS NULL;

COMMENT ON COLUMN platform.outbox_events.redispatch_settled_at IS 'When the redispatch sweep (FIX-EVT-003B) finished with a published row: every consumer applied or owns it, or it was recorded for an operator check. Null while the sweep still watches it. Delivery column; not an event column.';
