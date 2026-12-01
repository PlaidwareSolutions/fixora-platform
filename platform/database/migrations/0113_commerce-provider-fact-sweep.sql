-- 0113_commerce-provider-fact-sweep.sql (FIX-COM-004 Part 3; renumbered at merge from the provisional 0111, taken on main by 0111_platform-feature-flags.sql)
-- owner: commerce
--
-- Part 3 of the Commerce events and consumers: the provider-calling half of ReconcilePayments
-- (FIX-COM-004 plan P3-D3, P3-D4, P3-D6, P3-D8; ADR-0019 PC-5, PC-7 as amended 2026-12-01). Expand
-- only: one nullable column on an existing table and two new tables; no row is changed or deleted.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- commerce.provider_event_facts.ask_operation_echoed: whether the provider echoed Fixora's operation
-- id in a webhook whose fact was joined to Fixora's call at receipt (plan P3-D3). The restore of the
-- fact (restoreRecordedWebhookFact of @fixora/platform-payments) runs the match again and needs what
-- the webhook carried: a capture or a raise joins by an echoed id only, and so does a call whose
-- answer was lost before the provider named a reference. Set only on a RECORDED fact; NULL on every
-- other one. A row written before this column (none in any environment: no deployable composes the
-- recorder) stays NULL and is read conservatively by the sweep. Adding a nullable column rewrites no
-- row and fires no row trigger; the table stays append only.
--
-- commerce.provider_event_fact_sweeps: what the provider sweep (ReconcileProviderFacts) concluded
-- about one kept fact, written once (plan P3-D4, P3-D5, P3-D8): the ask the restored fact joined now,
-- whether it needs a person now (recomputed, never copied), the settlement the sweep ran again, the
-- outcome, the reason a fact with no payment awaits a person, and the reconciliation item it opened
-- or joined. The kept fact itself never changes (P2-D2). Ids, codes and instants only.
--
-- commerce.provider_call_read_attempts: each examination of an unknown call by the provider sweep
-- (plan P3-D6; review M-1): a STARTED row claims the attempt under the intent's lock and commits
-- BEFORE the provider is read, so the attempt limit and the spacing hold across concurrent runs and
-- a crash after the read still counts the read; a FINISHED row then records what it found (an
-- append-only follow-up of the same attempt). Ids, codes and instants only.
--
-- Retention: two deferred classes (commerce-provider-event-fact-sweep,
-- commerce-provider-call-read-attempt), blocked by OD-W6-14 like every commerce record; the schema
-- refuses UPDATE, DELETE and TRUNCATE on both new tables.

ALTER TABLE commerce.provider_event_facts ADD COLUMN ask_operation_echoed boolean;

ALTER TABLE commerce.provider_event_facts
  ADD CONSTRAINT provider_event_facts_ask_operation_echoed_check
  CHECK (ask_operation_echoed IS NULL OR ask_kind = 'RECORDED');

