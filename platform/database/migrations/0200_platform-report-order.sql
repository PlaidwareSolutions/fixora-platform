-- 0200_platform-report-order.sql (FIX-PROD-006; G-PROD-006-5)
-- owner: platform
--
-- Whether a report of the payment provider was accepted after a request began, by the counter of `0194` and not by
-- two times of the database (the rule of G-COM-005-39).
--
-- A request takes its number when it is claimed, and the claim is committed before the provider is asked. A
-- report takes its number after that, when its receipt is written. So the report of a request always has the
-- higher number, whatever else is under way and in whatever order the transactions commit.
--
-- Rows that are there get no number. On the requests the column comes first and its default after that, as in `0194`;
-- the default also numbers what an instance of the version before this file writes. `idempotency_records` is
-- written by every API write: its column has no default and no index, and only the receipt of a payment report writes it.
-- Expand only: nullable columns, no row is changed. Only SQL valid on PostgreSQL 16 and 18.

-- The receipts first, as an incoming report uses the two tables; the other order could end in a deadlock.
ALTER TABLE platform.idempotency_records ADD COLUMN accepted_no bigint;

ALTER TABLE platform.payment_provider_calls ADD COLUMN claimed_no bigint;
ALTER TABLE platform.payment_provider_calls
  ALTER COLUMN claimed_no SET DEFAULT nextval('platform.event_order_seq');

COMMENT ON COLUMN platform.payment_provider_calls.claimed_no IS 'INTERNAL: the order in which the request was first claimed (platform.event_order_seq); null for a request from before the column.';
COMMENT ON COLUMN platform.idempotency_records.accepted_no IS 'INTERNAL: the order in which a payment report was accepted (platform.event_order_seq); null for every other row.';
