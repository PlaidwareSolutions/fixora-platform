-- 0162_commerce-check-failures.sql (G-COM-002-31)
-- owner: commerce
--
-- How often in a row one of Commerce's scheduled checks failed, so that a person is told after a
-- bounded number of failures, also when the worker was restarted in between (plan
-- docs/implementation/G-COM-002-31-plan.md). Expand only: one new table; no row is changed. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- One row per check, and for the check of one payout one row per payout. A check that works again
-- sets its row back to none; no row is deleted. It holds a number, a stable code and instants: never
-- an amount, a person, a provider reference or a message. It decides nothing about money.
-- Retention: the deferred class commerce-check-failure, blocked by OD-W6-14 like every commerce
-- record.

CREATE TABLE commerce.check_failures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_name text NOT NULL CONSTRAINT check_failures_check_name_check
    CHECK (check_name IN ('PAYMENT_REQUESTS', 'PROVIDER_REPORTS', 'PROVIDER_ANSWERS',
      'PAYOUT_ELIGIBILITY')),
  payout_id uuid REFERENCES commerce.payouts (id),
  failures integer NOT NULL CONSTRAINT check_failures_failures_check CHECK (failures >= 0),
  last_error_code text CONSTRAINT check_failures_last_error_code_check
    CHECK (last_error_code ~ '^[A-Z][A-Z0-9_]{0,99}$'),
  -- the instant of the last COUNTED failure, on the worker's clock
  counted_at timestamptz CONSTRAINT check_failures_counted_at_check CHECK (isfinite(counted_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT check_failures_subject_check
    CHECK ((check_name = 'PAYOUT_ELIGIBILITY') = (payout_id IS NOT NULL)),
  CONSTRAINT check_failures_counted_shape_check
    CHECK ((failures = 0) = (counted_at IS NULL) AND (failures = 0) = (last_error_code IS NULL)),
  CONSTRAINT check_failures_subject_key UNIQUE NULLS NOT DISTINCT (check_name, payout_id)
);

CREATE TRIGGER check_failures_no_delete
  BEFORE DELETE ON commerce.check_failures
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER check_failures_no_truncate
  BEFORE TRUNCATE ON commerce.check_failures
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.check_failures IS 'INTERNAL: how often in a row a scheduled check of Commerce failed (a check name, a payout id, a number, a stable code and instants; no row deleted).';
