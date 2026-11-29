-- 0092_commerce-provider-event-facts.sql (FIX-COM-004 Part 2; reserved as 0111, a batch placeholder of 2026-11-29 the lead may shift at merge)
-- owner: commerce
--
-- Part 2 of the Commerce events and consumers (FIX-COM-004 plan P2-D2 and P2-D4; ADR-0019 PC-7
-- "Commerce keeps the held fact with its record of the webhook"). Expand only: three new tables,
-- nothing else touched, no row deleted. Only SQL valid on PostgreSQL 16 and 18.
--
-- commerce.provider_event_facts: the provider fact a verified payment webhook carried, kept beside
-- its commerce.provider_events row and written once, in the webhook receipt's transaction, by
-- Commerce's recorder (ProcessProviderWebhook). It holds what the fact said (subject, outcome, the
-- provider's amount, the operation id the provider echoed), what it was joined to (the ask: the
-- operation id of Fixora's call, held, or none for a dispute), whether it settles a
-- lost answer (PC-5a: a person confirms) and what the recorder did with it (the disposition, and the
-- reconciliation item it opened or joined). A held or kept fact is re-joined later by the sweep
-- (FIX-COM-004 Part 3), which records what it does in a record of its own: this row never changes.
-- The asked amount is not copied: a re-join reads it again from the provider-call record.
--
-- commerce.provider_event_fact_amounts: the provider's amount of that fact, when it reported one
-- (ADR-0018 columns, NOT NULL like every Commerce amount), written in the same transaction.
--
-- commerce.reconciliation_item_operations: the provider-call operation an item that is not the
-- intent's own (an "unlinked" item: the intent was already resolved) is about, so a second advance
-- of the same call finds the item already open instead of opening another (review MINOR-B).
--
-- Retention: three deferred classes (commerce-provider-event-fact, commerce-provider-event-fact-amount,
-- commerce-reconciliation-item-operation),
-- blocked by OD-W6-14 like every commerce record; the schema refuses UPDATE, DELETE and TRUNCATE.

CREATE TABLE commerce.provider_event_facts (
  -- the recorded provider event (same schema)
  provider_event_id uuid PRIMARY KEY REFERENCES commerce.provider_events (id),
  subject text NOT NULL CONSTRAINT provider_event_facts_subject_check
    CHECK (subject IN ('AUTHORIZATION', 'AUTHORIZATION_ADJUSTMENT', 'CAPTURE', 'REFUND',
      'DISPUTE', 'PAYOUT_RELEASE', 'PAYOUT_PAID')),
  outcome text NOT NULL CONSTRAINT provider_event_facts_outcome_check
    CHECK (outcome IN ('CONFIRMED', 'DECLINED', 'UNKNOWN')),
  -- the Fixora operation id the provider echoed, when it did (a held capture re-joins by it only)
  echoed_operation_id uuid,
  -- what the fact was joined to: RECORDED (Fixora's call), HELD (not yet), NONE (a dispute)
  ask_kind text NOT NULL CONSTRAINT provider_event_facts_ask_kind_check
    CHECK (ask_kind IN ('RECORDED', 'HELD', 'NONE')),
  ask_operation_id uuid,
  -- ADR-0019 PC-5a option B: the fact settles a call whose answer was lost
  needs_confirmation boolean NOT NULL,
  -- what the recorder did (plan P2-D4)
  disposition text NOT NULL CONSTRAINT provider_event_facts_disposition_check
    CHECK (disposition IN ('APPLIED', 'ALREADY_APPLIED', 'RECONCILIATION', 'HELD', 'KEPT')),
  -- the item the recorder opened or the intent's item it joined (same schema)
  reconciliation_item_id uuid REFERENCES commerce.reconciliation_items (id),
  recorded_at timestamptz NOT NULL CONSTRAINT provider_event_facts_recorded_at_check
    CHECK (isfinite(recorded_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provider_event_facts_ask_shape_check
    CHECK ((ask_kind = 'RECORDED') = (ask_operation_id IS NOT NULL)),
  -- a dispute has no ask; every other subject is joined or held
  CONSTRAINT provider_event_facts_dispute_ask_check
    CHECK ((subject = 'DISPUTE') = (ask_kind = 'NONE')),
  -- an echoed id is kept for a held fact only (a joined one names its call in the ask)
  CONSTRAINT provider_event_facts_echoed_check
    CHECK (echoed_operation_id IS NULL OR ask_kind = 'HELD'),
  CONSTRAINT provider_event_facts_held_check
    CHECK ((disposition = 'HELD') = (ask_kind = 'HELD')),
  CONSTRAINT provider_event_facts_item_check
    CHECK (disposition <> 'RECONCILIATION' OR reconciliation_item_id IS NOT NULL)
);

-- the sweep's list of facts still to re-join or surface (Part 3)
CREATE INDEX provider_event_facts_open_idx ON commerce.provider_event_facts (recorded_at)
  WHERE disposition IN ('HELD', 'KEPT');
CREATE INDEX provider_event_facts_ask_idx ON commerce.provider_event_facts (ask_operation_id)
  WHERE ask_operation_id IS NOT NULL;

CREATE TRIGGER provider_event_facts_append_only
  BEFORE UPDATE OR DELETE ON commerce.provider_event_facts
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER provider_event_facts_no_truncate
  BEFORE TRUNCATE ON commerce.provider_event_facts
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.provider_event_facts IS 'CONFIDENTIAL: the provider fact a verified payment webhook carried, kept with its provider event (ADR-0019 PC-7): subject, outcome, the echoed operation id, the ask it joined and what the recorder did; append only.';

CREATE TABLE commerce.provider_event_fact_amounts (
  provider_event_id uuid PRIMARY KEY REFERENCES commerce.provider_event_facts (provider_event_id),
  currency text NOT NULL CONSTRAINT provider_event_fact_amounts_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT provider_event_fact_amounts_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provider_event_fact_amounts_currency_supported CHECK (currency IN ('USD'))
);

CREATE TRIGGER provider_event_fact_amounts_append_only
  BEFORE UPDATE OR DELETE ON commerce.provider_event_fact_amounts
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER provider_event_fact_amounts_no_truncate
  BEFORE TRUNCATE ON commerce.provider_event_fact_amounts
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.provider_event_fact_amounts IS 'CONFIDENTIAL: the amount the provider reported in a verified payment webhook fact (ADR-0018 columns; append only).';

CREATE TABLE commerce.reconciliation_item_operations (
  reconciliation_item_id uuid PRIMARY KEY REFERENCES commerce.reconciliation_items (id),
  -- the provider-call intent's operation id (same schema, by reference: the intent is the owner)
  operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX reconciliation_item_operations_operation_idx
  ON commerce.reconciliation_item_operations (operation_id);

CREATE TRIGGER reconciliation_item_operations_append_only
  BEFORE UPDATE OR DELETE ON commerce.reconciliation_item_operations
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER reconciliation_item_operations_no_truncate
  BEFORE TRUNCATE ON commerce.reconciliation_item_operations
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.reconciliation_item_operations IS 'INTERNAL: the provider-call operation an item opened for an already resolved intent is about (ids only; append only).';
