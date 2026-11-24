-- 0055_commerce-foundation.sql (FIX-COM-001)
-- owner: commerce
--
-- Twelve entities of Commerce, and the processing-fee record of decision D-29, in the commerce
-- schema (Commerce Domain Specification sections 3 to 6, 12, 13, 17 and 18; Day-4 section 24;
-- Architecture Constitution sections 14 and 15; Data Architecture sections 5 to 10 and 25; ADR-0018
-- M-4 to M-6 and M-12; FIX-COM-001 decisions D-1 to D-29). Written only by the domain's
-- repositories through the caller's Transaction. The aggregates are: the payment with its
-- authorizations, captures, platform fees, payee amounts, processing fees, refunds and disputes; the
-- payout with its adjustments; and the reconciliation item. Provider events and
-- customer payment profile references are standalone append-only records. Subscription, Membership
-- and Entitlement are not created (W6-C7). The payment and payout states are constrained text with
-- the values of specification section 5; the legal moves between them are FIX-COM-003's: no
-- state-machine trigger exists here.
--
-- Money (ADR-0018). Every amount is bigint NOT NULL named <meaning>_minor, bounded by a named CHECK
-- to the JavaScript safe range (M-6), non-negative except where the ADR allows a sign (a payout
-- adjustment and a reconciliation difference, each column comment stating the meaning of positive).
-- Every row holding amounts carries one currency column with the format CHECK and the separately
-- named <table>_currency_supported CHECK (M-5); every child of a payment references (payment_id,
-- currency) and every adjustment (payout_id, currency), so the database refuses a mixed-currency
-- pair. The platform fee is the approved price of a named Service Execution scope version (the
-- amount the homeowner approved, held by its authorization) times the recorded rate, rounded down,
-- and the payee amount is exactly the rest, both held by CHECKs and composite keys (M-12). Until
-- partial capture is decided (OD-COM-001-01) a capture with a fee equals that approved price. The
-- card processing fee the contractor absorbs (founder round 18, OD-W6-05) is its own recorded amount
-- per capture, and a payout is exactly the payee share less it (FIX-COM-001 decision D-29). No column holds
-- a fee rate default, a minimum, a cap, a tax line, a window or a schedule (OD-W6-05, 07, 10, FD-10,
-- FD-12): those are versioned policy (ADR-0010) or later decisions, never columns or defaults.
--
-- Fail-closed shape. The payee is the contractor company (FD-11, round 18): the entity the
-- specification calls TechnicianAmount is payee_amounts, by dated amendment. No column holds a card
-- number, security code, bank account or tax identifier (specification section 18, OD-W6-11); a
-- payment method is the provider's (OD-W6-18 option A: no method kept for reuse). Provider
-- identifiers are opaque integration metadata, never a primary key (Constitution section 14 rule
-- 3); provider events keep normalised fields only, never a payload. Authorizations, captures, fees,
-- payee amounts, processing fees, adjustments, provider events and profile references are append
-- only; refunds and disputes move once, forward, with every financial fact fixed. No row of the
-- thirteen record tables is ever deleted (OD-W6-14: records are kept under deferred retention classes until counsel and a
-- CPA name periods); only commerce.aggregate_operations, the idempotency keys, has no delete guard,
-- because its expiry operation will remove keys 30 days old (FD-14 statement 8). Work order, scope
-- version, user and organization ids are bare identifiers of other domains with no foreign key and
-- no cross-schema name (Data Architecture section 10). Classification (Data Architecture section 9)
-- is in the table and column comments. Every CHECK and unique constraint is named so a test can tell
-- which one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION commerce.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on the roots and the forward-only children: financial records are
-- kept (OD-W6-14). The test harness drops the schema; it never deletes rows.
CREATE FUNCTION commerce.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Payment (specification sections 3 and 5; decisions D-1, D-4, D-5) ------------------------------

