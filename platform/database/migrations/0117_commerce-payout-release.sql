-- 0117_commerce-payout-release.sql (FIX-COM-002 Part 3)
-- owner: commerce
--
-- Payout evaluation and the person's release (FIX-COM-002 plan P3-D4, P3-D7; OD-W6-07 option A,
-- founder round 34; ADR-0019 PC-1, PC-3, PC-4, PC-8). Expand only: two new tables; no existing row
-- or table is changed. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. commerce.payee_provider_references: the payment provider's opaque identifier of one payee (the
--    contractor company, FD-11) at one provider, recorded once the person who ran the provider's
--    hosted onboarding saw the account active (OD-W6-21 option A). The payee is active for payout
--    eligibility exactly when its row exists (plan P3-D4), and the row is the payee reference a
--    payout call sends. No section 7 command writes it yet (G-COM-002-7); a payee the provider
--    restricts later is seen only by the provider's refusal of the payout. Append only.
-- 2. commerce.payout_release_intents: what a person's ReleasePayout asked the provider for, recorded
--    in the command's own transaction BEFORE the call (ADR-0019 PC-4), under the operation id the
--    provider receives (PC-1): the payout, the amount (the payout's), the payee reference row the
--    call sends, and the release rule version that allowed it (Commerce section 14). What was asked
--    is fixed; the resolution (APPLIED or RECONCILIATION with its item) and the item are each
--    written once. A table of its own, so neither payment sweep reads a payout call as a payment
--    call (provider_call_intents is payment-shaped).
--
-- Retention: two deferred classes (commerce-payee-provider-reference, commerce-payout-release-intent),
-- blocked by OD-W6-14 like every commerce record; the schema refuses DELETE and TRUNCATE on both.

CREATE TABLE commerce.payee_provider_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the contractor company (FD-11), a Customer & Identity organization: by reference
  payee_organization_id uuid NOT NULL,
  provider text NOT NULL CONSTRAINT payee_provider_references_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- the provider's payee identifier only: no bank, identity or tax data (OD-W6-11)
  provider_payee_reference text NOT NULL
    CONSTRAINT payee_provider_references_provider_payee_reference_check
    CHECK (provider_payee_reference ~ '^[\x21-\x7e]{1,255}$'),
  recorded_at timestamptz NOT NULL CONSTRAINT payee_provider_references_recorded_at_check
    CHECK (isfinite(recorded_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payee_provider_references_payee_key UNIQUE (payee_organization_id, provider),
  CONSTRAINT payee_provider_references_reference_key UNIQUE (provider, provider_payee_reference),
  -- the intent's composite key names exactly this payee at this provider
  CONSTRAINT payee_provider_references_intent_key UNIQUE (id, payee_organization_id, provider)
);

CREATE TRIGGER payee_provider_references_append_only
  BEFORE UPDATE OR DELETE ON commerce.payee_provider_references
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER payee_provider_references_no_truncate
  BEFORE TRUNCATE ON commerce.payee_provider_references
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.payee_provider_references IS 'CONFIDENTIAL: the payment provider''s identifier of a payee contractor company, recorded once its hosted onboarding was seen active; the payee is active for payout eligibility exactly when its row exists (no bank, identity or tax data; append only).';
COMMENT ON COLUMN commerce.payee_provider_references.provider_payee_reference IS 'CONFIDENTIAL: the provider''s opaque payee identifier; never logged.';

CREATE TABLE commerce.payout_release_intents (
  -- the Fixora operation id the provider receives (ADR-0019 PC-1)
  operation_id uuid PRIMARY KEY,
  payout_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT payout_release_intents_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- the amount asked: the payout's own amount (the command copies it), in minor units (ADR-0018 M-4)
  amount_minor bigint NOT NULL CONSTRAINT payout_release_intents_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  payee_organization_id uuid NOT NULL,
  provider text NOT NULL CONSTRAINT payout_release_intents_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- the payee reference row the call sends
  payee_provider_reference_id uuid NOT NULL,
  -- the release rule version that allowed the release (Commerce section 14; OD-W6-07)
  rule_policy_name text NOT NULL CONSTRAINT payout_release_intents_rule_policy_name_check
    CHECK (length(rule_policy_name) <= 128 AND rule_policy_name ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$'),
  rule_policy_version integer NOT NULL CONSTRAINT payout_release_intents_rule_policy_version_check
    CHECK (rule_policy_version >= 1),
  -- the person whose release asked: Customer & Identity, by reference
  asked_by_user_id uuid NOT NULL,
  asked_at timestamptz NOT NULL CONSTRAINT payout_release_intents_asked_at_check
    CHECK (isfinite(asked_at)),
  resolution text CONSTRAINT payout_release_intents_resolution_check
    CHECK (resolution IN ('APPLIED', 'RECONCILIATION')),
  resolved_at timestamptz,
  reconciliation_item_id uuid REFERENCES commerce.reconciliation_items (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_release_intents_currency_supported CHECK (currency IN ('USD')),
  -- one release per payout (PR #579 HIGH review, finding 4): a payout leaves HOLD once and FAILED
  -- has no exit (OD-COM-003-03), so a second ask for one payout is a defect. Not partial: a
  -- resolved ask still stands for its payout. A retry (RetryFailedPayout) is a later decision
  CONSTRAINT payout_release_intents_payout_key UNIQUE (payout_id),
  CONSTRAINT payout_release_intents_payout_fkey FOREIGN KEY (payout_id, currency)
    REFERENCES commerce.payouts (id, currency),
  CONSTRAINT payout_release_intents_payee_reference_fkey
    FOREIGN KEY (payee_provider_reference_id, payee_organization_id, provider)
    REFERENCES commerce.payee_provider_references (id, payee_organization_id, provider),
  CONSTRAINT payout_release_intents_resolution_shape_check CHECK (
    (resolution IS NULL) = (resolved_at IS NULL)
    AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= asked_at))
    AND (resolution IS DISTINCT FROM 'RECONCILIATION' OR reconciliation_item_id IS NOT NULL)
  )
);

CREATE INDEX payout_release_intents_open_idx ON commerce.payout_release_intents (asked_at)
  WHERE resolution IS NULL;

-- What was asked is fixed once recorded; the resolution is written once and the reconciliation
-- item is linked once.
CREATE FUNCTION commerce.payout_release_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.payout_id IS DISTINCT FROM OLD.payout_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.payee_organization_id IS DISTINCT FROM OLD.payee_organization_id
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.payee_provider_reference_id IS DISTINCT FROM OLD.payee_provider_reference_id
    OR NEW.rule_policy_name IS DISTINCT FROM OLD.rule_policy_name
    OR NEW.rule_policy_version IS DISTINCT FROM OLD.rule_policy_version
    OR NEW.asked_by_user_id IS DISTINCT FROM OLD.asked_by_user_id
    OR NEW.asked_at IS DISTINCT FROM OLD.asked_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payout_release_intents what was asked is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_intents_ask_fixed';
  END IF;
  IF OLD.resolution IS NOT NULL THEN
    RAISE EXCEPTION 'commerce.payout_release_intents a resolution is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_intents_resolved_fixed';
  END IF;
  IF OLD.reconciliation_item_id IS NOT NULL
    AND NEW.reconciliation_item_id IS DISTINCT FROM OLD.reconciliation_item_id THEN
    RAISE EXCEPTION 'commerce.payout_release_intents the reconciliation item is linked once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_intents_item_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payout_release_intents_guard_update
  BEFORE UPDATE ON commerce.payout_release_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.payout_release_intents_guard();

CREATE TRIGGER payout_release_intents_no_delete
  BEFORE DELETE ON commerce.payout_release_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER payout_release_intents_no_truncate
  BEFORE TRUNCATE ON commerce.payout_release_intents
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.payout_release_intents IS 'CONFIDENTIAL: what a person''s ReleasePayout asked the payout provider for, recorded before the call under the operation id the provider receives; the ask is fixed, the resolution written once (amounts of a contractor company''s payout).';
COMMENT ON COLUMN commerce.payout_release_intents.asked_by_user_id IS 'CONFIDENTIAL: the person whose release asked; never logged.';
