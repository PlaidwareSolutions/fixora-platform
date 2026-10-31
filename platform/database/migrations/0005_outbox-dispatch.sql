-- 0005_outbox-dispatch.sql (FIX-EVT-003)
-- owner: platform
--
-- The dispatcher side of the outbox (Canonical Event Catalog section 27: retry -> backoff ->
-- persistent failure visibility; Initial Deployment Specification sections 13 and 19). Two delivery
-- columns join platform.outbox_events (expand only; Data Architecture section 12 lists a minimum):
-- next_attempt_at, when a failed dispatch is due again, and parked_at, set when the configured
-- attempts are exhausted so an operator must act (the operator's retry clears both and resets the
-- attempt count; the resolved failure record keeps the last cycle until the job fails again). The fourteen event columns stay immutable (the
-- FIX-EVT-002 trigger, re-created below with the delivery columns named in its message). A row is
-- never deleted here: "do not delete failed events to clear a queue".
-- platform.job_failures (Initial Deployment Specification section 19): one open row per failed job,
-- keyed by job type and job id, holding a stable error code (never a message with values), the
-- attempt count, the first and last failure times, the correlation and, later, the Operations case.
-- Written by @fixora/platform-outbox when a dispatch is parked; the Operations domain fills
-- ops_case_id when it exists. Retention of resolved rows is a later decision.
ALTER TABLE platform.outbox_events ADD COLUMN next_attempt_at timestamptz;
ALTER TABLE platform.outbox_events ADD COLUMN parked_at timestamptz;

-- The dispatcher's claim (unpublished, not parked, due, oldest first) is served by the FIX-EVT-002
-- partial index outbox_events_unpublished_idx (recorded_at) WHERE published_at IS NULL; no new index.

CREATE OR REPLACE FUNCTION platform.outbox_events_event_immutable() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(NEW.id, NEW.event_type, NEW.event_version, NEW.aggregate_type, NEW.aggregate_id,
         NEW.payload_json, NEW.metadata_json, NEW.occurred_at, NEW.recorded_at,
         NEW.correlation_id, NEW.causation_id, NEW.market_id, NEW.actor_type, NEW.actor_id)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.event_type, OLD.event_version, OLD.aggregate_type, OLD.aggregate_id,
         OLD.payload_json, OLD.metadata_json, OLD.occurred_at, OLD.recorded_at,
         OLD.correlation_id, OLD.causation_id, OLD.market_id, OLD.actor_type, OLD.actor_id) THEN
    RAISE EXCEPTION 'platform.outbox_events: the event columns of a row are immutable; only the delivery columns (published_at, attempt_count, last_error, next_attempt_at, parked_at) may change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE platform.job_failures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL,
  job_id text NOT NULL,
  entity_type text,
  entity_id text,
  last_error_code text NOT NULL,
  attempt_count integer NOT NULL CHECK (attempt_count >= 1),
  first_failed_at timestamptz NOT NULL,
  last_failed_at timestamptz NOT NULL,
  correlation_id text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  ops_case_id uuid,
  UNIQUE (job_type, job_id)
);

-- Operators read open failures oldest-last-failure first.
CREATE INDEX job_failures_open_idx ON platform.job_failures (last_failed_at) WHERE status = 'open';

COMMENT ON TABLE platform.job_failures IS 'Persistent failure records (Initial Deployment Specification section 19): one row per (job_type, job_id), open until retried or resolved; a stable error code, never a message with values. Outbox dispatch writes job_type outbox-dispatch with the event id (FIX-EVT-003).';
