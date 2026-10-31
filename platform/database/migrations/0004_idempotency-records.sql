-- 0004_idempotency-records.sql (FIX-EVT-004)
-- owner: platform
--
-- The idempotency table of Data Architecture Specification section 13 and Initial Deployment
-- Specification section 40: exactly the nine columns section 13 names, keyed by the operation
-- namespace and the idempotency key so two uses can never collide (FIX-EVT-004 decision D2). Types
-- and nullability are FIX-EVT-004 implementation choices and decide nothing for any other table.
-- First use: event consumers record the events they have processed
-- (operation 'event-consumer:<consumer>', key = event_id, status 'completed') inside their own
-- transaction, written only by @fixora/platform-idempotency, so a redelivered event applies no
-- second effect. FIX-API-003 adds the externally retried HTTP operations (request_hash, status
-- in_progress/completed/failed, result_reference, response_snapshot_or_hash, expires_at) and may
-- extend the table by an expand migration. No foreign key, no trigger (status moves for FIX-API-003),
-- no retention: expires_at is set only by a use that has decided its retention, and a later
-- clean-up job reads the partial index; consumer markers carry no expiry until the dispatcher's
-- redelivery horizon (FIX-EVT-003) decides how long a marker must outlive the last possible
-- redelivery (open decision recorded in the FIX-EVT-004 record). DELETE and TRUNCATE are not
-- guarded here, as for the outbox.
CREATE TABLE platform.idempotency_records (
  idempotency_key text NOT NULL,
  operation text NOT NULL,
  actor_id text,
  request_hash text,
  status text NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
  result_reference text,
  response_snapshot_or_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  PRIMARY KEY (operation, idempotency_key)
);

-- A future clean-up job reads expiring records by time; records without an expiry are never scanned by it.
CREATE INDEX idempotency_records_expires_idx ON platform.idempotency_records (expires_at) WHERE expires_at IS NOT NULL;

COMMENT ON TABLE platform.idempotency_records IS 'Idempotency records (Data Architecture section 13): one row per (operation namespace, idempotency key). Event consumers write operation event-consumer:<consumer> with the event_id as key inside their own transaction (FIX-EVT-004); externally retried operations are FIX-API-003.';
