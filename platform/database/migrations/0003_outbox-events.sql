-- 0003_outbox-events.sql (FIX-EVT-002)
-- owner: platform
--
-- The transactional outbox of Data Architecture Specification sections 11 and 12 and Initial
-- Deployment Specification section 13: a critical state change and the event announcing it are
-- inserted in one transaction, and a worker publishes the row later (FIX-EVT-003). The fifteen
-- columns both specifications name keep their names; actor_type and actor_id are added because
-- envelope v1 (FIX-EVT-001, decision D5) carries them. id is the envelope's event_id and is
-- supplied by the writer: with no database default, only a fully validated event can be inserted.
-- Rows are written only by @fixora/platform-outbox inside the caller's transaction. Types are
-- FIX-EVT-002 implementation choices (approved decision D2); no foreign key, because aggregates
-- live in domain schemas (Data Architecture section 10). No retention, role or grant: clean-up
-- (Initial Deployment Specification: "outbox cleanup/monitoring") and any role model own those.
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

-- Data Architecture section 12 indexes: unpublished rows by recorded time (the dispatcher's and the
-- backlog query's path), aggregate, event type and time, correlation.
CREATE INDEX outbox_events_unpublished_idx ON platform.outbox_events (recorded_at) WHERE published_at IS NULL;
CREATE INDEX outbox_events_aggregate_idx ON platform.outbox_events (aggregate_id);
CREATE INDEX outbox_events_type_time_idx ON platform.outbox_events (event_type, recorded_at);
CREATE INDEX outbox_events_correlation_idx ON platform.outbox_events (correlation_id);

-- An event states a fact that already happened and is never repurposed (Canonical Event Catalog
-- sections 2 and 5; Architecture Constitution section 5.7). The dispatcher may mark delivery
-- (published_at, attempt_count, last_error) but never rewrite what is delivered (decision D3).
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
    RAISE EXCEPTION 'platform.outbox_events: the event columns of a row are immutable; only published_at, attempt_count and last_error may change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER outbox_events_reject_event_change
  BEFORE UPDATE ON platform.outbox_events
  FOR EACH ROW EXECUTE FUNCTION platform.outbox_events_event_immutable();

COMMENT ON TABLE platform.outbox_events IS 'Transactional outbox (FIX-EVT-002): canonical events appended by @fixora/platform-outbox in the caller''s transaction and published later by the dispatcher (FIX-EVT-003); event columns are immutable, delivery columns are the dispatcher''s.';