CREATE TABLE commerce.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Service Execution work order, Customer & Identity payer and payee organization: by reference
  work_order_id uuid NOT NULL,
  payer_user_id uuid NOT NULL,
  payee_organization_id uuid NOT NULL,
  -- the provider port's opaque key (OD-W6-17: no provider is chosen; no vendor name here)
  provider text NOT NULL CONSTRAINT payments_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  provider_payment_reference text CONSTRAINT payments_provider_payment_reference_check
    CHECK (provider_payment_reference ~ '^[\x21-\x7e]{1,255}$'),
  -- the one currency of every amount of this payment (ADR-0018 M-5)
  currency text NOT NULL CONSTRAINT payments_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  state text NOT NULL DEFAULT 'CREATED' CONSTRAINT payments_state_check
    CHECK (state IN (
      'CREATED', 'AUTHORIZATION_PENDING', 'AUTHORIZED', 'CAPTURE_PENDING', 'CAPTURED',
      'AUTH_FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT payments_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_currency_supported CHECK (currency IN ('USD')),
  -- the targets of the composite keys that hold every child to this payment's currency and payee
  CONSTRAINT payments_id_currency_key UNIQUE (id, currency),
  CONSTRAINT payments_id_currency_payee_key UNIQUE (id, currency, payee_organization_id),
  CONSTRAINT payments_provider_reference_key UNIQUE (provider, provider_payment_reference),
  -- the target that holds a dispute's provider to its payment's (review m5)
  CONSTRAINT payments_id_provider_key UNIQUE (id, provider)
);

CREATE INDEX payments_work_order_idx ON commerce.payments (work_order_id);
CREATE INDEX payments_payer_idx ON commerce.payments (payer_user_id);
CREATE INDEX payments_payee_state_idx ON commerce.payments (payee_organization_id, state);
CREATE INDEX payments_state_changed_idx ON commerce.payments (state, state_changed_at);

-- Who pays whom for which job, through which provider and in which currency is fixed once the
-- payment exists, and the provider's reference is written once. Only the state, its time, the
-- version and updated_at move.
CREATE FUNCTION commerce.payments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.work_order_id IS DISTINCT FROM OLD.work_order_id
    OR NEW.payer_user_id IS DISTINCT FROM OLD.payer_user_id
    OR NEW.payee_organization_id IS DISTINCT FROM OLD.payee_organization_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payments identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_identity_fixed';
  END IF;
  IF OLD.provider_payment_reference IS NOT NULL
    AND NEW.provider_payment_reference IS DISTINCT FROM OLD.provider_payment_reference THEN
    RAISE EXCEPTION 'commerce.payments the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_guard_update
  BEFORE UPDATE ON commerce.payments
  FOR EACH ROW EXECUTE FUNCTION commerce.payments_guard();

CREATE TRIGGER payments_no_delete
  BEFORE DELETE ON commerce.payments
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER payments_no_truncate
  BEFORE TRUNCATE ON commerce.payments
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.payments IS 'CONFIDENTIAL: one customer payment for a job (references, provider reference and state; the amounts are its children''s facts).';
COMMENT ON COLUMN commerce.payments.payer_user_id IS 'CONFIDENTIAL: the Customer & Identity user who pays; never logged.';
COMMENT ON COLUMN commerce.payments.provider_payment_reference IS 'CONFIDENTIAL: the provider''s opaque payment identifier (integration metadata); never logged.';

-- Payment authorization (Day-4 section 24.1; OD-W6-03; decision D-7) ----------------------------

CREATE TABLE commerce.payment_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT payment_authorizations_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- 1 for the first hold, then one per adjustment (the hold rises by a new row, never an edit)
  sequence_number integer NOT NULL CONSTRAINT payment_authorizations_sequence_number_check
    CHECK (sequence_number >= 1),
  -- the approved Service Execution scope version whose price is held: by reference
  scope_version_id uuid NOT NULL,
  -- the approved price of that scope version: the exact amount the homeowner approved (OD-W6-04
  -- option A), held in full; a raised hold is a later row for a later scope version (OD-W6-03)
  amount_minor bigint NOT NULL CONSTRAINT payment_authorizations_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  provider_reference text CONSTRAINT payment_authorizations_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  authorized_at timestamptz NOT NULL CONSTRAINT payment_authorizations_authorized_at_check
    CHECK (isfinite(authorized_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_authorizations_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT payment_authorizations_sequence_key UNIQUE (payment_id, sequence_number),
  -- the target of the fee's price key: a fee basis is the approved price of a named scope version
  CONSTRAINT payment_authorizations_approved_price_key
    UNIQUE (id, payment_id, currency, scope_version_id, amount_minor),
  CONSTRAINT payment_authorizations_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency)
);

COMMENT ON TABLE commerce.payment_authorizations IS 'CONFIDENTIAL: a card hold the provider confirmed for the approved price of a scope version, numbered; an adjustment is a later row (append only).';
COMMENT ON COLUMN commerce.payment_authorizations.scope_version_id IS 'CONFIDENTIAL: the Service Execution scope version whose approved price is held (by reference, no foreign key); never logged.';
COMMENT ON COLUMN commerce.payment_authorizations.provider_reference IS 'CONFIDENTIAL: the provider''s opaque authorization identifier; never logged.';

-- Payment capture (Day-4 section 24.1; decision D-7) ---------------------------------------------

CREATE TABLE commerce.payment_captures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT payment_captures_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT payment_captures_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  provider_reference text CONSTRAINT payment_captures_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  captured_at timestamptz NOT NULL CONSTRAINT payment_captures_captured_at_check
    CHECK (isfinite(captured_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_captures_currency_supported CHECK (currency IN ('USD')),
  -- the target of the fee's basis key: a fee is computed on exactly this captured amount
  CONSTRAINT payment_captures_id_amount_key UNIQUE (id, payment_id, currency, amount_minor),
  CONSTRAINT payment_captures_id_payment_key UNIQUE (id, payment_id, currency),
  CONSTRAINT payment_captures_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency)
);

CREATE INDEX payment_captures_payment_idx ON commerce.payment_captures (payment_id, captured_at);

COMMENT ON TABLE commerce.payment_captures IS 'CONFIDENTIAL: money the provider captured for a payment (append only).';
COMMENT ON COLUMN commerce.payment_captures.provider_reference IS 'CONFIDENTIAL: the provider''s opaque capture identifier; never logged.';

-- Platform fee (ADR-0018 M-10, M-12; OD-W6-05; specification section 14; decision D-9) -----------

CREATE TABLE commerce.platform_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT platform_fees_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  payment_capture_id uuid NOT NULL,
  -- the authorization that holds the approved price, and the scope version it was approved for
  -- (Service Execution, by reference): M-12 computes from "an approved scope version"
  payment_authorization_id uuid NOT NULL,
  scope_version_id uuid NOT NULL,
  -- M-12's price: the exact amount the homeowner approved for that scope version (held equal to the
  -- authorization's amount by the price key below)
  basis_minor bigint NOT NULL CONSTRAINT platform_fees_basis_minor_check
    CHECK (basis_minor BETWEEN 1 AND 9007199254740991),
  -- the rate of the policy version applied, in basis points (M-10); a fact of the decision, never a
  -- default: no rate exists in this schema
  rate_bps integer NOT NULL CONSTRAINT platform_fees_rate_bps_check
    CHECK (rate_bps BETWEEN 0 AND 10000),
  amount_minor bigint NOT NULL CONSTRAINT platform_fees_amount_minor_check
    CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  -- the policy decision record of specification section 14: no fee without an active policy version
  policy_name text NOT NULL CONSTRAINT platform_fees_policy_name_check
    CHECK (length(policy_name) <= 128 AND policy_name ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$'),
  policy_version integer NOT NULL CONSTRAINT platform_fees_policy_version_check
    CHECK (policy_version >= 1),
  computed_at timestamptz NOT NULL CONSTRAINT platform_fees_computed_at_check
    CHECK (isfinite(computed_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_fees_currency_supported CHECK (currency IN ('USD')),
  -- M-12: the fee is the approved price times the rate, rounded down to the minor unit
  CONSTRAINT platform_fees_round_down_check
    CHECK (amount_minor = div(basis_minor::numeric * rate_bps, 10000)),
  -- one fee per capture, computed once and never recomputed
  CONSTRAINT platform_fees_capture_key UNIQUE (payment_capture_id),
  CONSTRAINT platform_fees_split_key
    UNIQUE (id, payment_id, currency, payment_capture_id, basis_minor, amount_minor),
  -- the basis is the approved price of the named scope version, as its authorization holds it
  CONSTRAINT platform_fees_approved_price_fkey
    FOREIGN KEY (payment_authorization_id, payment_id, currency, scope_version_id, basis_minor)
    REFERENCES commerce.payment_authorizations (id, payment_id, currency, scope_version_id,
      amount_minor),
  -- interim rule (OD-COM-001-01 placeholder): the capture a fee is taken on equals that price
  CONSTRAINT platform_fees_capture_fkey
    FOREIGN KEY (payment_capture_id, payment_id, currency, basis_minor)
    REFERENCES commerce.payment_captures (id, payment_id, currency, amount_minor),
  CONSTRAINT platform_fees_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency)
);

CREATE INDEX platform_fees_payment_idx ON commerce.platform_fees (payment_id);

COMMENT ON TABLE commerce.platform_fees IS 'CONFIDENTIAL: Fixora''s platform fee on one capture, computed from the approved price of a named scope version with the policy version and rate (append only).';
COMMENT ON COLUMN commerce.platform_fees.scope_version_id IS 'CONFIDENTIAL: the Service Execution scope version whose approved price is the fee basis (by reference, no foreign key); never logged.';

-- Payee amount: the contractor company's share (FD-11; ADR-0018 M-12; decisions D-6, D-9) -------

CREATE TABLE commerce.payee_amounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT payee_amounts_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  -- the contractor company (FD-11), held equal to the payment's payee
  payee_organization_id uuid NOT NULL,
  payment_capture_id uuid NOT NULL,
  platform_fee_id uuid NOT NULL,
  -- the captured amount and the fee of the split, held equal to the fee row by its key
  basis_minor bigint NOT NULL CONSTRAINT payee_amounts_basis_minor_check
    CHECK (basis_minor BETWEEN 1 AND 9007199254740991),
  platform_fee_minor bigint NOT NULL CONSTRAINT payee_amounts_platform_fee_minor_check
    CHECK (platform_fee_minor BETWEEN 0 AND 9007199254740991),
  amount_minor bigint NOT NULL CONSTRAINT payee_amounts_amount_minor_check
    CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payee_amounts_currency_supported CHECK (currency IN ('USD')),
  -- M-12: the payee receives exactly the rest, so fee and share sum to the captured amount
  CONSTRAINT payee_amounts_rest_check CHECK (amount_minor = basis_minor - platform_fee_minor),
  CONSTRAINT payee_amounts_fee_key UNIQUE (platform_fee_id),
  CONSTRAINT payee_amounts_payout_key
    UNIQUE (id, payment_id, currency, payment_capture_id, payee_organization_id, amount_minor),
  CONSTRAINT payee_amounts_fee_fkey
    FOREIGN KEY (platform_fee_id, payment_id, currency, payment_capture_id, basis_minor,
      platform_fee_minor)
    REFERENCES commerce.platform_fees (id, payment_id, currency, payment_capture_id, basis_minor,
      amount_minor),
  CONSTRAINT payee_amounts_payment_fkey FOREIGN KEY (payment_id, currency, payee_organization_id)
    REFERENCES commerce.payments (id, currency, payee_organization_id)
);

CREATE INDEX payee_amounts_payment_idx ON commerce.payee_amounts (payment_id);
CREATE INDEX payee_amounts_payee_idx ON commerce.payee_amounts (payee_organization_id, created_at);

COMMENT ON TABLE commerce.payee_amounts IS 'CONFIDENTIAL: the payee''s share of one capture, the approved price less the platform fee; the payee is the contractor company (FD-11; append only).';

-- Processing fee: the card processing fee the contractor absorbs (founder round 18, OD-W6-05;
-- ADR-0018 M-12: "its own amount with its own rule"; decision D-29) ----------------------------

CREATE TABLE commerce.processing_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT processing_fees_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  payment_capture_id uuid NOT NULL,
  -- the amount the provider reports for this capture (FIX-COM-006 learns it); never computed here
  amount_minor bigint NOT NULL CONSTRAINT processing_fees_amount_minor_check
    CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  provider_reference text CONSTRAINT processing_fees_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  recorded_at timestamptz NOT NULL CONSTRAINT processing_fees_recorded_at_check
    CHECK (isfinite(recorded_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT processing_fees_currency_supported CHECK (currency IN ('USD')),
  -- one processing fee per capture, recorded once
  CONSTRAINT processing_fees_capture_key UNIQUE (payment_capture_id),
  CONSTRAINT processing_fees_payout_key
    UNIQUE (id, payment_id, currency, payment_capture_id, amount_minor),
  CONSTRAINT processing_fees_capture_fkey FOREIGN KEY (payment_capture_id, payment_id, currency)
    REFERENCES commerce.payment_captures (id, payment_id, currency),
  CONSTRAINT processing_fees_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency)
);

CREATE INDEX processing_fees_payment_idx ON commerce.processing_fees (payment_id);

COMMENT ON TABLE commerce.processing_fees IS 'CONFIDENTIAL: the card processing fee the provider charged on one capture, absorbed from the contractor company''s share (founder round 18; append only).';
COMMENT ON COLUMN commerce.processing_fees.provider_reference IS 'CONFIDENTIAL: the provider''s opaque identifier of the fee record; never logged.';

-- Refund (decision D-10) -------------------------------------------------------------------------

CREATE TABLE commerce.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT refunds_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT refunds_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  -- the suffixes of the section 9 events REFUND_REQUESTED and REFUND_COMPLETED
  status text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT refunds_status_check
    CHECK (status IN ('REQUESTED', 'COMPLETED')),
  provider_reference text CONSTRAINT refunds_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  requested_at timestamptz NOT NULL CONSTRAINT refunds_requested_at_check
    CHECK (isfinite(requested_at)),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refunds_currency_supported CHECK (currency IN ('USD')),
  -- completed exactly when COMPLETED, finite and not before the request
  CONSTRAINT refunds_completion_check
    CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)
      AND (completed_at IS NULL OR (isfinite(completed_at) AND completed_at >= requested_at))),
  CONSTRAINT refunds_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency)
);

