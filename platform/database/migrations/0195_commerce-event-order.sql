-- 0195_commerce-event-order.sql (FIX-COM-005; G-COM-005-39)
-- owner: commerce
--
-- The numbers of `platform.event_order_seq` (the file before this one, which says how they work) on what Commerce
-- compares: a provider's reports, the checks that staff ask for, their confirmations, the requests and the items.
-- Between the two files only saved answers are numbered, and an answer is compared with the start of a check,
-- which only code of the version after both files numbers; without a number it is the older one, so the answer
-- counts. Expand only: nullable columns, no row is changed. Only SQL valid on PostgreSQL 16 and 18.

-- every table of this file is locked first, in the order in which the version that still runs takes them: a report
-- locks its request, then opens an item, then writes its fact. So neither waits for the other in a circle
LOCK TABLE
  commerce.provider_call_intents,
  commerce.reconciliation_items,
  commerce.provider_event_facts,
  commerce.not_taken_reads,
  commerce.not_taken_confirmations,
  commerce.dispute_checks,
  commerce.payout_outcome_reviews,
  commerce.false_charge_reviews,
  commerce.refund_checks,
  commerce.refund_take_backs,
  commerce.found_refund_records
  IN ACCESS EXCLUSIVE MODE;

-- the start of a check is written by the code, which takes the number before it asks the provider
ALTER TABLE commerce.not_taken_reads ADD COLUMN started_no bigint;
ALTER TABLE commerce.dispute_checks ADD COLUMN started_no bigint;
ALTER TABLE commerce.refund_checks ADD COLUMN started_no bigint;
ALTER TABLE commerce.payout_outcome_reviews ADD COLUMN started_no bigint;
-- the start of the read that two people confirmed
ALTER TABLE commerce.false_charge_reviews ADD COLUMN read_no bigint;
ALTER TABLE commerce.refund_take_backs ADD COLUMN read_no bigint;

-- everything else is numbered when it is written; first the column, so that no existing row is numbered
ALTER TABLE commerce.provider_event_facts ADD COLUMN stored_no bigint;
ALTER TABLE commerce.provider_event_facts
  ALTER COLUMN stored_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.not_taken_reads ADD COLUMN kept_no bigint;
ALTER TABLE commerce.not_taken_reads
  ALTER COLUMN kept_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.dispute_checks ADD COLUMN kept_no bigint;
ALTER TABLE commerce.dispute_checks
  ALTER COLUMN kept_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.payout_outcome_reviews ADD COLUMN kept_no bigint;
ALTER TABLE commerce.payout_outcome_reviews
  ALTER COLUMN kept_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.refund_checks ADD COLUMN kept_no bigint;
ALTER TABLE commerce.refund_checks
  ALTER COLUMN kept_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.not_taken_confirmations ADD COLUMN confirmed_no bigint;
ALTER TABLE commerce.not_taken_confirmations
  ALTER COLUMN confirmed_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.refund_take_backs ADD COLUMN confirmed_no bigint;
ALTER TABLE commerce.refund_take_backs
  ALTER COLUMN confirmed_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.found_refund_records ADD COLUMN recorded_no bigint;
ALTER TABLE commerce.found_refund_records
  ALTER COLUMN recorded_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.provider_call_intents ADD COLUMN asked_no bigint;
ALTER TABLE commerce.provider_call_intents
  ALTER COLUMN asked_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.reconciliation_items ADD COLUMN opened_no bigint;
ALTER TABLE commerce.reconciliation_items
  ALTER COLUMN opened_no SET DEFAULT nextval('platform.event_order_seq');
-- the last change of a request; the number follows `updated_at`
ALTER TABLE commerce.provider_call_intents ADD COLUMN changed_no bigint;
ALTER TABLE commerce.provider_call_intents
  ALTER COLUMN changed_no SET DEFAULT nextval('platform.event_order_seq');
-- empty while the item is open
ALTER TABLE commerce.reconciliation_items ADD COLUMN closed_no bigint;

-- an UPDATE takes no default. A trigger numbers it whichever version writes, so nothing that the version before this
-- file closes during a deploy stays without a number
CREATE FUNCTION commerce.number_request_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.changed_no := nextval('platform.event_order_seq');
  RETURN NEW;
END;
$$;
CREATE TRIGGER provider_call_intents_number_change
  BEFORE UPDATE ON commerce.provider_call_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.number_request_change();

CREATE FUNCTION commerce.number_item_closing() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.closed_no := nextval('platform.event_order_seq');
  RETURN NEW;
END;
$$;
CREATE TRIGGER reconciliation_items_number_closing
  BEFORE UPDATE ON commerce.reconciliation_items
  FOR EACH ROW WHEN (OLD.status <> 'RESOLVED' AND NEW.status = 'RESOLVED')
  EXECUTE FUNCTION commerce.number_item_closing();

-- the function of migration `0174`, but for which check is newer: by its order (`checkPlaceSql` in the code)
CREATE OR REPLACE FUNCTION commerce.payouts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.payee_amount_id IS DISTINCT FROM OLD.payee_amount_id
    OR NEW.processing_fee_id IS DISTINCT FROM OLD.processing_fee_id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.payment_capture_id IS DISTINCT FROM OLD.payment_capture_id
    OR NEW.payee_share_minor IS DISTINCT FROM OLD.payee_share_minor
    OR NEW.processing_fee_minor IS DISTINCT FROM OLD.processing_fee_minor
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.payee_organization_id IS DISTINCT FROM OLD.payee_organization_id
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.provider IS DISTINCT FROM OLD.provider
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payouts identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_identity_fixed';
  END IF;
  IF OLD.state = 'FAILED' AND NEW.state = 'PAID' AND NOT EXISTS (
    SELECT 1 FROM commerce.payout_outcome_reviews review
     WHERE review.payout_id = NEW.id
       AND review.confirmed_at IS NOT NULL
       AND review.paid_reference = NEW.provider_payout_reference
       AND NOT EXISTS (
         SELECT 1 FROM commerce.payout_outcome_reviews newer
          WHERE newer.payout_id = NEW.id
            AND newer.confirmed_at IS NOT NULL
            -- also one of the same moment that found something else
            AND coalesce(newer.started_no, newer.kept_no,
                  (extract(epoch FROM newer.read_at) * 1000000)::bigint - 4000000000000000)
              >= coalesce(review.started_no, review.kept_no,
                  (extract(epoch FROM review.read_at) * 1000000)::bigint - 4000000000000000)
            AND newer.paid_reference IS DISTINCT FROM review.paid_reference
       )
  ) THEN
    RAISE EXCEPTION 'commerce.payouts a failed payout is paid only as two people found it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_paid_after_failed_fixed';
  END IF;
  IF OLD.provider_payout_reference IS NOT NULL
    AND NEW.provider_payout_reference IS DISTINCT FROM OLD.provider_payout_reference
    AND NOT (
      OLD.state = 'FAILED'
      AND NEW.state = 'RELEASE_PENDING'
      AND NEW.provider_payout_reference IS NULL
    )
    -- checked above
    AND NOT (OLD.state = 'FAILED' AND NEW.state = 'PAID') THEN
    RAISE EXCEPTION 'commerce.payouts the provider reference is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payouts_provider_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;
