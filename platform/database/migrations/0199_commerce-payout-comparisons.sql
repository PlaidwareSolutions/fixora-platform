-- 0199_commerce-payout-comparisons.sql (FIX-COM-005 box 4, row 17: a second payout that nobody reported)
-- owner: commerce
--
-- The payment provider may make a payout and never report it. So a scheduled job reads the provider's whole list of
-- payouts of each company that Fixora paid lately, and compares it with what Fixora knows.
--
-- payout_list_checks: one look at the list of one company's account, and whether it was read to its end. It says
-- when the next look is due, and shows when none succeeds any more.
-- found_payouts: one payout in such a list that did not fail and that no answer, report or record of Fixora names.
-- It is told to staff once, by the item it names. It moves no payout and no amount. Where Fixora asks whether a
-- payout may be sent again, it counts as a report of the provider that names the request only in the payout's own
-- data, or none.
--
-- No existing row changes. The list of scheduled checks gets one more name. Only SQL valid on PostgreSQL 16 and 18.
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.payout_list_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payee_provider_reference_id uuid NOT NULL REFERENCES commerce.payee_provider_references (id),
  -- false: the provider did not answer, or its list was not read to the end, so it proves nothing
  whole boolean NOT NULL,
  started_at timestamptz NOT NULL CONSTRAINT payout_list_checks_started_at_check
    CHECK (isfinite(started_at)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payout_list_checks_account_idx
  ON commerce.payout_list_checks (payee_provider_reference_id, started_at DESC);

CREATE TABLE commerce.found_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payee_provider_reference_id uuid NOT NULL REFERENCES commerce.payee_provider_references (id),
  provider text NOT NULL CONSTRAINT found_payouts_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- no space and no @, so never a person's words or address
  provider_reference text NOT NULL CONSTRAINT found_payouts_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$'),
  -- the request of this company that the payout's own data names; that data can be edited at the provider
  operation_id uuid REFERENCES commerce.payout_release_intents (operation_id),
  -- as the list showed it: still on its way, or paid
  shown text NOT NULL CONSTRAINT found_payouts_shown_check CHECK (shown IN ('PENDING', 'SUCCEEDED')),
  currency text NOT NULL CONSTRAINT found_payouts_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT found_payouts_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  provider_occurred_at timestamptz NOT NULL CONSTRAINT found_payouts_provider_occurred_at_check
    CHECK (isfinite(provider_occurred_at)),
  reconciliation_item_id uuid NOT NULL CONSTRAINT found_payouts_item_key UNIQUE
    REFERENCES commerce.reconciliation_items (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT found_payouts_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT found_payouts_once_key UNIQUE (provider, provider_reference)
);
-- which requests of a company no whole look covers yet
CREATE INDEX payout_release_intents_payee_idx
  ON commerce.payout_release_intents (payee_provider_reference_id, asked_at);
CREATE INDEX found_payouts_operation_idx ON commerce.found_payouts (operation_id)
  WHERE operation_id IS NOT NULL;
CREATE INDEX found_payouts_account_idx
  ON commerce.found_payouts (payee_provider_reference_id, provider_occurred_at);

CREATE TRIGGER payout_list_checks_append_only
  BEFORE UPDATE OR DELETE ON commerce.payout_list_checks
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER payout_list_checks_no_truncate
  BEFORE TRUNCATE ON commerce.payout_list_checks
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER found_payouts_append_only
  BEFORE UPDATE OR DELETE ON commerce.found_payouts
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER found_payouts_no_truncate
  BEFORE TRUNCATE ON commerce.found_payouts
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

ALTER TABLE commerce.check_failures
  DROP CONSTRAINT check_failures_check_name_check,
  ADD CONSTRAINT check_failures_check_name_check
    CHECK (check_name IN ('PAYMENT_REQUESTS', 'PROVIDER_REPORTS', 'PROVIDER_ANSWERS', 'PAYOUT_LISTS',
      'PAYOUT_ELIGIBILITY'));

COMMENT ON TABLE commerce.payout_list_checks IS 'CONFIDENTIAL: when the payment provider''s list of payouts of a company''s account was last read, and whether to its end (append only).';
COMMENT ON TABLE commerce.found_payouts IS 'CONFIDENTIAL: a payout in the payment provider''s list that nothing in Fixora names, and the item that told staff of it (append only).';
COMMENT ON COLUMN commerce.found_payouts.provider_reference IS 'CONFIDENTIAL: the provider''s opaque name of the payout; never logged.';