CREATE INDEX refunds_payment_status_idx ON commerce.refunds (payment_id, status);
CREATE INDEX refunds_status_requested_idx ON commerce.refunds (status, requested_at);

-- A refund's request is fixed once written; it completes once and does not go back; the provider's
-- reference is written once.
CREATE FUNCTION commerce.refunds_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.refunds the request is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_identity_fixed';
  END IF;
  IF OLD.status = 'COMPLETED' THEN
    RAISE EXCEPTION 'commerce.refunds a completed refund stays completed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_completed_fixed';
  END IF;
  IF OLD.provider_reference IS NOT NULL
    AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN
    RAISE EXCEPTION 'commerce.refunds the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refunds_guard_update
  BEFORE UPDATE ON commerce.refunds
  FOR EACH ROW EXECUTE FUNCTION commerce.refunds_guard();

CREATE TRIGGER refunds_no_delete
  BEFORE DELETE ON commerce.refunds
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER refunds_no_truncate
  BEFORE TRUNCATE ON commerce.refunds
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.refunds IS 'CONFIDENTIAL: a refund of a payment; the request is fixed and it completes once (no reason column: the reason is audited, OD-W6-08).';
COMMENT ON COLUMN commerce.refunds.provider_reference IS 'CONFIDENTIAL: the provider''s opaque refund identifier; never logged.';

