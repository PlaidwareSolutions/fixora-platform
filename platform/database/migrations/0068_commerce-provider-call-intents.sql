-- 0068_commerce-provider-call-intents.sql (FIX-COM-002)
-- owner: commerce
--
-- Part 1 of the Commerce application layer (FIX-COM-002 plan D-3 and D-10; ADR-0019 PC-1, PC-3, PC-4,
-- PC-8). Expand only: one new table and one new index, nothing else touched, no row deleted. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- 1. commerce.provider_call_intents: what a Commerce command asked the payment provider for, recorded
--    in the command's own transaction BEFORE the call (ADR-0019 PC-4, "the business area's part"),
--    under the operation id the provider receives (PC-1). It holds what the call needs to be made
--    again with the identical request (the call record's fingerprint, PC-3), and what the fact is
--    applied against: the asked amount (ADR-0018 M-4, M-5), the scope version and the hold it names,
--    the refund it names, the payment-method reference an authorization uses (an opaque provider
--    reference, never card data), and the fee policy version and rate a capture took (Commerce
--    section 14: the fee is computed from one policy version, stored with it). The resolution is
--    written once: APPLIED (the provider's fact was applied, or was already applied) or
--    RECONCILIATION (a person resolves it through the named reconciliation item, OD-W6-25 option A).
--    An unresolved intent is the call FIX-COM-004's ReconcilePayments sweep looks for. Not the
--    provider-call record (platform.payment_provider_calls, 0067), which this table never joins by
--    a foreign key across schemas.
-- 2. payments_live_work_order_key: at most one live payment per work order under concurrency
--    (FIX-COM-003 D-2 and D-13): a payment that failed authorization ends it; any other state keeps it.
--
-- Retention: one deferred class (commerce-provider-call-intent), blocked by OD-W6-14 like every
-- commerce record; the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.provider_call_intents (
  -- the Fixora operation id the provider receives (ADR-0019 PC-1)
  operation_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT provider_call_intents_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  command text NOT NULL CONSTRAINT provider_call_intents_command_check
    CHECK (command IN ('AuthorizePayment', 'AdjustAuthorization', 'CapturePayment', 'RefundPayment')),
  -- the payments port operation the command calls
  provider_operation text NOT NULL CONSTRAINT provider_call_intents_provider_operation_check
    CHECK (provider_operation IN ('authorize', 'adjustAuthorization', 'capture', 'refund')),
  -- the amount asked, in minor units (ADR-0018 M-4); always positive
  amount_minor bigint NOT NULL CONSTRAINT provider_call_intents_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  -- the Service Execution scope version whose approved price a hold asks for: by reference
  scope_version_id uuid,
  -- the hold a raise, or a capture, is asked on
  payment_authorization_id uuid,
  -- the refund a refund call is for
  refund_id uuid,
  payment_method_reference text CONSTRAINT provider_call_intents_payment_method_reference_check
    CHECK (payment_method_reference ~ '^[\x21-\x7e]{1,255}$'),
  -- the fee policy version a capture took (Commerce section 14; OD-W6-05: no rate exists in code)
  split_policy_name text CONSTRAINT provider_call_intents_split_policy_name_check
    CHECK (length(split_policy_name) <= 128 AND split_policy_name ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$'),
  split_policy_version integer CONSTRAINT provider_call_intents_split_policy_version_check
    CHECK (split_policy_version >= 1),
  split_rate_bps integer CONSTRAINT provider_call_intents_split_rate_bps_check
    CHECK (split_rate_bps BETWEEN 0 AND 10000),
  -- the person whose command asked: Customer & Identity, by reference
  asked_by_user_id uuid NOT NULL,
  asked_at timestamptz NOT NULL CONSTRAINT provider_call_intents_asked_at_check
    CHECK (isfinite(asked_at)),
  resolution text CONSTRAINT provider_call_intents_resolution_check
    CHECK (resolution IN ('APPLIED', 'RECONCILIATION')),
  resolved_at timestamptz,
  reconciliation_item_id uuid REFERENCES commerce.reconciliation_items (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provider_call_intents_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT provider_call_intents_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency),
  -- what each command names, and nothing else
  CONSTRAINT provider_call_intents_shape_check CHECK (
    (command = 'AuthorizePayment' AND provider_operation = 'authorize'
      AND scope_version_id IS NOT NULL AND payment_method_reference IS NOT NULL
      AND payment_authorization_id IS NULL AND refund_id IS NULL AND split_policy_name IS NULL)
    OR (command = 'AdjustAuthorization' AND provider_operation = 'adjustAuthorization'
      AND scope_version_id IS NOT NULL AND payment_authorization_id IS NOT NULL
      AND payment_method_reference IS NULL AND refund_id IS NULL AND split_policy_name IS NULL)
    OR (command = 'CapturePayment' AND provider_operation = 'capture'
      AND payment_authorization_id IS NOT NULL AND split_policy_name IS NOT NULL
      AND scope_version_id IS NULL AND payment_method_reference IS NULL AND refund_id IS NULL)
    OR (command = 'RefundPayment' AND provider_operation = 'refund'
      AND refund_id IS NOT NULL
      AND scope_version_id IS NULL AND payment_authorization_id IS NULL
      AND payment_method_reference IS NULL AND split_policy_name IS NULL)
  ),
  CONSTRAINT provider_call_intents_split_check CHECK (
    (split_policy_name IS NULL) = (split_policy_version IS NULL)
    AND (split_policy_name IS NULL) = (split_rate_bps IS NULL)
  ),
  CONSTRAINT provider_call_intents_resolution_shape_check CHECK (
    (resolution IS NULL) = (resolved_at IS NULL)
    AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= asked_at))
    AND (resolution IS DISTINCT FROM 'RECONCILIATION' OR reconciliation_item_id IS NOT NULL)
  )
);

CREATE INDEX provider_call_intents_payment_idx ON commerce.provider_call_intents (payment_id);
CREATE INDEX provider_call_intents_open_idx ON commerce.provider_call_intents (asked_at)
  WHERE resolution IS NULL;

-- What was asked is fixed once recorded; the resolution is written once and a reconciliation item
-- may be linked before it (a confirmation waits for a person).
CREATE FUNCTION commerce.provider_call_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.command IS DISTINCT FROM OLD.command
    OR NEW.provider_operation IS DISTINCT FROM OLD.provider_operation
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.scope_version_id IS DISTINCT FROM OLD.scope_version_id
    OR NEW.payment_authorization_id IS DISTINCT FROM OLD.payment_authorization_id
    OR NEW.refund_id IS DISTINCT FROM OLD.refund_id
    OR NEW.payment_method_reference IS DISTINCT FROM OLD.payment_method_reference
    OR NEW.split_policy_name IS DISTINCT FROM OLD.split_policy_name
    OR NEW.split_policy_version IS DISTINCT FROM OLD.split_policy_version
    OR NEW.split_rate_bps IS DISTINCT FROM OLD.split_rate_bps
    OR NEW.asked_by_user_id IS DISTINCT FROM OLD.asked_by_user_id
    OR NEW.asked_at IS DISTINCT FROM OLD.asked_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.provider_call_intents what was asked is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'provider_call_intents_ask_fixed';
  END IF;
  IF OLD.resolution IS NOT NULL THEN
    RAISE EXCEPTION 'commerce.provider_call_intents a resolution is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'provider_call_intents_resolved_fixed';
  END IF;
  IF OLD.reconciliation_item_id IS NOT NULL
    AND NEW.reconciliation_item_id IS DISTINCT FROM OLD.reconciliation_item_id THEN
    RAISE EXCEPTION 'commerce.provider_call_intents the reconciliation item is linked once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'provider_call_intents_item_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER provider_call_intents_guard_update
  BEFORE UPDATE ON commerce.provider_call_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.provider_call_intents_guard();

CREATE TRIGGER provider_call_intents_no_delete
  BEFORE DELETE ON commerce.provider_call_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER provider_call_intents_no_truncate
  BEFORE TRUNCATE ON commerce.provider_call_intents
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.provider_call_intents IS 'CONFIDENTIAL: what a Commerce command asked the payment provider for, recorded before the call under the operation id the provider receives (ADR-0019 PC-4), and how it was resolved.';
COMMENT ON COLUMN commerce.provider_call_intents.payment_method_reference IS 'CONFIDENTIAL: the provider''s opaque payment-method reference (never card data); never logged.';
COMMENT ON COLUMN commerce.provider_call_intents.asked_by_user_id IS 'CONFIDENTIAL: the person whose command asked; never logged.';

-- At most one live payment per work order (FIX-COM-003 D-2, D-13): AUTH_FAILED ends a payment.
CREATE UNIQUE INDEX payments_live_work_order_key ON commerce.payments (work_order_id)
  WHERE state <> 'AUTH_FAILED';
