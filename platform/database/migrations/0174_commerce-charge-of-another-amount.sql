-- 0174_commerce-charge-of-another-amount.sql (FIX-COM-005 box 4; G-COM-005-16)
-- owner: commerce
--
-- Two people record what the provider really charged, also for work that goes on or was completed and for a
-- payment that had ended. Two facts about such a charge are new:
--
-- 1. commerce.false_charge_reviews.job: what the charge is for. ENDED: a job that ended, as every row of
--    before. APPROVED_PRICE: a job that goes on or was completed, so the approved price is the measure.
--    OTHER_PAYMENT: another payment of the job stands, so nothing of this charge is owed and all of it is
--    given back. It is written with the confirmation. ENDED and APPROVED_PRICE say what became of the job, so
--    the regular check corrects one into the other when the job turns out otherwise; nothing else changes.
-- 2. commerce.payments.beside_live: this payment had ended (AUTH_FAILED), was found charged, and stands beside
--    the job's one live payment. Only money that was already taken can stand there: such a payment can be
--    refunded or disputed, never held or charged again. Every other payment stays one for each job
--    (payments_live_work_order_key).
--
-- 3. commerce.dispute_check_returns: what the bank gave back in all, when a staff check showed every dispute of
--    a payment ended. A table of its own, because a money column is never empty (ADR-0018 M-15).
--
-- Expand only: one new table; two columns with a default; the index is built again with one more exception and keeps its name;
-- no row is changed. Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE commerce.false_charge_reviews
  ADD COLUMN job text NOT NULL DEFAULT 'ENDED' CONSTRAINT false_charge_reviews_job_check
    CHECK (job IN ('ENDED', 'APPROVED_PRICE', 'OTHER_PAYMENT')),
  ADD CONSTRAINT false_charge_reviews_job_charged_check
    CHECK (job = 'ENDED' OR (result = 'CHARGED' AND confirmed_at IS NOT NULL));

CREATE OR REPLACE FUNCTION commerce.false_charge_reviews_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.confirmed_at IS NOT NULL AND OLD.job <> 'OTHER_PAYMENT' AND NEW.job <> 'OTHER_PAYMENT'
    AND (to_jsonb(NEW) - 'job') = (to_jsonb(OLD) - 'job') THEN
    RETURN NEW;
  END IF;
  IF OLD.confirmed_at IS NOT NULL
    OR (to_jsonb(NEW) - ARRAY['confirmed_by_user_id', 'confirmed_at', 'job'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['confirmed_by_user_id', 'confirmed_at', 'job']) THEN
    RAISE EXCEPTION 'commerce.false_charge_reviews is confirmed once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'false_charge_reviews_fixed';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE commerce.payments
  ADD COLUMN beside_live boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT payments_beside_live_check CHECK (
    NOT beside_live OR state IN ('CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED')
  );

-- a payment gets there in one step only, from an ended one, and stays there
CREATE FUNCTION commerce.payments_beside_live_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.beside_live THEN RETURN NEW; END IF;
  ELSIF NEW.beside_live = OLD.beside_live
    OR (NEW.beside_live AND OLD.state = 'AUTH_FAILED' AND NEW.state = 'CAPTURED') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'commerce.payments only an ended payment that was charged stands beside the live one'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'payments_beside_live_fixed';
END;
$$;

CREATE TRIGGER payments_beside_live_guard
  BEFORE INSERT OR UPDATE ON commerce.payments
  FOR EACH ROW EXECUTE FUNCTION commerce.payments_beside_live_guard();

-- in one transaction: the table stays locked from the drop until the new index stands
DROP INDEX commerce.payments_live_work_order_key;
CREATE UNIQUE INDEX payments_live_work_order_key ON commerce.payments (work_order_id)
  WHERE state <> 'AUTH_FAILED' AND NOT beside_live;

CREATE TABLE commerce.dispute_check_returns (
  check_id bigint PRIMARY KEY REFERENCES commerce.dispute_checks (id),
  currency text NOT NULL CONSTRAINT dispute_check_returns_currency_check
    CHECK (currency ~ '^[A-Z]{3}$')
    CONSTRAINT dispute_check_returns_currency_supported CHECK (currency IN ('USD')),
  amount_minor bigint NOT NULL CONSTRAINT dispute_check_returns_amount_minor_check
    CHECK (amount_minor BETWEEN 0 AND 9007199254740991)
);

CREATE TRIGGER dispute_check_returns_append_only
  BEFORE UPDATE OR DELETE ON commerce.dispute_check_returns
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER dispute_check_returns_no_truncate
  BEFORE TRUNCATE ON commerce.dispute_check_returns
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.dispute_check_returns IS 'CONFIDENTIAL: what the bank gave back in all, as the payment provider showed it when a staff member asked for every dispute of a payment (append only).';
