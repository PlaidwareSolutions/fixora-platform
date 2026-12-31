-- 0204_commerce-refund-order.sql (FIX-COM-005; G-COM-005-49)
-- owner: commerce
--
-- The numbers of `platform.event_order_seq` (`0194`) on what is compared to work out what is still owed for the refunds
-- of a payment: when a refund was asked for, when it ended, and when two people confirmed that money was given back
-- another way. When a record was taken back has its number since `0195`.
-- Expand only: nullable columns, no row is changed. A row without a number has only its time, and the code places it.
-- Only SQL valid on PostgreSQL 16 and 18.

-- Each table is locked by its first statement here, in the order in which the version that still runs takes them for an
-- answer or a report: it locks its request, then its item, then reads the refunds. Then neither waits for the other in
-- a circle. A new refund reads the refunds before it writes its request, so it still can. PostgreSQL then ends one of
-- the two, nothing of it is written, and a migration that failed is simply run again.

-- The numbers say what came first (since 0195 for requests and items). A clock that was set back gives an end an earlier
-- time than its beginning, and that must not refuse what happened to a refund: one that is paid or declined ends its
-- request, and most steps close an item. What stays: ended exactly when the status says so, and at a finite time. A
-- request about anything else is checked as before; the items do not say what they are about in one column, so theirs
-- is the same for all
ALTER TABLE commerce.provider_call_intents
  DROP CONSTRAINT provider_call_intents_resolution_shape_check,
  ADD CONSTRAINT provider_call_intents_resolution_shape_check CHECK (
    (resolution IS NULL) = (resolved_at IS NULL)
    AND (resolved_at IS NULL
      OR (isfinite(resolved_at) AND (provider_operation = 'refund' OR resolved_at >= asked_at)))
    AND (resolution IS DISTINCT FROM 'RECONCILIATION' OR reconciliation_item_id IS NOT NULL)
  );
ALTER TABLE commerce.reconciliation_items
  DROP CONSTRAINT reconciliation_items_resolution_check,
  ADD CONSTRAINT reconciliation_items_resolution_check
    CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL)
      AND (resolved_at IS NULL) = (resolved_by_user_id IS NULL)
      AND (resolved_at IS NULL OR isfinite(resolved_at)));

-- every column is added before it gets its default, so that no existing row is numbered
ALTER TABLE commerce.refunds ADD COLUMN requested_no bigint;
-- empty while the refund is asked for and has not ended
ALTER TABLE commerce.refunds ADD COLUMN ended_no bigint;
ALTER TABLE commerce.refunds
  ALTER COLUMN requested_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.refund_outside_decisions ADD COLUMN decided_no bigint;
ALTER TABLE commerce.refund_outside_decisions
  ALTER COLUMN decided_no SET DEFAULT nextval('platform.event_order_seq');

-- A trigger numbers the end whichever version writes it, so nothing that the version before this file ends during a
-- deploy stays without a number. One that the code gives is not taken
CREATE FUNCTION commerce.number_refund_end() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'REQUESTED' THEN
    NEW.ended_no := NULL;
  ELSIF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.ended_no := nextval('platform.event_order_seq');
  ELSE
    NEW.ended_no := OLD.ended_no;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER refunds_number_end
  BEFORE INSERT OR UPDATE ON commerce.refunds
  FOR EACH ROW EXECUTE FUNCTION commerce.number_refund_end();

-- The same for a refund and for the records that take one back
ALTER TABLE commerce.refunds
  DROP CONSTRAINT refunds_completion_check,
  ADD CONSTRAINT refunds_completion_check
    CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)
      AND (completed_at IS NULL OR isfinite(completed_at))),
  DROP CONSTRAINT refunds_failure_check,
  ADD CONSTRAINT refunds_failure_check
    CHECK ((status = 'FAILED') = (failed_at IS NOT NULL)
      AND (failed_at IS NULL OR isfinite(failed_at))),
  ADD CONSTRAINT refunds_order_check CHECK (ended_no > requested_no);
ALTER TABLE commerce.refund_take_backs
  DROP CONSTRAINT refund_take_backs_order_check,
  ADD CONSTRAINT refund_take_backs_order_check
    CHECK (isfinite(taken_back_at) AND isfinite(completed_at));
ALTER TABLE commerce.found_refund_take_backs
  DROP CONSTRAINT found_refund_take_backs_order_check,
  ADD CONSTRAINT found_refund_take_backs_order_check
    CHECK (isfinite(taken_back_at) AND isfinite(completed_at));
-- As in 0193, and: the number of the request is fixed with it.
CREATE OR REPLACE FUNCTION commerce.refunds_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.requested_no IS DISTINCT FROM OLD.requested_no
    OR NEW.replaces_refund_id IS DISTINCT FROM OLD.replaces_refund_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.refunds the request is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_identity_fixed';
  END IF;
  IF OLD.status = 'COMPLETED' AND NOT (
    (NEW.status = 'REQUESTED' AND EXISTS (
      SELECT 1 FROM commerce.refund_take_backs t
       WHERE t.refund_id = OLD.id AND t.completed_at = OLD.completed_at))
    OR (NEW.status = 'FAILED' AND EXISTS (
      SELECT 1 FROM commerce.found_refund_take_backs t
       WHERE t.refund_id = OLD.id AND t.completed_at = OLD.completed_at
         AND t.taken_back_at = NEW.failed_at))
  ) THEN
    RAISE EXCEPTION 'commerce.refunds a completed refund stays completed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_completed_fixed';
  END IF;
  IF OLD.status = 'FAILED' AND (NEW.status <> 'REQUESTED' OR EXISTS (
    SELECT 1 FROM commerce.found_refund_take_backs t WHERE t.refund_id = OLD.id
  )) THEN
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
