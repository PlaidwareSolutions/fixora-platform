-- 0105_risk-fraud-signals.sql (FIX-RISK-011)
-- owner: trust-risk
--
-- The FraudSignal record of the risk schema and the Commerce payment facts it is derived from (Trust
-- & Risk Domain Specification sections 3, 6 invariant 6, 10, 16 and 18; FIX-RISK-011 decisions D-1
-- to D-6; OD-W6-22 option A: record only, no consequence). The file number is provisional: the lead
-- renumbers it at merge (a file rename and this header line only; no other statement names the
-- number).
--
-- 1. risk.payment_facts: one row per consumed Commerce event (PAYMENT_AUTHORIZATION_FAILED,
--    PAYMENT_CAPTURE_FAILED, PAYMENT_CAPTURED, version 1): a closed fact kind, the work order and the
--    payment as plain references to Commerce and Service Execution records (no cross-schema foreign
--    key), the source event id (unique: a redelivery under the same event id records nothing) and its
--    type, the instant the fact occurred and the recording system actor. No amount, currency,
--    provider reference, reconciliation item or payer.
-- 2. risk.fraud_signals: one row per signal derived from recorded facts by RiskSignalEvaluation: a
--    closed signal kind (AUTHORIZATION_FAILED, CAPTURE_DECLINED, CAPTURED_AFTER_AUTHORIZATION_FAILURE),
--    the work order and payment, the source event of the fact it is derived from, the detection
--    instant and the recording system actor. A same-schema composite foreign key ties every signal to
--    the recorded fact of the matching kind with the same work order and payment, so a signal can
--    only be derived from a recorded fact. Unique by kind and source event: each signal kind is
--    recorded once per source event.
--
-- Both tables hold identifiers, closed codes and instants only: no number, no threshold, no count,
-- no free text, no card data. Nothing follows a signal (invariant 6): no column holds a consequence,
-- a status or a reviewer. Both are append-only: every UPDATE is refused (reject_append_only_change),
-- no row is ever deleted or truncated (reject_delete), as on the other append-only risk records; no
-- new function is created. Every CHECK, unique and foreign key constraint is named. Only SQL valid on
-- PostgreSQL 16 and 18.

CREATE TABLE risk.payment_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CONSTRAINT payment_facts_kind_check
    CHECK (kind IN ('AUTHORIZATION_FAILED', 'CAPTURE_DECLINED', 'CAPTURED')),
  work_order_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  source_event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_by_actor_type text NOT NULL CONSTRAINT payment_facts_recorded_by_actor_type_check
    CHECK (recorded_by_actor_type IN ('system')),
  recorded_by_actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  -- each fact kind comes from exactly one Commerce event type
  CONSTRAINT payment_facts_source_event_type_check CHECK (
    (kind, source_event_type) IN (
      ('AUTHORIZATION_FAILED', 'fixora.commerce.payment_authorization_failed'),
      ('CAPTURE_DECLINED', 'fixora.commerce.payment_capture_failed'),
      ('CAPTURED', 'fixora.commerce.payment_captured')
    )
  ),
  CONSTRAINT payment_facts_source_event_id_key UNIQUE (source_event_id),
  -- the referenced side of the signal's composite foreign key
  CONSTRAINT payment_facts_signal_source_key UNIQUE (source_event_id, kind, work_order_id, payment_id)
);

-- RiskSignalEvaluation: the facts of one work order by kind.
CREATE INDEX payment_facts_work_order_idx
  ON risk.payment_facts (work_order_id, kind);

CREATE TABLE risk.fraud_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CONSTRAINT fraud_signals_kind_check
    CHECK (kind IN ('AUTHORIZATION_FAILED', 'CAPTURE_DECLINED', 'CAPTURED_AFTER_AUTHORIZATION_FAILURE')),
  work_order_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  source_fact_kind text NOT NULL,
  detected_at timestamptz NOT NULL,
  created_by_actor_type text NOT NULL CONSTRAINT fraud_signals_created_by_actor_type_check
    CHECK (created_by_actor_type IN ('system')),
  created_by_actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  -- each signal kind is derived from exactly one fact kind
  CONSTRAINT fraud_signals_source_fact_kind_check CHECK (
    (kind, source_fact_kind) IN (
      ('AUTHORIZATION_FAILED', 'AUTHORIZATION_FAILED'),
      ('CAPTURE_DECLINED', 'CAPTURE_DECLINED'),
      ('CAPTURED_AFTER_AUTHORIZATION_FAILURE', 'CAPTURED')
    )
  ),
  -- derived from recorded facts only: the fact of that kind, work order and payment exists
  CONSTRAINT fraud_signals_source_fact_fkey
    FOREIGN KEY (source_event_id, source_fact_kind, work_order_id, payment_id)
    REFERENCES risk.payment_facts (source_event_id, kind, work_order_id, payment_id),
  -- each signal kind is recorded once per source event
  CONSTRAINT fraud_signals_kind_source_event_key UNIQUE (kind, source_event_id)
);

-- The staff read: the signals of one work order, newest first.
CREATE INDEX fraud_signals_work_order_idx
  ON risk.fraud_signals (work_order_id, detected_at DESC, id);

-- The foreign key's referencing side.
CREATE INDEX fraud_signals_source_fact_idx
  ON risk.fraud_signals (source_event_id, source_fact_kind, work_order_id, payment_id);

-- Guards -------------------------------------------------------------------------------------------

CREATE TRIGGER payment_facts_reject_update
  BEFORE UPDATE ON risk.payment_facts
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER payment_facts_reject_delete
  BEFORE DELETE ON risk.payment_facts
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER payment_facts_reject_truncate
  BEFORE TRUNCATE ON risk.payment_facts
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER fraud_signals_reject_update
  BEFORE UPDATE ON risk.fraud_signals
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER fraud_signals_reject_delete
  BEFORE DELETE ON risk.fraud_signals
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER fraud_signals_reject_truncate
  BEFORE TRUNCATE ON risk.fraud_signals
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.payment_facts IS 'CONFIDENTIAL. The Commerce payment facts Trust & Risk consumed (FIX-RISK-011): a closed fact kind (AUTHORIZATION_FAILED, CAPTURE_DECLINED, CAPTURED), work order and payment references, the source event id and type, the instant and the recording system actor; no amount, provider reference or payer. Rows never change and are never deleted; retention class risk-payment-fact is deferred (OD-W6-14).';
COMMENT ON TABLE risk.fraud_signals IS 'RESTRICTED. Fraud signals (Trust & Risk specification section 3; FIX-RISK-011; OD-W6-22 option A): a closed signal kind, work order and payment references, the source event of the recorded fact it is derived from, the detection instant and the recording system actor; no number, threshold, free text or card data. Nothing follows a signal (invariant 6). Rows never change and are never deleted; retention class risk-fraud-signal is deferred (OD-W6-14).';
