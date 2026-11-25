-- 00XX_fulfillment-assignment-end-on-completion.sql (FIX-SVC-004)
-- owner: marketplace-fulfillment
--
-- The assignment ends when the technician completes the work (FIX-SVC-004 plan D-10; founder round
-- 17, OD-W5-11 option A: "the assignment ends at technician completion and technician access to
-- customer data ends with it"; outline G-9). Fulfillment's consumer of Service Execution's
-- WORK_COMPLETED event ends the work order's live assignment through its own endAssignment operation
-- and records why: a third recordable end reason, WORK_COMPLETED. Expand only: the one CHECK of the
-- end-reason migration (FIX-FUL-008) is replaced by the same list plus the new value. No row is
-- touched, no column added, nothing deleted; the guard that fixes a reason once set is unchanged.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Held equal to the domain's ASSIGNMENT_END_REASONS by the Fulfillment schema suite.

ALTER TABLE fulfillment.assignments DROP CONSTRAINT assignments_end_reason_check;

ALTER TABLE fulfillment.assignments
  ADD CONSTRAINT assignments_end_reason_check
    CHECK (end_reason IS NULL OR end_reason IN ('REQUEST_CANCELLED', 'STAFF_TAKEOVER', 'WORK_COMPLETED', 'UNRECORDED'));

COMMENT ON COLUMN fulfillment.assignments.end_reason IS 'INTERNAL: why the assignment ended (REQUEST_CANCELLED, STAFF_TAKEOVER, WORK_COMPLETED, or UNRECORDED for rows ended before FIX-FUL-008); null while live.';
