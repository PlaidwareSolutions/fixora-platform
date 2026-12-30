-- 0182_commerce-unreadable-provider-events.sql (G-COM-006-3; a provisional number until landing)
-- owner: commerce
--
-- The payment provider can send an authentic event that Fixora has no exact reading of: a new status, a
-- new type, another shape. A person must hear of it, and nothing may be concluded from it.
--
-- commerce.unreadable_provider_events: which event it was, once per provider and event id, and the
-- reconciliation item of kind UNREADABLE_PROVIDER_EVENT it belongs to. Commerce opens at most one such item
-- at a time per provider, under an advisory lock, and keeps EVERY event with it: the provider was answered
-- 2xx and does not send it again, so one that is not kept would reach nobody.
--
-- Expand only: one new table. Append only. Only SQL valid on PostgreSQL 16 and 18.
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.unreadable_provider_events (
  provider text NOT NULL CONSTRAINT unreadable_provider_events_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  provider_event_id text NOT NULL CONSTRAINT unreadable_provider_events_event_id_check
    CHECK (provider_event_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  event_type text NOT NULL CONSTRAINT unreadable_provider_events_event_type_check
    CHECK (event_type ~ '^[a-z][a-z0-9_.]{0,99}$'),
  -- the provider's own reference of the account the event is about
  provider_payee_reference text NOT NULL
    CONSTRAINT unreadable_provider_events_provider_payee_reference_check
    CHECK (provider_payee_reference ~ '^[A-Za-z0-9_-]{1,200}$'),
  reconciliation_item_id uuid NOT NULL REFERENCES commerce.reconciliation_items (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT unreadable_provider_events_pkey PRIMARY KEY (provider, provider_event_id)
);

CREATE INDEX unreadable_provider_events_item_idx
  ON commerce.unreadable_provider_events (reconciliation_item_id, created_at, provider_event_id);

CREATE TRIGGER unreadable_provider_events_append_only
  BEFORE UPDATE OR DELETE ON commerce.unreadable_provider_events
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER unreadable_provider_events_no_truncate
  BEFORE TRUNCATE ON commerce.unreadable_provider_events
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.unreadable_provider_events IS 'CONFIDENTIAL: an authentic payment provider event Fixora could not read, by its id, type and account only, and the reconciliation item that tells a person (never its content; append only).';
