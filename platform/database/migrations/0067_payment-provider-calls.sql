-- 0067_payment-provider-calls.sql (FIX-COM-006)
-- owner: platform
--
-- The provider-call record of ADR-0019 (Accepted 2026-11-25; OD-W6-24), PC-2 to PC-6 and PC-8, written only by
-- @fixora/platform-payments in transactions of its own (FIX-COM-006 plan D-5). One row per Fixora
-- operation id: a call to the payment provider is claimed here, in a transaction that commits before
-- the call, completed from the provider's answer afterwards by compare-and-set on its state and
-- attempt, and an unknown outcome is resolved only from a provider status read, never by a retry.
-- Since the review (A1, A5) a webhook or status read about an object Fixora asked for is joined to
-- its row by the provider reference the row holds (or the operation id), and the row commits in a
-- transaction of the payments package's own, never in a domain's (ADR-0011 T1 unchanged).
-- The child table keeps the amount Fixora asked for and the amount the provider answered (ADR-0018
-- M-4 and M-5), so a confirmation is checked against the recorded ask (FIX-COM-003 D-23 hand-off).
-- provider_occurred_at is the provider's own time of its answer, kept apart from Fixora's
-- answered_at; the two clocks are never compared (FIX-COM-003 D-26). No payload, card or bank data,
-- tax identifier, secret, address or token is stored. Expand only: two new tables, nothing else
-- touched, no row deleted. Retention is deferred to OD-W6-14 (ADR-0019 PC-10). Only SQL valid on
-- PostgreSQL 16 and 18.

