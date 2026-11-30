-- 0101_operations-case-queues.sql (FIX-OPS-002 Part 1)
-- owner: operations
--
-- The Operations queues, one per case kind (plan docs/implementation/FIX-OPS-002-plan.md D-3;
-- OD-W8-15 option A, adopted by the lead and reported in founder round 23; FIX-OPS-001 D-10: "no
-- queue is seeded; FIX-OPS-002 creates them"). The queue key equals the case kind of the domain's
-- closed catalogue (`domains/operations/src/domain/value-objects/catalogue.ts`); a domain test holds
-- the rows equal to it. The kinds are those OD-W8-15 A lists whose producers are merged; the payment
-- queue waits for Commerce's failure events (an expand migration then). The file number is
-- provisional: the lead renumbers it at merge (a file rename and this header line only). Expand only:
-- reference rows of an immutable table, no table, no function, no index. Only SQL valid on
-- PostgreSQL 16 and 18. ON CONFLICT DO NOTHING keeps a replay harmless (and never updates a row,
-- which the table refuses).
INSERT INTO operations.ops_queues (queue_key)
VALUES
  ('COMPLAINT_CLAIM'),
  ('CREDENTIAL'),
  ('DISPATCH'),
  ('NOTIFICATION_FAILURE'),
  ('SAFETY'),
  ('SERVICE_RECOVERY')
ON CONFLICT (queue_key) DO NOTHING;
