-- 00XX_fulfillment-assignment-end-reason.sql (FIX-FUL-008; number allotted by the lead at merge)
-- owner: marketplace-fulfillment
--
-- Why an assignment ended (FIX-FUL-008 plan D-9; founder round 17, GAP-2; OD-SVC-003-01 option N,
-- which closes a superseded work order only when Fulfillment ended its assignment through the staff
-- takeover). Migration 0041 stored no reason because nothing defined one; two paths now end an
-- assignment and each records its reason. Expand only: one nullable column, two constraints, the
-- assignment guard replaced to fix the reason once set. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. end_reason: REQUEST_CANCELLED (CancelServiceRequest), STAFF_TAKEOVER (TakeOverServiceRequest),
--    UNRECORDED (a row ended before this column existed; never written by a command). Held equal to
--    the domain's ASSIGNMENT_END_REASONS by the schema suite.
-- 2. Existing ended rows are marked UNRECORDED, not guessed: the code shows that only a cancellation
--    could end one, but nothing recorded why, and an environment's rows may have been changed by hand
--    in a proof. No row is deleted and no other column is touched.
-- 3. A reason only on an ended row (assignments_end_reason_with_end_check), one direction only for
--    this release: the code deployed before this migration ends an assignment without a reason, and
--    it keeps running between the migration and the new code's deploy (a pre-deploy window). A full
--    pairing CHECK ((ended_at IS NULL) = (end_reason IS NULL)) would make that old cancellation fail
--    with a 500 in the window. The full pairing, after a second UNRECORDED backfill of any row ended
--    in the window, is a later contract migration (FIX-FUL-008 plan, hand-off H-5).
-- 4. The guard: an ended assignment's reason is fixed, as its end instant already is.

ALTER TABLE fulfillment.assignments ADD COLUMN end_reason text;

UPDATE fulfillment.assignments
SET end_reason = 'UNRECORDED'
WHERE ended_at IS NOT NULL AND end_reason IS NULL;

ALTER TABLE fulfillment.assignments
  ADD CONSTRAINT assignments_end_reason_check
    CHECK (end_reason IS NULL OR end_reason IN ('REQUEST_CANCELLED', 'STAFF_TAKEOVER', 'UNRECORDED'));

ALTER TABLE fulfillment.assignments
  ADD CONSTRAINT assignments_end_reason_with_end_check
    CHECK (end_reason IS NULL OR ended_at IS NOT NULL);

CREATE OR REPLACE FUNCTION fulfillment.assignments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.match_candidate_id IS DISTINCT FROM OLD.match_candidate_id
    OR NEW.service_request_id IS DISTINCT FROM OLD.service_request_id
    OR NEW.technician_id IS DISTINCT FROM OLD.technician_id
    OR NEW.job_offer_id IS DISTINCT FROM OLD.job_offer_id
    OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at THEN
    RAISE EXCEPTION 'fulfillment.assignments identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'assignments_identity_fixed';
  END IF;
  IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'fulfillment.assignments an ended assignment stays ended'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'assignments_ended_fixed';
  END IF;
  IF OLD.end_reason IS NOT NULL AND NEW.end_reason IS DISTINCT FROM OLD.end_reason THEN
    RAISE EXCEPTION 'fulfillment.assignments the reason an assignment ended is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'assignments_end_reason_fixed';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON COLUMN fulfillment.assignments.end_reason IS 'INTERNAL: why the assignment ended (REQUEST_CANCELLED, STAFF_TAKEOVER, or UNRECORDED for rows ended before FIX-FUL-008); null while live.';
