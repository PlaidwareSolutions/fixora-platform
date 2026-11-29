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
-- Fails safely: if two ACTIVE manual blocks already share a subject the migration stops with an
-- explicit error before any change (none should exist: no route created a manual block before
-- FIX-RISK-014), and nothing is altered; a person resolves them through the override first.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM risk.eligibility_blocks
    WHERE status = 'ACTIVE' AND reason_code = 'MANUAL_STAFF_BLOCK'
    GROUP BY subject_type, subject_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'risk.eligibility_blocks holds more than one ACTIVE MANUAL_STAFF_BLOCK for a subject; clear the extra blocks through the override before applying 0101';
  END IF;
END
$$;

CREATE UNIQUE INDEX eligibility_blocks_active_manual_key
  ON risk.eligibility_blocks (subject_type, subject_id)
  WHERE status = 'ACTIVE' AND reason_code = 'MANUAL_STAFF_BLOCK';
