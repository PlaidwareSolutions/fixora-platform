-- 0138_operations-payment-queue.sql (FIX-OPS-004 Part B)
-- owner: operations
--
-- The Operations payment queue (plan docs/implementation/FIX-OPS-004-plan.md D-22; OD-W8-15 option A,
-- adopted by the lead and reported in founder round 23: one queue per case kind "as producers
-- exist"). Commerce's failure events (PAYMENT_CAPTURE_FAILED, PAYOUT_FAILED) are now published, so
-- the PAYMENT kind and its queue arrive, as migration 0101 foresaw ("the payment queue waits for
-- Commerce's failure events (an expand migration then)"). The queue key equals the case kind of the
-- domain's closed catalogue (`domains/operations/src/domain/value-objects/catalogue.ts`); a domain
-- test holds the seeded rows equal to it. The file number is provisional: renumbered at merge if
-- another change takes it (a file rename and this header line only). Expand only: one reference row
-- of an immutable table, no table, no function, no index. Only SQL valid on PostgreSQL 16 and 18.
-- ON CONFLICT DO NOTHING keeps a replay harmless (and never updates a row, which the table refuses).
INSERT INTO operations.ops_queues (queue_key)
VALUES
  ('PAYMENT')
ON CONFLICT (queue_key) DO NOTHING;
