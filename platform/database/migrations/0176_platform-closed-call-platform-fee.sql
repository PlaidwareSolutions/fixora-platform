-- 0176_platform-closed-call-platform-fee.sql (G-COM-005-21; ADR-0021 SC-3)
-- owner: platform
--
-- A staff member asks the provider about a charge that was tried more than once, with different platform
-- fees. The provider's record of the charge names the fee it took, and that fee tells which request was the
-- one that charged. Expand only: one new table; no row is changed. Only SQL valid on PostgreSQL 16 and 18.

-- A table of its own: a money column is never empty (ADR-0018 M-15), and most reads show no fee.
CREATE TABLE platform.payment_closed_call_fees (
  read_id uuid PRIMARY KEY REFERENCES platform.payment_closed_call_reads (read_id),
  currency text NOT NULL CONSTRAINT payment_closed_call_fees_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- zero is a fee as well: the rule may name none
  amount_minor bigint NOT NULL CONSTRAINT payment_closed_call_fees_amount_minor_check
    CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT payment_closed_call_fees_currency_supported CHECK (currency IN ('USD'))
);

CREATE FUNCTION platform.payment_closed_call_fees_append_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'platform.payment_closed_call_fees is append only'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_closed_call_fees_append_only';
END;
$$;

CREATE TRIGGER payment_closed_call_fees_append_only
  BEFORE UPDATE OR DELETE ON platform.payment_closed_call_fees
  FOR EACH ROW EXECUTE FUNCTION platform.payment_closed_call_fees_append_only();
CREATE TRIGGER payment_closed_call_fees_no_truncate
  BEFORE TRUNCATE ON platform.payment_closed_call_fees
  FOR EACH STATEMENT EXECUTE FUNCTION platform.payment_closed_call_fees_append_only();

COMMENT ON TABLE platform.payment_closed_call_fees IS 'CONFIDENTIAL: the platform fee the payment provider showed on a charge when a staff member asked about it (G-COM-005-21; ADR-0018 M-4). Written only by @fixora/platform-payments, with the read; append only.';
