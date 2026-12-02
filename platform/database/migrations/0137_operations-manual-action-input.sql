-- 0137_operations-manual-action-input.sql (FIX-OPS-006)
-- owner: operations
--
-- The recorded input of a manual action (plan docs/implementation/FIX-OPS-006-plan.md D-1, D-2;
-- gap G-OPS-002-4, option A): what the owning command is sent beyond the record, the person and
-- the reason, fixed at the proposal so the authorizer approves exactly what will run. The file
-- number is provisional: the lead renumbers it at merge (a file rename and this header line only).
-- Expand only: one column with a default, one replaced guard function. Only SQL valid on
-- PostgreSQL 16 and 18.
--
-- 1. operations.manual_actions.recorded_input: a JSON object, `{}` for a kind that takes no input
--    and for every row written before this migration. The closed shape of each kind is the
--    application's (the kind's declaration); the table holds the object and bounds its size.
-- 2. operations.manual_actions_guard(): the column joins the identity columns, so no update can
--    change what was proposed.
ALTER TABLE operations.manual_actions
  ADD COLUMN recorded_input jsonb NOT NULL DEFAULT '{}'::jsonb
    CONSTRAINT manual_actions_recorded_input_check
      CHECK (jsonb_typeof(recorded_input) = 'object' AND octet_length(recorded_input::text) <= 2048);

CREATE OR REPLACE FUNCTION operations.manual_actions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.ops_case_id IS DISTINCT FROM OLD.ops_case_id
    OR NEW.action_kind IS DISTINCT FROM OLD.action_kind
    OR NEW.target_type IS DISTINCT FROM OLD.target_type
    OR NEW.target_id IS DISTINCT FROM OLD.target_id
    OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
    OR NEW.recorded_input IS DISTINCT FROM OLD.recorded_input
    OR NEW.proposed_by_user_id IS DISTINCT FROM OLD.proposed_by_user_id
    OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'operations.manual_actions identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'manual_actions_identity_fixed';
  END IF;
  IF (OLD.authorized_by_user_id IS NOT NULL
      AND NEW.authorized_by_user_id IS DISTINCT FROM OLD.authorized_by_user_id)
    OR (OLD.authorized_at IS NOT NULL AND NEW.authorized_at IS DISTINCT FROM OLD.authorized_at)
    OR (OLD.execution_operation_id IS NOT NULL
      AND NEW.execution_operation_id IS DISTINCT FROM OLD.execution_operation_id)
    OR (OLD.execution_started_at IS NOT NULL
      AND NEW.execution_started_at IS DISTINCT FROM OLD.execution_started_at)
    OR (OLD.outcome_code IS NOT NULL AND NEW.outcome_code IS DISTINCT FROM OLD.outcome_code)
    OR (OLD.finished_at IS NOT NULL AND (NEW.finished_at IS DISTINCT FROM OLD.finished_at
      OR NEW.state IS DISTINCT FROM OLD.state
      OR NEW.outcome_code IS DISTINCT FROM OLD.outcome_code)) THEN
    RAISE EXCEPTION 'operations.manual_actions steps are written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'manual_actions_steps_fixed';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON COLUMN operations.manual_actions.recorded_input IS 'CONFIDENTIAL: what the owning command is sent beyond the record and the reason (identifiers and versions of records in their owning domains); fixed at the proposal; never logged.';