-- Dispute (decision D-10; OD-W6-13) -------------------------------------------------------------

CREATE TABLE commerce.disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT disputes_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT disputes_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  -- the payment's provider key, held equal to it (key below)
  provider text NOT NULL CONSTRAINT disputes_provider_check CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- a dispute is provider-driven: it always carries the provider's reference
  provider_reference text NOT NULL CONSTRAINT disputes_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  -- the suffixes of the section 9 events DISPUTE_OPENED and DISPUTE_RESOLVED
  status text NOT NULL DEFAULT 'OPENED' CONSTRAINT disputes_status_check
    CHECK (status IN ('OPENED', 'RESOLVED')),
  opened_at timestamptz NOT NULL CONSTRAINT disputes_opened_at_check CHECK (isfinite(opened_at)),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT disputes_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT disputes_resolution_check
    CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL)
      AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= opened_at))),
  -- one record per provider dispute object (review m5): a dispute reported twice is one dispute
  CONSTRAINT disputes_provider_reference_key UNIQUE (provider, provider_reference),
  CONSTRAINT disputes_payment_provider_fkey FOREIGN KEY (payment_id, provider)
    REFERENCES commerce.payments (id, provider),
  CONSTRAINT disputes_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency)
);

CREATE INDEX disputes_status_opened_idx ON commerce.disputes (status, opened_at);

