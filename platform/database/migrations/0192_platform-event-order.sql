-- 0192_platform-event-order.sql (FIX-COM-005; G-COM-005-39)
-- owner: platform
--
-- The order in which a provider's reports, its answers and the checks that people ask for became known, by one
-- counter instead of the database's clock. A clock can be set back; then a check that began before a report
-- could look newer than it. Every row keeps its time as well, for display and for time windows. The tables of
-- Commerce follow in the next file.
--
-- The number is taken where the time was taken before, and not at the commit: what matters is whether the
-- provider was asked after its report had arrived. Two transactions may commit in the other order.
--
-- Existing rows get no number. A column is added first and given its default after that, in one transaction that
-- holds the table's lock, so a row without a number was written before every row of its table that has one.
-- An instance of the version before this file writes no number for the START of a check. Such a check proves
-- nothing and is asked for again. The number of its keeping still says that an earlier check may be over.
--
-- CACHE 1: a session that took several numbers ahead would hand out old ones later. A gap means nothing.
-- A restore, also to a point in time, brings the counter back together with the rows; it is never behind them.
-- Expand only: nullable columns, no row is changed. Only SQL valid on PostgreSQL 16 and 18.

CREATE SEQUENCE platform.event_order_seq AS bigint START WITH 1 INCREMENT BY 1 NO CYCLE CACHE 1;

COMMENT ON SEQUENCE platform.event_order_seq IS 'INTERNAL: the order of provider reports, answers and checks, whatever the clock says (G-COM-005-39). It counts across payments and says nothing about one.';

-- the start of a check is written by the code, which takes the number before it asks the provider
ALTER TABLE platform.payment_closed_call_reads ADD COLUMN started_no bigint;
ALTER TABLE platform.payment_payout_reads ADD COLUMN started_no bigint;

-- when its answer was kept: a check that the version before this file makes during a deploy has only this number. It
-- may end or contradict an earlier check, and proves nothing itself
ALTER TABLE platform.payment_closed_call_reads ADD COLUMN kept_no bigint;
ALTER TABLE platform.payment_closed_call_reads
  ALTER COLUMN kept_no SET DEFAULT nextval('platform.event_order_seq');
ALTER TABLE platform.payment_payout_reads ADD COLUMN kept_no bigint;
ALTER TABLE platform.payment_payout_reads
  ALTER COLUMN kept_no SET DEFAULT nextval('platform.event_order_seq');

-- an answer is numbered when it is saved; first the column, so that no existing row is numbered
ALTER TABLE platform.payment_call_answers ADD COLUMN saved_no bigint;
ALTER TABLE platform.payment_call_answers
  ALTER COLUMN saved_no SET DEFAULT nextval('platform.event_order_seq');
