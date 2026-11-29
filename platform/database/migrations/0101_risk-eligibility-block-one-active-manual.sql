-- 0101_risk-eligibility-block-one-active-manual.sql (FIX-RISK-014)
-- owner: trust-risk
--
-- One ACTIVE manual staff block per subject (FIX-RISK-014 review item 2, lead-adopted product
-- mechanics): a person's block on a technician or contractor stands until it is cleared through the
-- governed override, so a second staff create on the same subject is refused. The database enforces
-- it, not a read before the write: two simultaneous creates cannot both succeed. CreateEligibilityBlock
-- maps the violation to ELIGIBILITY_BLOCK_ALREADY_ACTIVE (409) and writes nothing; a retry of the
-- same operation id is still a replay (the operation id key is checked first). A cleared block does
-- not count, so a subject may be blocked again after an override. Credential blocks are unchanged
-- (eligibility_blocks_active_cause_key of 0034). Expand only: one partial unique index, no column, no
-- data change. Only SQL valid on PostgreSQL 16 and 18.
--
-- Fails safely: if two ACTIVE manual blocks already share a subject, building the unique index
-- fails with a unique violation and the runner rolls the migration back, so nothing is altered (none
-- should exist: no route created a manual block before FIX-RISK-014); a person then clears the extra
-- blocks through the override and the migration is applied again. The database migration tests build
-- the index over such a pair to show it.
CREATE UNIQUE INDEX eligibility_blocks_active_manual_key
  ON risk.eligibility_blocks (subject_type, subject_id)
  WHERE status = 'ACTIVE' AND reason_code = 'MANUAL_STAFF_BLOCK';