CREATE FUNCTION commerce.disputes_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.provider_reference IS DISTINCT FROM OLD.provider_reference
    OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.disputes identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'disputes_identity_fixed';
  END IF;
  IF OLD.status = 'RESOLVED' THEN
    RAISE EXCEPTION 'commerce.disputes a resolved dispute stays resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'disputes_resolved_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER disputes_guard_update
  BEFORE UPDATE ON commerce.disputes
  FOR EACH ROW EXECUTE FUNCTION commerce.disputes_guard();

CREATE TRIGGER disputes_no_delete
  BEFORE DELETE ON commerce.disputes
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER disputes_no_truncate
  BEFORE TRUNCATE ON commerce.disputes
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.disputes IS 'CONFIDENTIAL: a dispute the provider reported on a payment (no outcome or evidence column: OD-W6-13).';
COMMENT ON COLUMN commerce.disputes.provider_reference IS 'CONFIDENTIAL: the provider''s opaque dispute identifier; never logged.';

-- Payout (specification section 5; FD-11; OD-W6-07; decision D-11) -----------------------------

CREATE TABLE commerce.payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the one payee share this payout pays, of one capture, to the contractor company (FD-11), and
  -- the processing fee of the same capture that the contractor absorbs (D-29)
  payee_amount_id uuid NOT NULL,
  processing_fee_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  payment_capture_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT payouts_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  payee_organization_id uuid NOT NULL,
  -- held equal to the share and to the processing fee (keys below)
  payee_share_minor bigint NOT NULL CONSTRAINT payouts_payee_share_minor_check
    CHECK (payee_share_minor BETWEEN 0 AND 9007199254740991),
  processing_fee_minor bigint NOT NULL CONSTRAINT payouts_processing_fee_minor_check
    CHECK (processing_fee_minor BETWEEN 0 AND 9007199254740991),
  -- what is paid out: the share less the processing fee; never zero or negative (M-6)
  amount_minor bigint NOT NULL CONSTRAINT payouts_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  provider text NOT NULL CONSTRAINT payouts_provider_check CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  provider_payout_reference text CONSTRAINT payouts_provider_payout_reference_check
    CHECK (provider_payout_reference ~ '^[\x21-\x7e]{1,255}$'),
  state text NOT NULL DEFAULT 'NOT_ELIGIBLE' CONSTRAINT payouts_state_check
    CHECK (state IN (
      'NOT_ELIGIBLE', 'ELIGIBLE', 'HOLD', 'RELEASE_PENDING', 'RELEASED', 'PAID', 'FAILED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT payouts_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payouts_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT payouts_payee_amount_key UNIQUE (payee_amount_id),
  CONSTRAINT payouts_id_currency_key UNIQUE (id, currency),
  CONSTRAINT payouts_provider_reference_key UNIQUE (provider, provider_payout_reference),
  -- every payout reconciles to recorded rows: share less processing fee, exactly
  CONSTRAINT payouts_net_check CHECK (amount_minor = payee_share_minor - processing_fee_minor),
  CONSTRAINT payouts_payee_amount_fkey
    FOREIGN KEY (payee_amount_id, payment_id, currency, payment_capture_id, payee_organization_id,
      payee_share_minor)
    REFERENCES commerce.payee_amounts (id, payment_id, currency, payment_capture_id,
      payee_organization_id, amount_minor),
  CONSTRAINT payouts_processing_fee_fkey
    FOREIGN KEY (processing_fee_id, payment_id, currency, payment_capture_id, processing_fee_minor)
    REFERENCES commerce.processing_fees (id, payment_id, currency, payment_capture_id, amount_minor)
);

CREATE INDEX payouts_payee_state_idx ON commerce.payouts (payee_organization_id, state);
CREATE INDEX payouts_state_changed_idx ON commerce.payouts (state, state_changed_at);
CREATE INDEX payouts_payment_idx ON commerce.payouts (payment_id);

CREATE FUNCTION commerce.payouts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payee_amount_id IS DISTINCT FROM OLD.payee_amount_id
    OR NEW.processing_fee_id IS DISTINCT FROM OLD.processing_fee_id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.payment_capture_id IS DISTINCT FROM OLD.payment_capture_id
    OR NEW.payee_share_minor IS DISTINCT FROM OLD.payee_share_minor
    OR NEW.processing_fee_minor IS DISTINCT FROM OLD.processing_fee_minor
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.payee_organization_id IS DISTINCT FROM OLD.payee_organization_id
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payouts identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_identity_fixed';
  END IF;
  IF OLD.provider_payout_reference IS NOT NULL
    AND NEW.provider_payout_reference IS DISTINCT FROM OLD.provider_payout_reference THEN
    RAISE EXCEPTION 'commerce.payouts the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payouts_guard_update
  BEFORE UPDATE ON commerce.payouts
  FOR EACH ROW EXECUTE FUNCTION commerce.payouts_guard();

CREATE TRIGGER payouts_no_delete
  BEFORE DELETE ON commerce.payouts
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER payouts_no_truncate
  BEFORE TRUNCATE ON commerce.payouts
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.payouts IS 'CONFIDENTIAL: the payout of one payee share less its processing fee to the contractor company (no eligibility window or schedule: OD-W6-07).';
COMMENT ON COLUMN commerce.payouts.provider_payout_reference IS 'CONFIDENTIAL: the provider''s opaque payout identifier; never logged.';

-- Payout adjustment (ADR-0018 M-6 signed; decision D-11) ----------------------------------------

CREATE TABLE commerce.payout_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payout_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT payout_adjustments_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- signed: positive increases what the payee receives, negative reduces it; never zero
  amount_minor bigint NOT NULL CONSTRAINT payout_adjustments_amount_minor_check
    CHECK (amount_minor BETWEEN -9007199254740991 AND 9007199254740991 AND amount_minor <> 0),
  recorded_at timestamptz NOT NULL CONSTRAINT payout_adjustments_recorded_at_check
    CHECK (isfinite(recorded_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_adjustments_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT payout_adjustments_payout_fkey FOREIGN KEY (payout_id, currency)
    REFERENCES commerce.payouts (id, currency)
);

CREATE INDEX payout_adjustments_payout_idx ON commerce.payout_adjustments (payout_id, recorded_at);

COMMENT ON TABLE commerce.payout_adjustments IS 'CONFIDENTIAL: a signed change to what a payout pays (append only; the reason is audited).';
COMMENT ON COLUMN commerce.payout_adjustments.amount_minor IS 'CONFIDENTIAL: signed minor units; positive increases what the payee receives, negative reduces it; never zero.';

-- Provider event (invariant 3; Constitution section 14 rule 5; decision D-13) -------------------

CREATE TABLE commerce.provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CONSTRAINT provider_events_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  provider_event_id text NOT NULL CONSTRAINT provider_events_provider_event_id_check
    CHECK (provider_event_id ~ '^[\x21-\x7e]{1,255}$'),
  -- normalised kind: an opaque code, no list seeded (FIX-COM-006 and FIX-COM-004 normalise)
  event_kind text NOT NULL CONSTRAINT provider_events_event_kind_check
    CHECK (event_kind ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  provider_object_reference text CONSTRAINT provider_events_provider_object_reference_check
    CHECK (provider_object_reference ~ '^[\x21-\x7e]{1,255}$'),
  -- the payment or payout the event was matched to, if any (same schema)
  payment_id uuid REFERENCES commerce.payments (id),
  payout_id uuid REFERENCES commerce.payouts (id),
  occurred_at timestamptz NOT NULL CONSTRAINT provider_events_occurred_at_check
    CHECK (isfinite(occurred_at)),
  received_at timestamptz NOT NULL CONSTRAINT provider_events_received_at_check
    CHECK (isfinite(received_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- a provider event is recorded once (invariant 3)
  CONSTRAINT provider_events_provider_event_key UNIQUE (provider, provider_event_id)
);

CREATE INDEX provider_events_payment_idx ON commerce.provider_events (payment_id);
CREATE INDEX provider_events_payout_idx ON commerce.provider_events (payout_id);
CREATE INDEX provider_events_received_idx ON commerce.provider_events (received_at);

COMMENT ON TABLE commerce.provider_events IS 'CONFIDENTIAL: a normalised provider event (identifiers, kind and instants; no payload, no amount; append only).';
COMMENT ON COLUMN commerce.provider_events.provider_event_id IS 'CONFIDENTIAL: the provider''s opaque event identifier; never logged.';
COMMENT ON COLUMN commerce.provider_events.provider_object_reference IS 'CONFIDENTIAL: the provider''s opaque identifier of the object the event concerns; never logged.';

-- Reconciliation item (specification section 17; OD-W6-25 option A; decision D-1) ----------------

CREATE TABLE commerce.reconciliation_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- an opaque code naming the mismatch; no list seeded
  kind text NOT NULL CONSTRAINT reconciliation_items_kind_check
    CHECK (kind ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  payment_id uuid,
  payout_id uuid,
  provider_event_id uuid REFERENCES commerce.provider_events (id),
  currency text NOT NULL CONSTRAINT reconciliation_items_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- signed: provider-reported minus Fixora-recorded; 0 when the mismatch is not an amount
  difference_minor bigint NOT NULL CONSTRAINT reconciliation_items_difference_minor_check
    CHECK (difference_minor BETWEEN -9007199254740991 AND 9007199254740991),
  -- OD-W6-25 option A: every mismatch reaches a person, who records the resolution
  status text NOT NULL DEFAULT 'OPEN' CONSTRAINT reconciliation_items_status_check
    CHECK (status IN ('OPEN', 'RESOLVED')),
  detected_at timestamptz NOT NULL CONSTRAINT reconciliation_items_detected_at_check
    CHECK (isfinite(detected_at)),
  -- the staff user who resolved it: Customer & Identity, by reference
  resolved_by_user_id uuid,
  resolved_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT reconciliation_items_version_check
    CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reconciliation_items_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT reconciliation_items_resolution_check
    CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL)
      AND (resolved_at IS NULL) = (resolved_by_user_id IS NULL)
      AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= detected_at))),
  CONSTRAINT reconciliation_items_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency),
  CONSTRAINT reconciliation_items_payout_fkey FOREIGN KEY (payout_id, currency)
    REFERENCES commerce.payouts (id, currency)
);

