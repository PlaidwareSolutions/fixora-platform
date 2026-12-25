-- 0152_commerce-declined-refund.sql (FIX-COM-005, OD-COM-003-03)
-- owner: commerce
--
-- A staff member may send a declined refund again (docs/implementation/FIX-COM-005-plan.md, "A declined
-- refund may be sent again"). The declined refund becomes FAILED and stops counting against what can
-- still be refunded; the new refund names the one it replaces. If a report later says that the failed
-- refund was paid after all, it becomes REQUESTED again and counts again.
--
-- No existing row changes: failed_at and replaces_refund_id are NULL on every one, which both new
-- rules accept. Only SQL valid on PostgreSQL 16 and 18.
ALTER TABLE commerce.refunds
  ADD COLUMN failed_at timestamptz,
  ADD COLUMN replaces_refund_id uuid,
  DROP CONSTRAINT refunds_status_check,
  ADD CONSTRAINT refunds_status_check CHECK (status IN ('REQUESTED', 'COMPLETED', 'FAILED')),
  -- failed exactly when FAILED, finite and not before the request
  ADD CONSTRAINT refunds_failure_check
    CHECK ((status = 'FAILED') = (failed_at IS NOT NULL)
      AND (failed_at IS NULL OR (isfinite(failed_at) AND failed_at >= requested_at))),
  ADD CONSTRAINT refunds_replaces_other_check CHECK (replaces_refund_id <> id),
  ADD CONSTRAINT refunds_id_payment_key UNIQUE (id, payment_id),
  -- one failed refund is replaced at most once, whatever the code decided, and within its payment
  ADD CONSTRAINT refunds_replaces_key UNIQUE (replaces_refund_id),
  ADD CONSTRAINT refunds_replaces_fkey FOREIGN KEY (replaces_refund_id, payment_id)
    REFERENCES commerce.refunds (id, payment_id);

-- As in 0055, and: the replaced refund is part of the fixed request, and a failed refund only goes
-- back to REQUESTED (it never completes in one step).
CREATE OR REPLACE FUNCTION commerce.refunds_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.replaces_refund_id IS DISTINCT FROM OLD.replaces_refund_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.refunds the request is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_identity_fixed';
  END IF;
  IF OLD.status = 'COMPLETED' THEN
    RAISE EXCEPTION 'commerce.refunds a completed refund stays completed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_completed_fixed';
  END IF;
  IF OLD.status = 'FAILED' AND NEW.status <> 'REQUESTED' THEN
    RAISE EXCEPTION 'commerce.refunds a failed refund only goes back to requested'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_failed_fixed';
  END IF;
  IF OLD.provider_reference IS NOT NULL
    AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN
    RAISE EXCEPTION 'commerce.refunds the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON TABLE commerce.refunds IS 'CONFIDENTIAL: a refund of a payment; the request is fixed and it completes once; one the provider declined may be marked failed and replaced once (no reason column: the reason is audited, OD-W6-08).';
