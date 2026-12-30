-- 0186_commerce-found-refunds.sql (FIX-COM-005 box 4)
-- owner: commerce
--
-- A refund that Fixora never asked for, for example one made by hand at the payment provider. One staff member
-- asks for the provider's whole list of refunds (`refund_checks`); every paid one that no request of Fixora is
-- known for is kept in `found_refunds`. Another staff member confirms exactly one of them. Only then is it a
-- refund of the payment, COMPLETED from the start, and `found_refund_records` says who the two people are. The
-- database holds that they are two, that what was found is recorded once, and that one refund of a provider is
-- recorded on one payment only. A later look at
-- the whole list that does not show such a refund as paid is kept in `found_refund_looks`. All are append only. No existing
-- row changes.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

-- what a found refund names
ALTER TABLE commerce.refund_checks
  ADD CONSTRAINT refund_checks_person_key UNIQUE (id, payment_id, read_by_user_id);

CREATE TABLE commerce.found_refunds (
  id uuid PRIMARY KEY,
  refund_check_id bigint NOT NULL,
  payment_id uuid NOT NULL,
  read_by_user_id uuid NOT NULL,
  -- no space and no @, so never a person's words or address
  provider_reference text NOT NULL CONSTRAINT found_refunds_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$'),
  currency text NOT NULL CONSTRAINT found_refunds_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT found_refunds_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT found_refunds_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT found_refunds_once_key UNIQUE (refund_check_id, provider_reference),
  CONSTRAINT found_refunds_named_key UNIQUE (id, payment_id, read_by_user_id, provider_reference),
  CONSTRAINT found_refunds_check_fkey FOREIGN KEY (refund_check_id, payment_id, read_by_user_id)
    REFERENCES commerce.refund_checks (id, payment_id, read_by_user_id)
);

CREATE TABLE commerce.found_refund_records (
  found_refund_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL,
  read_by_user_id uuid NOT NULL,
  refund_id uuid NOT NULL CONSTRAINT found_refund_records_refund_key UNIQUE,
  -- the payment's provider and the name found, so the same refund is never recorded on two payments
  provider text NOT NULL CONSTRAINT found_refund_records_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  provider_reference text NOT NULL CONSTRAINT found_refund_records_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$'),
  confirmed_by_user_id uuid NOT NULL CONSTRAINT found_refund_records_two_people_check
    CHECK (confirmed_by_user_id <> read_by_user_id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT found_refund_records_found_fkey
    FOREIGN KEY (found_refund_id, payment_id, read_by_user_id, provider_reference)
    REFERENCES commerce.found_refunds (id, payment_id, read_by_user_id, provider_reference),
  CONSTRAINT found_refund_records_provider_refund_key UNIQUE (provider, provider_reference),
  -- what a later look names
  CONSTRAINT found_refund_records_payment_key UNIQUE (refund_id, payment_id),
  CONSTRAINT found_refund_records_refund_fkey FOREIGN KEY (refund_id, payment_id)
    REFERENCES commerce.refunds (id, payment_id)
);

-- a look at the whole list that did not show a recorded one as paid with its amount
CREATE TABLE commerce.found_refund_looks (
  refund_check_id bigint NOT NULL,
  payment_id uuid NOT NULL,
  read_by_user_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  -- FAILED: listed as failed or cancelled. MISSING: not listed. OTHERWISE: listed as pending, or with another amount
  shown text NOT NULL CONSTRAINT found_refund_looks_shown_check
    CHECK (shown IN ('FAILED', 'MISSING', 'OTHERWISE')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT found_refund_looks_pkey PRIMARY KEY (refund_id, refund_check_id),
  CONSTRAINT found_refund_looks_record_fkey FOREIGN KEY (refund_id, payment_id)
    REFERENCES commerce.found_refund_records (refund_id, payment_id),
  CONSTRAINT found_refund_looks_check_fkey FOREIGN KEY (refund_check_id, payment_id, read_by_user_id)
    REFERENCES commerce.refund_checks (id, payment_id, read_by_user_id)
);

CREATE TRIGGER found_refunds_append_only
  BEFORE UPDATE OR DELETE ON commerce.found_refunds
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER found_refunds_no_truncate
  BEFORE TRUNCATE ON commerce.found_refunds
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER found_refund_records_append_only
  BEFORE UPDATE OR DELETE ON commerce.found_refund_records
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER found_refund_records_no_truncate
  BEFORE TRUNCATE ON commerce.found_refund_records
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER found_refund_looks_append_only
  BEFORE UPDATE OR DELETE ON commerce.found_refund_looks
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER found_refund_looks_no_truncate
  BEFORE TRUNCATE ON commerce.found_refund_looks
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.found_refund_looks IS 'CONFIDENTIAL: a check at the payment provider that did not show a refund recorded from its list as paid: what it showed instead, and who asked (append only).';
COMMENT ON COLUMN commerce.found_refund_looks.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the list; never logged.';
COMMENT ON TABLE commerce.found_refunds IS 'CONFIDENTIAL: a paid refund in the payment provider''s list that Fixora never asked for: its amount, the provider''s name of it, by which check, and who asked (append only).';
COMMENT ON COLUMN commerce.found_refunds.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the list; never logged.';
COMMENT ON COLUMN commerce.found_refunds.provider_reference IS 'CONFIDENTIAL: the provider''s opaque name of the refund; never logged.';
COMMENT ON TABLE commerce.found_refund_records IS 'CONFIDENTIAL: which refund two staff members recorded from what the payment provider showed, and who they are (append only).';
COMMENT ON COLUMN commerce.found_refund_records.provider_reference IS 'CONFIDENTIAL: the provider''s opaque name of the refund; never logged.';
COMMENT ON COLUMN commerce.found_refund_records.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the list; never logged.';
COMMENT ON COLUMN commerce.found_refund_records.confirmed_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed it; never logged.';