CREATE INDEX reconciliation_items_status_detected_idx
  ON commerce.reconciliation_items (status, detected_at);
CREATE INDEX reconciliation_items_payment_idx ON commerce.reconciliation_items (payment_id);
CREATE INDEX reconciliation_items_payout_idx ON commerce.reconciliation_items (payout_id);

CREATE FUNCTION commerce.reconciliation_items_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.payout_id IS DISTINCT FROM OLD.payout_id
    OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.difference_minor IS DISTINCT FROM OLD.difference_minor
    OR NEW.detected_at IS DISTINCT FROM OLD.detected_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.reconciliation_items identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'reconciliation_items_identity_fixed';
  END IF;
  IF OLD.status = 'RESOLVED' THEN
    RAISE EXCEPTION 'commerce.reconciliation_items a resolved item stays resolved'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'reconciliation_items_resolved_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reconciliation_items_guard_update
  BEFORE UPDATE ON commerce.reconciliation_items
  FOR EACH ROW EXECUTE FUNCTION commerce.reconciliation_items_guard();

CREATE TRIGGER reconciliation_items_no_delete
  BEFORE DELETE ON commerce.reconciliation_items
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER reconciliation_items_no_truncate
  BEFORE TRUNCATE ON commerce.reconciliation_items
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.reconciliation_items IS 'CONFIDENTIAL: a mismatch between Fixora''s records and the provider''s, resolved by a person (nothing is corrected automatically, OD-W6-25).';
COMMENT ON COLUMN commerce.reconciliation_items.difference_minor IS 'CONFIDENTIAL: signed minor units, provider-reported minus Fixora-recorded; positive means the provider reports more; 0 when the mismatch is not an amount.';
COMMENT ON COLUMN commerce.reconciliation_items.resolved_by_user_id IS 'CONFIDENTIAL: the staff user who resolved the item; never logged.';

