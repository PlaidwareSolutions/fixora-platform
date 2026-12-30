-- 0193_commerce-event-order.sql (FIX-COM-005; G-COM-005-39)
-- owner: commerce
--
-- The numbers of `platform.event_order_seq` (the file before this one, which says how they work) on what Commerce
-- compares: a provider's reports, the checks that staff ask for, their confirmations, the requests and the items.
-- Between the two files only saved answers are numbered, and an answer is compared with the start of a check,
-- which only code of the version after both files numbers; without a number it is the older one, so the answer
-- counts. Expand only: nullable columns, no row is changed. Only SQL valid on PostgreSQL 16 and 18.

-- the start of a check is written by the code, which takes the number before it asks the provider
ALTER TABLE commerce.not_taken_reads ADD COLUMN started_no bigint;
ALTER TABLE commerce.dispute_checks ADD COLUMN started_no bigint;
ALTER TABLE commerce.refund_checks ADD COLUMN started_no bigint;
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
ALTER TABLE commerce.refund_checks ADD COLUMN kept_no bigint;
ALTER TABLE commerce.refund_checks
  ALTER COLUMN kept_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.not_taken_confirmations ADD COLUMN confirmed_no bigint;
ALTER TABLE commerce.not_taken_confirmations
  ALTER COLUMN confirmed_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE commerce.refund_take_backs ADD COLUMN confirmed_no bigint;
ALTER TABLE commerce.refund_take_backs
  ALTER COLUMN confirmed_no SET DEFAULT nextval('platform.event_order_seq');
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
