-- 0109_platform-event-redeliveries.sql (G-PLAT-EVT-REDELIVER-1)
-- owner: platform
--
-- The operator's audited re-delivery of ONE published event to ONE named consumer (plan
-- docs/implementation/G-PLAT-EVT-REDELIVER-1-plan.md D-2 to D-5; Initial Deployment Specification
-- section 19). The file number is provisional: the lead renumbers it at merge (a file rename and this
-- header line only; no other statement names the number). Expand only: one table, two indexes, no
-- function, no trigger. Only SQL valid on PostgreSQL 16 and 18.
--
-- platform.event_redeliveries: one row per request. The API inserts it as REQUESTED (staff route
-- requestEventRedelivery, in the transaction of its audit row event.redelivery.request, which holds
-- the operator's reason); the worker's event-redelivery job delivers the stored envelope to that
-- consumer only and writes the outcome once: DELIVERED or ALREADY_APPLIED (no code), FAILED (the
-- consumer's stable error code) or REFUSED (the refusal code). The CHECKs pair the status with the
-- outcome code and the completion time, so a pending row has neither and a finished row has its
-- time and, when FAILED or REFUSED, exactly one code. At most one REQUESTED row per (event,
-- consumer) by the partial unique index; a finished row never blocks a new request.
--
-- No foreign key to platform.outbox_events: a delivered outbox row expires 30 days after delivery
-- (delivered-outbox-event), and the request record outlives it. Identifiers, a consumer name, codes
-- and instants only: no payload, no message, no reason. Retention class event-redelivery-request is
-- deferred (no period decided): every row is kept and nothing is purged.
CREATE TABLE platform.event_redeliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  -- the consumer-name grammar of @fixora/platform-idempotency (CONSUMER_NAME_PATTERN, at most 100)
  consumer text NOT NULL CONSTRAINT event_redeliveries_consumer_check
    CHECK (length(consumer) <= 100 AND consumer ~ '^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$'),
  requested_by_user_id uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT event_redeliveries_status_check
    CHECK (status IN ('REQUESTED', 'DELIVERED', 'ALREADY_APPLIED', 'FAILED', 'REFUSED')),
  -- a stable error code of the taxonomy grammar, never a message
  outcome_code text CONSTRAINT event_redeliveries_outcome_code_check
    CHECK (outcome_code IS NULL OR (length(outcome_code) <= 128 AND outcome_code ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$')),
  completed_at timestamptz,
  CONSTRAINT event_redeliveries_outcome_check CHECK (
    (status = 'REQUESTED' AND outcome_code IS NULL AND completed_at IS NULL)
    OR (status IN ('DELIVERED', 'ALREADY_APPLIED') AND outcome_code IS NULL AND completed_at IS NOT NULL)
    OR (status IN ('FAILED', 'REFUSED') AND outcome_code IS NOT NULL AND completed_at IS NOT NULL)
  )
);

-- One pending request per (event, consumer): a second is refused (EVENT_REDELIVERY_PENDING).
CREATE UNIQUE INDEX event_redeliveries_pending_key
  ON platform.event_redeliveries (event_id, consumer)
  WHERE status = 'REQUESTED';

-- The worker's scan: the pending requests, oldest first. It empties as requests finish.
CREATE INDEX event_redeliveries_pending_idx
  ON platform.event_redeliveries (requested_at, id)
  WHERE status = 'REQUESTED';

COMMENT ON TABLE platform.event_redeliveries IS 'INTERNAL. Operator requests to re-deliver one published event to one named consumer (G-PLAT-EVT-REDELIVER-1): event id, consumer name, the requesting staff user id, instants, a status (REQUESTED, DELIVERED, ALREADY_APPLIED, FAILED, REFUSED) and a stable outcome code; no payload, message or reason (the reason is in the audit row). Inserted by the API, finished once by the worker. Retention class event-redelivery-request is deferred: no period is decided and nothing is purged.';
