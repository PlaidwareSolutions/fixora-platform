-- 0119_ecosystem-deliveries-and-attention.sql (FIX-ECO-004)
-- owner: ecosystem
--
-- Expand-only changes the Ecosystem delivery consumer and jobs need (FIX-ECO-004 plan decisions
-- D-4, D-7, D-9, D-14, D-19). Code and tests name it by its slug,
-- `_ecosystem-deliveries-and-attention.sql`. Nothing existing is rewritten and no row is
-- backfilled (no delivery exists before this requirement: nothing created one). No column holds a
-- secret, a payload, an address, a partner's wording or a person (OD-W10-04 A; G-ECO-DEL-1): the
-- outbound body is rebuilt on every attempt from typed columns. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. The test event type `WEBHOOK_TEST` (G-ECO-001-2) is admitted on both closed lists: each CHECK is
--    dropped and re-added as a superset of the old one.
-- 2. ecosystem.webhook_deliveries: the attempt counter and its instants (FIX-ECO-006 hand-off), and
--    what the partner body is rebuilt from: the integration the event is about and the instant it
--    occurred. The integration must be one of the delivery's own partner (composite key), so a
--    partner is never told about another partner's integration. Both are fixed once written.
-- 3. ecosystem.attention_items: the OD-W10-14 A flag of an item needing a person (a delivery that
--    ended FAILED_FINAL, a health check, sync or reconciliation finding). Closed kinds and reason
--    codes, ids only; at most one open item per kind, subject and reason; append only. The staff list and the
--    resolution are FIX-ECO-005's (plan D-15).

ALTER TABLE ecosystem.partner_entitlements
  DROP CONSTRAINT partner_entitlements_entitlement_key_check,
  ADD CONSTRAINT partner_entitlements_entitlement_key_check
    CHECK (entitlement_key IN (
      'PARTNER_CREATED', 'INTEGRATION_CONFIGURED', 'INTEGRATION_ACTIVATED', 'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED', 'EXTERNAL_IDENTIFIER_MAPPED', 'WEBHOOK_DELIVERY_FAILED',
      'EXTERNAL_CATALOG_SYNCED', 'WEBHOOK_TEST'
    ));

ALTER TABLE ecosystem.webhook_deliveries
  DROP CONSTRAINT webhook_deliveries_event_type_check,
  ADD CONSTRAINT webhook_deliveries_event_type_check
    CHECK (event_type IN (
      'PARTNER_CREATED', 'INTEGRATION_CONFIGURED', 'INTEGRATION_ACTIVATED', 'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED', 'EXTERNAL_IDENTIFIER_MAPPED', 'WEBHOOK_DELIVERY_FAILED',
      'EXTERNAL_CATALOG_SYNCED', 'WEBHOOK_TEST'
    ));

ALTER TABLE ecosystem.webhook_deliveries
  ADD COLUMN attempts_made integer NOT NULL DEFAULT 0 CONSTRAINT webhook_deliveries_attempts_made_check
    CHECK (attempts_made >= 0),
  ADD COLUMN last_attempted_at timestamptz,
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN subject_integration_id uuid,
  ADD COLUMN source_occurred_at timestamptz,
  ADD CONSTRAINT webhook_deliveries_attempt_times_check
    CHECK ((last_attempted_at IS NULL) = (attempts_made = 0)
      AND (last_attempted_at IS NULL OR isfinite(last_attempted_at))
      AND (next_attempt_at IS NULL OR isfinite(next_attempt_at))),
  -- a retry is scheduled only while RETRYING, and a RETRYING delivery always has one
  ADD CONSTRAINT webhook_deliveries_next_attempt_check
    CHECK ((next_attempt_at IS NOT NULL) = (state = 'RETRYING')),
  ADD CONSTRAINT webhook_deliveries_subject_pair_check
    CHECK ((subject_integration_id IS NULL) = (source_occurred_at IS NULL)
      AND (source_occurred_at IS NULL OR isfinite(source_occurred_at))),
  -- the integration the event is about belongs to the delivery's own partner
  ADD CONSTRAINT webhook_deliveries_subject_fkey FOREIGN KEY (subject_integration_id, partner_id)
    REFERENCES ecosystem.integrations (id, partner_id);

