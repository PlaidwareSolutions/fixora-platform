-- 0057_service-rejection-path-and-completion-decision.sql (FIX-SVC-002 review M3 and M4)
-- owner: service-execution
--
-- Expand only, in the service schema; nothing is dropped or rewritten. Only SQL valid on
-- PostgreSQL 16 and 18. The file number is provisional: the lead renumbers it at merge (a file
-- rename and this header line only; no other statement names the number).
--
-- 1. service.rejection_path_choices (OD-W5-06 option A, decided in round 17): after the homeowner
--    rejects a scope change, the work order's technician records the path (RESUME on the last
--    authorised scope, or CANCEL) and a person confirms it; the confirming person and instant are
--    written once on the same row, in the transaction that takes the work order from
--    CUSTOMER_REJECTED to IN_PROGRESS or CANCELLED. One choice per rejected scope change (a later
--    change has its own). The chooser is held equal to the work order's technician and the change
--    to the same work order by composite keys. No row is ever deleted (OD-W5-11); identity, choice
--    and choice time are fixed after insert, and the confirmation is written once.
-- 2. service.technician_completions.policy_decision_id (ADR-0010 PE-22; specification section 14):
--    the Trust & Risk decision of the completion evidence policy (service.completion-evidence) that
--    allowed this completion, by reference (a bare id: no cross-schema key). Nullable because the
--    table may hold rows from before the policy existed; the CompleteWork command always writes it.
-- 3. A unique key on service.scope_changes (id, work_order_id), so a choice can name a change of
--    its own work order by a composite foreign key.

ALTER TABLE service.scope_changes
  ADD CONSTRAINT scope_changes_id_work_order_key UNIQUE (id, work_order_id);

CREATE TABLE service.rejection_path_choices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  scope_change_id uuid NOT NULL,
  choice text NOT NULL CONSTRAINT rejection_path_choices_choice_check
    CHECK (choice IN ('RESUME', 'CANCEL')),
  chosen_by_technician_id uuid NOT NULL,
  chosen_at timestamptz NOT NULL CONSTRAINT rejection_path_choices_chosen_at_check
    CHECK (isfinite(chosen_at)),
  -- Customer & Identity user who confirmed the path, by reference
  confirmed_by_user_id uuid,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- one choice per rejected scope change
  CONSTRAINT rejection_path_choices_scope_change_key UNIQUE (scope_change_id),
  CONSTRAINT rejection_path_choices_id_work_order_key UNIQUE (id, work_order_id),
  CONSTRAINT rejection_path_choices_confirmation_check
    CHECK ((confirmed_by_user_id IS NULL) = (confirmed_at IS NULL)),
  CONSTRAINT rejection_path_choices_confirmed_at_check
    CHECK (confirmed_at IS NULL OR (isfinite(confirmed_at) AND confirmed_at >= chosen_at)),
  CONSTRAINT rejection_path_choices_work_order_technician_fkey
    FOREIGN KEY (work_order_id, chosen_by_technician_id)
    REFERENCES service.work_orders (id, technician_id),
  CONSTRAINT rejection_path_choices_scope_change_fkey FOREIGN KEY (scope_change_id, work_order_id)
    REFERENCES service.scope_changes (id, work_order_id)
);

CREATE INDEX rejection_path_choices_work_order_idx
  ON service.rejection_path_choices (work_order_id, chosen_at);

COMMENT ON TABLE service.rejection_path_choices IS 'INTERNAL: the technician''s recorded path after a rejected scope change and the person who confirmed it (OD-W5-06; ids, a closed code and instants; never deleted).';
COMMENT ON COLUMN service.rejection_path_choices.confirmed_by_user_id IS 'CONFIDENTIAL: the person who confirmed the path; never logged.';

-- identity, choice and choice time fixed; the confirmation written once, never cleared
CREATE FUNCTION service.rejection_path_choices_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.work_order_id IS DISTINCT FROM OLD.work_order_id
    OR NEW.scope_change_id IS DISTINCT FROM OLD.scope_change_id
    OR NEW.choice IS DISTINCT FROM OLD.choice
    OR NEW.chosen_by_technician_id IS DISTINCT FROM OLD.chosen_by_technician_id
    OR NEW.chosen_at IS DISTINCT FROM OLD.chosen_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'service.rejection_path_choices: a recorded choice is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rejection_path_choices_fixed';
  END IF;
  IF OLD.confirmed_at IS NOT NULL
    AND (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
      OR NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id) THEN
    RAISE EXCEPTION 'service.rejection_path_choices: a confirmation is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'rejection_path_choices_confirmation_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rejection_path_choices_guard
  BEFORE UPDATE ON service.rejection_path_choices
  FOR EACH ROW EXECUTE FUNCTION service.rejection_path_choices_guard();
CREATE TRIGGER rejection_path_choices_no_delete
  BEFORE DELETE ON service.rejection_path_choices
  FOR EACH ROW EXECUTE FUNCTION service.reject_delete();
CREATE TRIGGER rejection_path_choices_no_truncate
  BEFORE TRUNCATE ON service.rejection_path_choices
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_delete();

ALTER TABLE service.technician_completions ADD COLUMN policy_decision_id uuid;

COMMENT ON COLUMN service.technician_completions.policy_decision_id IS 'INTERNAL: the Trust & Risk decision id of the completion evidence policy that allowed the completion (by reference).';
