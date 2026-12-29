-- 0170_platform-closed-call-charge-shown.sql (FIX-COM-005 box 4; G-COM-004-1)
-- owner: platform
--
-- A staff member asks the provider about a card hold that was reported as charged. Two answers were lost
-- until now: that the hold was charged, with the amount, and that it is still on the card, uncharged. Both stay
-- finding NOTHING, because they say nothing about the request of the hold itself. HELD is written for the
-- request of a hold only; CHARGED also for a charge, or a request to free a hold, when another amount was charged. Expand only: two more allowed words and one new table; no row is
-- changed. Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE platform.payment_closed_call_reads
  DROP CONSTRAINT payment_closed_call_reads_showed_check,
  ADD CONSTRAINT payment_closed_call_reads_showed_check
    CHECK (showed IN ('NONE', 'PAID_OTHERWISE', 'PENDING', 'UNREADABLE', 'CHARGED', 'HELD')),
  DROP CONSTRAINT payment_closed_call_reads_showed_shape_check,
  ADD CONSTRAINT payment_closed_call_reads_showed_shape_check
    CHECK ((showed IS NULL OR finding = 'NOTHING')
      AND (showed_reference IS NULL
        OR (showed IS NOT NULL AND showed IN ('PAID_OTHERWISE', 'PENDING', 'CHARGED'))));

-- What a read showed as charged. A table of its own: a money column is never empty (ADR-0018 M-15).
CREATE TABLE platform.payment_closed_call_charges (
  read_id uuid PRIMARY KEY REFERENCES platform.payment_closed_call_reads (read_id),
  -- the format of 0159
  provider_reference text NOT NULL CONSTRAINT payment_closed_call_charges_reference_check
    CHECK (provider_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$'),
  currency text NOT NULL CONSTRAINT payment_closed_call_charges_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CONSTRAINT payment_closed_call_charges_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  provider_occurred_at timestamptz NOT NULL CONSTRAINT payment_closed_call_charges_occurred_at_check
    CHECK (isfinite(provider_occurred_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT payment_closed_call_charges_currency_supported CHECK (currency IN ('USD'))
);

CREATE FUNCTION platform.payment_closed_call_charges_append_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'platform.payment_closed_call_charges is append only'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_closed_call_charges_append_only';
END;
$$;

CREATE TRIGGER payment_closed_call_charges_append_only
  BEFORE UPDATE OR DELETE ON platform.payment_closed_call_charges
  FOR EACH ROW EXECUTE FUNCTION platform.payment_closed_call_charges_append_only();
CREATE TRIGGER payment_closed_call_charges_no_truncate
  BEFORE TRUNCATE ON platform.payment_closed_call_charges
  FOR EACH STATEMENT EXECUTE FUNCTION platform.payment_closed_call_charges_append_only();

COMMENT ON TABLE platform.payment_closed_call_charges IS 'CONFIDENTIAL: the amount the payment provider showed as charged when a staff member asked about a card hold (FIX-COM-005 box 4; ADR-0018 M-4). Written only by @fixora/platform-payments, with the read; append only.';