CREATE INDEX webhook_deliveries_due_idx
  ON ecosystem.webhook_deliveries (next_attempt_at) WHERE state = 'RETRYING';
CREATE INDEX webhook_deliveries_pending_idx
  ON ecosystem.webhook_deliveries (created_at) WHERE state = 'PENDING';

-- The identity guard now also fixes what the body is rebuilt from.
CREATE OR REPLACE FUNCTION ecosystem.webhook_deliveries_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.integration_id IS DISTINCT FROM OLD.integration_id
    OR NEW.webhook_endpoint_id IS DISTINCT FROM OLD.webhook_endpoint_id
    OR NEW.partner_entitlement_id IS DISTINCT FROM OLD.partner_entitlement_id
    OR NEW.event_type IS DISTINCT FROM OLD.event_type
    OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
    OR NEW.subject_integration_id IS DISTINCT FROM OLD.subject_integration_id
    OR NEW.source_occurred_at IS DISTINCT FROM OLD.source_occurred_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.webhook_deliveries identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'webhook_deliveries_identity_fixed';
  END IF;
  IF NEW.attempts_made < OLD.attempts_made THEN
    RAISE EXCEPTION 'ecosystem.webhook_deliveries attempts are never uncounted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'webhook_deliveries_attempts_counted';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON COLUMN ecosystem.webhook_deliveries.attempts_made IS 'INTERNAL: attempts made, the first included; a pre-send refusal is not counted.';
COMMENT ON COLUMN ecosystem.webhook_deliveries.next_attempt_at IS 'INTERNAL: when the retry is due; set only while RETRYING.';
COMMENT ON COLUMN ecosystem.webhook_deliveries.subject_integration_id IS 'INTERNAL: the integration of the delivery''s own partner the event is about; the partner body is rebuilt from it.';
COMMENT ON COLUMN ecosystem.webhook_deliveries.source_event_id IS 'INTERNAL: a canonical event''s id, by reference (no foreign key), or a fresh id for WEBHOOK_TEST (no canonical event exists for it).';
COMMENT ON COLUMN ecosystem.webhook_deliveries.source_occurred_at IS 'INTERNAL: when the delivered event occurred.';

-- Attention item (OD-W10-14 A; plan D-14) -------------------------------------------------------

CREATE TABLE ecosystem.attention_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CONSTRAINT attention_items_kind_check
    CHECK (kind IN (
      'DELIVERY_FAILED_FINAL', 'PARTNER_HEALTH_CHECK_FAILED', 'INTEGRATION_SYNC_FAILED',
      'CATALOG_SYNC_FAILED', 'IDENTIFIER_RECONCILIATION_DIFFERENCE'
    )),
  partner_id uuid NOT NULL CONSTRAINT attention_items_partner_id_fkey
    REFERENCES ecosystem.partners (id),
  integration_id uuid,
  -- the delivery, integration or external identifier the item is about (by kind)
  subject_id uuid NOT NULL,
  reason_code text NOT NULL CONSTRAINT attention_items_reason_code_check
    CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  raised_at timestamptz NOT NULL CONSTRAINT attention_items_raised_at_check
    CHECK (isfinite(raised_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attention_items_integration_fkey FOREIGN KEY (integration_id, partner_id)
    REFERENCES ecosystem.integrations (id, partner_id)
);

-- one item per kind, subject and reason while it is open (no resolution exists yet: every item is
-- open; FIX-ECO-005 makes this index partial, WHERE resolved_at IS NULL, when it adds resolution)
CREATE UNIQUE INDEX attention_items_open_key
  ON ecosystem.attention_items (kind, subject_id, reason_code);
CREATE INDEX attention_items_raised_idx ON ecosystem.attention_items (raised_at);

CREATE TRIGGER attention_items_append_only
  BEFORE UPDATE OR DELETE ON ecosystem.attention_items
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_append_only_change();
CREATE TRIGGER attention_items_no_truncate
  BEFORE TRUNCATE ON ecosystem.attention_items
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_append_only_change();

COMMENT ON TABLE ecosystem.attention_items IS 'INTERNAL: an integration item needing a person (OD-W10-14 A): a delivery that ended FAILED_FINAL or a job finding; closed codes and ids only (append only; the resolution is FIX-ECO-005''s).';