CREATE TABLE commerce.provider_event_fact_sweeps (
  -- the kept fact (same schema), one sweep record each
  provider_event_id uuid PRIMARY KEY REFERENCES commerce.provider_event_facts (provider_event_id),
  -- the ask the restored fact joins now; NULL when nothing was restored (no receipt)
  restored_ask_kind text CONSTRAINT provider_event_fact_sweeps_restored_ask_kind_check
    CHECK (restored_ask_kind IN ('RECORDED', 'HELD', 'NONE')),
  restored_operation_id uuid,
  -- ADR-0019 PC-5a option B, recomputed by the restore; NULL when nothing was restored
  needs_confirmation boolean,
  -- the settlement the sweep ran again (settleFromRecordedEvent); NULL when none applied
  settlement text CONSTRAINT provider_event_fact_sweeps_settlement_check
    CHECK (settlement IN ('SETTLED', 'NOT_OPEN', 'NONE')),
  outcome text NOT NULL CONSTRAINT provider_event_fact_sweeps_outcome_check
    CHECK (outcome IN ('APPLIED', 'ALREADY_APPLIED', 'RECONCILIATION', 'KEPT_WITH_ITEM',
      'AWAITING_PERSON', 'SETTLEMENT_CHECKED')),
  -- why a fact with no payment awaits a person (plan P3-D5)
  awaiting_code text CONSTRAINT provider_event_fact_sweeps_awaiting_code_check
    CHECK (awaiting_code IN ('STILL_HELD', 'DISPUTE', 'NO_INTENT', 'NO_RECEIPT', 'SWEEP_FAILED')),
  reconciliation_item_id uuid REFERENCES commerce.reconciliation_items (id),
  swept_at timestamptz NOT NULL CONSTRAINT provider_event_fact_sweeps_swept_at_check
    CHECK (isfinite(swept_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provider_event_fact_sweeps_restored_shape_check
    CHECK ((restored_ask_kind = 'RECORDED') = (restored_operation_id IS NOT NULL)
      AND (restored_ask_kind IS NULL) = (needs_confirmation IS NULL)),
  CONSTRAINT provider_event_fact_sweeps_awaiting_shape_check
    CHECK ((outcome = 'AWAITING_PERSON') = (awaiting_code IS NOT NULL)),
  CONSTRAINT provider_event_fact_sweeps_item_check
    CHECK (outcome NOT IN ('RECONCILIATION', 'KEPT_WITH_ITEM') OR reconciliation_item_id IS NOT NULL),
  -- a settlement is run only for a fact joined to Fixora's call
  CONSTRAINT provider_event_fact_sweeps_settlement_shape_check
    CHECK (settlement IS NULL OR restored_ask_kind = 'RECORDED')
);

-- the read of the facts that await a person (listFactsAwaitingPerson)
CREATE INDEX provider_event_fact_sweeps_awaiting_idx
  ON commerce.provider_event_fact_sweeps (swept_at)
  WHERE outcome = 'AWAITING_PERSON';

CREATE TRIGGER provider_event_fact_sweeps_append_only
  BEFORE UPDATE OR DELETE ON commerce.provider_event_fact_sweeps
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER provider_event_fact_sweeps_no_truncate
  BEFORE TRUNCATE ON commerce.provider_event_fact_sweeps
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.provider_event_fact_sweeps IS 'INTERNAL: what the provider sweep (ReconcileProviderFacts) concluded about one kept provider fact, written once: the restored ask, the recomputed person flag, the settlement, the outcome and its item or reason (ids, codes and instants; append only).';

CREATE TABLE commerce.provider_call_read_attempts (
  -- the provider-call intent's operation id (same schema; the intent is the owner)
  operation_id uuid NOT NULL REFERENCES commerce.provider_call_intents (operation_id),
  attempt integer NOT NULL CONSTRAINT provider_call_read_attempts_attempt_check
    CHECK (attempt >= 1),
  -- STARTED claims the attempt before the read; FINISHED records its outcome afterwards
  phase text NOT NULL CONSTRAINT provider_call_read_attempts_phase_check
    CHECK (phase IN ('STARTED', 'FINISHED')),
  outcome text CONSTRAINT provider_call_read_attempts_outcome_check
    CHECK (outcome IN ('RESOLVED', 'UNRESOLVED', 'READ_FAILED', 'NOT_OPEN', 'NOT_RECORDED',
      'NOT_RESOLVABLE')),
  attempted_at timestamptz NOT NULL CONSTRAINT provider_call_read_attempts_attempted_at_check
    CHECK (isfinite(attempted_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (operation_id, attempt, phase),
  CONSTRAINT provider_call_read_attempts_outcome_shape_check
    CHECK ((phase = 'STARTED') = (outcome IS NULL))
);

CREATE TRIGGER provider_call_read_attempts_append_only
  BEFORE UPDATE OR DELETE ON commerce.provider_call_read_attempts
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER provider_call_read_attempts_no_truncate
  BEFORE TRUNCATE ON commerce.provider_call_read_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.provider_call_read_attempts IS 'INTERNAL: each examination of an unknown provider call by the provider sweep, and what it found (ids, codes and instants; append only).';