CREATE TABLE platform.payment_provider_calls (
  operation_id uuid PRIMARY KEY,
  operation text NOT NULL CONSTRAINT payment_provider_calls_operation_check
    CHECK (operation IN ('createCustomerReference', 'createPaymentEntry', 'authorize', 'adjustAuthorization', 'capture', 'refund', 'onboardPayee', 'createPayout')),
  provider text NOT NULL CONSTRAINT payment_provider_calls_provider_check
    CHECK (provider ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  request_fingerprint text NOT NULL CONSTRAINT payment_provider_calls_request_fingerprint_check
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CONSTRAINT payment_provider_calls_state_check
    CHECK (state IN ('IN_FLIGHT', 'SUCCEEDED', 'DECLINED', 'PENDING', 'NOT_APPLIED', 'UNKNOWN')),
  attempt integer NOT NULL CONSTRAINT payment_provider_calls_attempt_check CHECK (attempt >= 1),
  lease_expires_at timestamptz NOT NULL CONSTRAINT payment_provider_calls_lease_expires_at_check
    CHECK (isfinite(lease_expires_at)),
  failure_code text CONSTRAINT payment_provider_calls_failure_code_check
    CHECK (failure_code IN ('PROVIDER_UNAVAILABLE', 'PROVIDER_REJECTED', 'PROVIDER_OUTCOME_UNKNOWN', 'PROVIDER_INVALID_RESPONSE')),
  provider_reference text CONSTRAINT payment_provider_calls_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  provider_occurred_at timestamptz CONSTRAINT payment_provider_calls_provider_occurred_at_check
    CHECK (isfinite(provider_occurred_at)),
  answered_at timestamptz CONSTRAINT payment_provider_calls_answered_at_check
    CHECK (isfinite(answered_at)),
  -- how a settled row was settled: the answer to the call, a later provider status read bound to
  -- this operation (PC-5), a verified webhook joined to it after its answer was lost (EVENT, PC-5a),
  -- or a verified webhook naming its operation id that arrived before its own answer (EARLY_EVENT,
  -- the ordinary flow)
  settled_by text CONSTRAINT payment_provider_calls_settled_by_check
    CHECK (settled_by IN ('ANSWER', 'READ', 'EVENT', 'EARLY_EVENT')),
  -- the receipt source and the provider's event id of the webhook that settled the row
  settled_event_source text CONSTRAINT payment_provider_calls_settled_event_source_check
    CHECK (settled_event_source ~ '^payments\.[a-z0-9][a-z0-9-]{0,63}$'),
  settled_event_id text CONSTRAINT payment_provider_calls_settled_event_id_check
    CHECK (settled_event_id ~ '^[\x21-\x7e]{1,255}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- a failure code exactly on a row the provider did not settle (NOT_APPLIED, or UNKNOWN from a call)
  CONSTRAINT payment_provider_calls_failure_state_check
    CHECK (failure_code IS NULL OR state IN ('NOT_APPLIED', 'UNKNOWN')),
  -- a settled success or a pending answer names the provider's object (review minor)
  CONSTRAINT payment_provider_calls_reference_check
    CHECK (state NOT IN ('SUCCEEDED', 'PENDING') OR provider_reference IS NOT NULL),
  CONSTRAINT payment_provider_calls_settled_event_check
    CHECK (COALESCE(settled_by IN ('EVENT', 'EARLY_EVENT'), false) = (settled_event_source IS NOT NULL)
      AND (settled_event_source IS NULL) = (settled_event_id IS NULL)),
  CONSTRAINT payment_provider_calls_not_applied_code_check
    CHECK (state <> 'NOT_APPLIED' OR failure_code IN ('PROVIDER_UNAVAILABLE', 'PROVIDER_REJECTED')),
  -- a settled row says how it was settled and when Fixora recorded it; every settled answer except a
  -- payment entry's (which states only an expiry) names the provider's own time; a row in flight has
  -- no answer yet
  CONSTRAINT payment_provider_calls_answer_check
    CHECK (
      (state IN ('SUCCEEDED', 'DECLINED', 'PENDING') AND settled_by IS NOT NULL AND answered_at IS NOT NULL
        AND (provider_occurred_at IS NOT NULL OR operation = 'createPaymentEntry'))
      OR (state = 'IN_FLIGHT' AND provider_occurred_at IS NULL AND settled_by IS NULL)
      OR (state IN ('NOT_APPLIED', 'UNKNOWN') AND settled_by IS NULL)
    )
);

-- the join of a webhook or a read to the call that created the object (ADR-0019 PC-7, review A1)
CREATE INDEX payment_provider_calls_reference_idx ON platform.payment_provider_calls (provider, provider_reference)
  WHERE provider_reference IS NOT NULL;

CREATE INDEX payment_provider_calls_open_idx ON platform.payment_provider_calls (lease_expires_at)
  WHERE state IN ('IN_FLIGHT', 'UNKNOWN');

COMMENT ON TABLE platform.payment_provider_calls IS 'CONFIDENTIAL: the provider-call record of ADR-0019 (FIX-COM-006): one row per Fixora operation id sent to the payment provider, with its state, attempt, lease, failure code, the provider reference and the provider''s own time of its answer. No payload or credential. Written only by @fixora/platform-payments.';
COMMENT ON COLUMN platform.payment_provider_calls.provider_reference IS 'CONFIDENTIAL: the provider''s opaque identifier of the object the call created or acted on; never logged.';
COMMENT ON COLUMN platform.payment_provider_calls.provider_occurred_at IS 'INTERNAL: the provider''s own time of its answer (FIX-COM-003 D-26); never compared with a Fixora time.';
COMMENT ON COLUMN platform.payment_provider_calls.answered_at IS 'INTERNAL: Fixora''s time the answer was recorded (database clock).';

CREATE TABLE platform.payment_provider_call_amounts (
  operation_id uuid NOT NULL REFERENCES platform.payment_provider_calls (operation_id),
  role text NOT NULL CONSTRAINT payment_provider_call_amounts_role_check
    CHECK (role IN ('ASKED', 'ANSWERED')),
  currency text NOT NULL CONSTRAINT payment_provider_call_amounts_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- a magnitude (ADR-0018 M-6): an ask is positive, the provider's answer may report zero
  amount_minor bigint NOT NULL CONSTRAINT payment_provider_call_amounts_amount_minor_check
    CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_provider_call_amounts_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT payment_provider_call_amounts_asked_positive_check
    CHECK (role <> 'ASKED' OR amount_minor >= 1),
  -- that every money call has its ASKED row spans two tables, which no CHECK can hold: the claim
  -- writes both in one transaction and the integration suite asserts it
  PRIMARY KEY (operation_id, role)
);

COMMENT ON TABLE platform.payment_provider_call_amounts IS 'CONFIDENTIAL: the amount asked of and answered by the payment provider for one provider call (ADR-0019 PC-2; ADR-0018 M-4): ASKED written at the claim, ANSWERED at the completion or resolution. Written only by @fixora/platform-payments.';