-- Customer payment profile reference (OD-W6-18 option A; decision D-15) -------------------------

CREATE TABLE commerce.customer_payment_profile_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Customer & Identity payer: by reference
  payer_user_id uuid NOT NULL,
  provider text NOT NULL CONSTRAINT customer_payment_profile_references_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- the provider's customer identifier only: no payment method is kept for reuse (OD-W6-18 A)
  provider_customer_reference text NOT NULL
    CONSTRAINT customer_payment_profile_references_provider_customer_reference_check
    CHECK (provider_customer_reference ~ '^[\x21-\x7e]{1,255}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_payment_profile_references_reference_key
    UNIQUE (provider, provider_customer_reference),
  CONSTRAINT customer_payment_profile_references_payer_key UNIQUE (payer_user_id, provider)
);

COMMENT ON TABLE commerce.customer_payment_profile_references IS 'CONFIDENTIAL: the provider''s customer identifier of a payer (no payment method, card or bank data; append only).';
COMMENT ON COLUMN commerce.customer_payment_profile_references.payer_user_id IS 'CONFIDENTIAL: the Customer & Identity user the provider customer belongs to; never logged.';
COMMENT ON COLUMN commerce.customer_payment_profile_references.provider_customer_reference IS 'CONFIDENTIAL: the provider''s opaque customer identifier; never logged.';

