-- 0135_operations-timeline.sql (FIX-OPS-004 Part A2)
-- owner: operations
--
-- The unified timeline projection (plan docs/implementation/FIX-OPS-004-plan.md D-14 to D-17;
-- OD-W8-18 option C as A, lead-adopted in founder round 23). The number is the next free one at the
-- time of writing; the queue renumbers it if another lands first (a file rename and this header line
-- only). Expand only: one table, its indexes and triggers. Only SQL valid on PostgreSQL 16 and 18.
--
-- One row per consumed event and per case subject the event names: identifiers, a machine event type,
-- the producing domain and times only (OD-W8-06 placeholder). No payload, no text, no actor. The
-- projection is never authority (invariant 4): it is rebuilt from the outbox if lost, and a redelivery
-- adds nothing (the unique key). Nothing is deleted while OD-W8-12 is open.

CREATE TABLE operations.timeline_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the envelope's event_id
  event_id uuid NOT NULL,
  event_type text NOT NULL CONSTRAINT timeline_entries_event_type_check
    CHECK (char_length(event_type) <= 128 AND event_type ~ '^fixora\.[a-z_]+\.[a-z_]+$'),
  event_version integer NOT NULL CONSTRAINT timeline_entries_event_version_check
    CHECK (event_version >= 1),
  -- the owning domain of the event, for example marketplace-fulfillment
  producer text NOT NULL CONSTRAINT timeline_entries_producer_check
    CHECK (producer ~ '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$' AND char_length(producer) <= 64),
  -- the case subject the event names, by reference only (invariant 1)
  subject_type text NOT NULL CONSTRAINT timeline_entries_subject_type_check
    CHECK (subject_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  subject_id uuid NOT NULL,
  -- the event's occurred_at (when it happened in its owning domain)
  occurred_at timestamptz NOT NULL CONSTRAINT timeline_entries_occurred_at_check
    CHECK (isfinite(occurred_at)),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timeline_entries_event_subject_key UNIQUE (event_id, subject_type, subject_id)
);

CREATE INDEX timeline_entries_subject_order_idx
  ON operations.timeline_entries (subject_type, subject_id, occurred_at, id);

CREATE TRIGGER timeline_entries_append_only
  BEFORE UPDATE ON operations.timeline_entries
  FOR EACH ROW EXECUTE FUNCTION operations.reject_append_only_change();

CREATE TRIGGER timeline_entries_no_delete
  BEFORE DELETE ON operations.timeline_entries
  FOR EACH ROW EXECUTE FUNCTION operations.reject_delete();

CREATE TRIGGER timeline_entries_no_truncate
  BEFORE TRUNCATE ON operations.timeline_entries
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_delete();

COMMENT ON TABLE operations.timeline_entries IS 'INTERNAL: the unified timeline projection: the events of other domains that name a case subject, by event id, type, producer and time (identifiers only; append only; never authority).';
