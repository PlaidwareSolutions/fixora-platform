-- 0144_operations-campaign-queue.sql (FIX-GROW-006)
-- owner: operations
--
-- The Operations campaign queue (plan docs/implementation/FIX-GROW-006-plan.md D-5; OD-W8-15 option
-- A, adopted by the lead and reported in founder round 23: one queue per case kind "as producers
-- exist"; OD-W9-24 A: a failed campaign run reaches a person through Operations). Growth's run
-- failure event (CAMPAIGN_RUN_FAILED) is now published, so the CAMPAIGN kind and its queue arrive.
-- The queue key equals the case kind of the domain's closed catalogue
-- (`domains/operations/src/domain/value-objects/catalogue.ts`); a domain test holds the seeded rows
-- equal to it. The file number is provisional: renumbered at merge if another change takes it (a
-- file rename and this header line only). Expand only: one reference row of an immutable table, no
-- table, no function, no index. Only SQL valid on PostgreSQL 16 and 18. ON CONFLICT DO NOTHING keeps
-- a replay harmless (and never updates a row, which the table refuses).
INSERT INTO operations.ops_queues (queue_key)
VALUES
  ('CAMPAIGN')
ON CONFLICT (queue_key) DO NOTHING;
