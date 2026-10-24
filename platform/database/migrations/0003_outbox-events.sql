-- 0003_outbox-events.sql (FIX-EVT-002)
-- owner: platform
--
-- The transactional outbox of Data Architecture Specification section 12 and Initial Deployment
-- Specification section 13: every column of the documented minimum plus actor_type and actor_id,
-- which canonical envelope v1 requires (founder decision D3; FIX-EVT-001 hand-off H-2). id holds the
-- envelope event_id, so storage, dispatch and consumer deduplication share one identity. Types,
-- nullability and the time column of the event type/time index are FIX-EVT-002 implementation
-- choices; they decide nothing for any other table. Rows are inserted only by
-- @fixora/platform-outbox inside the owning domain's transaction (Architecture Constitution
-- section 6.5), so a state change and its event commit together or not at all.
-- A recorded event is a fact and is never rewritten (Canonical Event Catalog sections 2 and 5): the
-- trigger below rejects any UPDATE that changes an event column. published_at, attempt_count and
-- last_error stay writable for the dispatcher (FIX-EVT-003). No claim, lock, retry, failure or
-- dead-letter state, no retention and no role or grant: FIX-EVT-003, FD-14 and the database-role
-- model own those.
CREATE TABLE platform.outbox_events (
  id uuid PRIMARY KEY,
  event_type text NOT NULL,
  event_version integer NOT NULL CHECK (event_version >= 1),
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  payload_json jsonb NOT NULL,
  metadata_json jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  published_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error text,
  correlation_id uuid NOT NULL,
  causation_id uuid,
  market_id uuid,
  actor_type text NOT NULL,
  actor_id uuid NOT NULL
);

CREATE INDEX outbox_events_unpublished_idx ON platform.outbox_events (recorded_at)
  WHERE published_at IS NULL;

CREATE INDEX outbox_events_aggregate_idx ON platform.outbox_events (aggregate_id);

CREATE INDEX outbox_events_type_time_idx ON platform.outbox_events (event_type, recorded_at);

CREATE INDEX outbox_events_correlation_idx ON platform.outbox_events (correlation_id);

CREATE FUNCTION platform.outbox_events_event_immutable() RETURNS trigger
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
    RAISE EXCEPTION 'platform.outbox_events: a recorded event is immutable; only published_at, attempt_count and last_error may change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER outbox_events_reject_event_change
  BEFORE UPDATE ON platform.outbox_events
  FOR EACH ROW EXECUTE FUNCTION platform.outbox_events_event_immutable();

COMMENT ON TABLE platform.outbox_events IS 'Transactional outbox of canonical envelope v1 events (FIX-EVT-002); inserted only through @fixora/platform-outbox in the owning domain''s transaction; event columns are immutable, only published_at, attempt_count and last_error change (FIX-EVT-003).';

COMMENT ON COLUMN platform.outbox_events.id IS 'The envelope event_id; consumers deduplicate on it.';

COMMENT ON COLUMN platform.outbox_events.published_at IS 'NULL while unpublished; written by the dispatcher (FIX-EVT-003).';

COMMENT ON COLUMN platform.outbox_events.attempt_count IS 'Dispatch attempts; written by the dispatcher (FIX-EVT-003).';

COMMENT ON COLUMN platform.outbox_events.last_error IS 'Value-free error code of the last failed dispatch attempt; written by the dispatcher (FIX-EVT-003).';
