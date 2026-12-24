-- 0149_commerce-early-dispute.sql (G-COM-005-2)
-- owner: commerce
--
-- What a dispute's webhook said about the charge it disputes, kept with its recorded fact (plan
-- docs/implementation/FIX-COM-005-plan.md, section G-COM-005-2; ADR-0019 PC-7; ADR-0021 SC-3 item
-- 6). A dispute can be reported before the answer of the capture it disputes is recorded. Without
-- these two values the kept fact could never be joined to its payment. Expand only: two nullable
-- columns, two indexes and one new table; no row is changed. Only SQL valid on PostgreSQL 16 and 18.
--
-- provider_event_facts.dispute_stage: the stage the provider stated. provider_event_facts.
-- disputed_reference: the provider's opaque reference of the disputed charge. Both are set only on a
-- DISPUTE fact, and the reference only with a stage (the normalised payload's rule). A row written
-- before these columns keeps NULL and stays with a person, as before. The table stays append only.
--
-- commerce.provider_event_fact_sweep_failures: each time the provider sweep failed on a dispute whose
-- capture is recorded, so a temporary failure is tried again on a later run and a person gets it after
-- a bounded number of them. Written in a transaction of its own after the failed one rolled back. Ids,
-- a number, a stable code and an instant only. Retention: the deferred class
-- commerce-provider-event-fact-sweep-failure, blocked by OD-W6-14 like every commerce record; the
-- schema refuses UPDATE, DELETE and TRUNCATE.

ALTER TABLE commerce.provider_event_facts
  ADD COLUMN dispute_stage text CONSTRAINT provider_event_facts_dispute_stage_check
    CHECK (dispute_stage IN ('OPENED', 'UPDATED', 'FUNDS_WITHDRAWN', 'FUNDS_REINSTATED',
      'CLOSED_WON', 'CLOSED_LOST', 'CLOSED_OTHER')),
  ADD COLUMN disputed_reference text CONSTRAINT provider_event_facts_disputed_reference_check
    CHECK (disputed_reference ~ '^[\x21-\x7e]{1,255}$');

ALTER TABLE commerce.provider_event_facts
  ADD CONSTRAINT provider_event_facts_dispute_detail_check
    CHECK ((dispute_stage IS NULL OR subject = 'DISPUTE')
      AND (disputed_reference IS NULL OR dispute_stage IS NOT NULL));

COMMENT ON COLUMN commerce.provider_event_facts.disputed_reference IS 'CONFIDENTIAL: the provider''s opaque identifier of the disputed charge; never logged.';

-- the disputes that name a payment's capture (payout eligibility), and the capture a dispute names
CREATE INDEX provider_event_facts_disputed_reference_idx
  ON commerce.provider_event_facts (disputed_reference)
  WHERE disputed_reference IS NOT NULL;
CREATE INDEX payment_captures_provider_reference_idx
  ON commerce.payment_captures (provider_reference);

CREATE TABLE commerce.provider_event_fact_sweep_failures (
  provider_event_id uuid NOT NULL REFERENCES commerce.provider_event_facts (provider_event_id),
  attempt integer NOT NULL CONSTRAINT provider_event_fact_sweep_failures_attempt_check
    CHECK (attempt >= 1),
  error_code text NOT NULL CONSTRAINT provider_event_fact_sweep_failures_error_code_check
    CHECK (error_code ~ '^[A-Z][A-Z0-9_]{0,99}$'),
  failed_at timestamptz NOT NULL CONSTRAINT provider_event_fact_sweep_failures_failed_at_check
    CHECK (isfinite(failed_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_event_id, attempt)
);

CREATE TRIGGER provider_event_fact_sweep_failures_append_only
  BEFORE UPDATE OR DELETE ON commerce.provider_event_fact_sweep_failures
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER provider_event_fact_sweep_failures_no_truncate
  BEFORE TRUNCATE ON commerce.provider_event_fact_sweep_failures
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.provider_event_fact_sweep_failures IS 'INTERNAL: each failed attempt of the provider sweep to apply one kept dispute (ids, a stable code and instants; append only).';