-- Append-only and no-delete guards of the record tables (decisions D-7, D-9, D-11, D-12) --------

CREATE TRIGGER payment_authorizations_append_only
  BEFORE UPDATE OR DELETE ON commerce.payment_authorizations
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER payment_authorizations_no_truncate
  BEFORE TRUNCATE ON commerce.payment_authorizations
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER payment_captures_append_only
  BEFORE UPDATE OR DELETE ON commerce.payment_captures
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER payment_captures_no_truncate
  BEFORE TRUNCATE ON commerce.payment_captures
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER platform_fees_append_only
  BEFORE UPDATE OR DELETE ON commerce.platform_fees
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER platform_fees_no_truncate
  BEFORE TRUNCATE ON commerce.platform_fees
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER payee_amounts_append_only
  BEFORE UPDATE OR DELETE ON commerce.payee_amounts
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER payee_amounts_no_truncate
  BEFORE TRUNCATE ON commerce.payee_amounts
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER processing_fees_append_only
  BEFORE UPDATE OR DELETE ON commerce.processing_fees
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER processing_fees_no_truncate
  BEFORE TRUNCATE ON commerce.processing_fees
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER payout_adjustments_append_only
  BEFORE UPDATE OR DELETE ON commerce.payout_adjustments
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER payout_adjustments_no_truncate
  BEFORE TRUNCATE ON commerce.payout_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER provider_events_append_only
  BEFORE UPDATE OR DELETE ON commerce.provider_events
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER provider_events_no_truncate
  BEFORE TRUNCATE ON commerce.provider_events
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER customer_payment_profile_references_append_only
  BEFORE UPDATE OR DELETE ON commerce.customer_payment_profile_references
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER customer_payment_profile_references_no_truncate
  BEFORE TRUNCATE ON commerce.customer_payment_profile_references
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

-- Idempotency key (D-16): 30 days by FD-14 statement 8; its class is activated by FIX-COM-004 ----

CREATE TABLE commerce.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN ('Payment', 'Payout', 'ReconciliationItem')),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON commerce.aggregate_operations (recorded_at);

COMMENT ON TABLE commerce.aggregate_operations IS 'INTERNAL: stored idempotency keys of the Commerce domain operations (aggregate, operation id, command name); kept 30 days after recorded_at once FIX-COM-004 activates the class (FD-14 statement 8). Not the provider-call record of OD-W6-24.';
