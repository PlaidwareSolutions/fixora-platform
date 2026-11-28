-- 0075_risk-complaints.sql (FIX-RISK-008)
-- owner: trust-risk
--
-- The Complaint tables of the risk schema (Trust & Risk Domain Specification sections 3, 5, 6 and
-- 18; FIX-RISK-008 decisions D-1, D-2 and D-5; OD-W6-15 placeholder: only a staff actor opens a
-- complaint, and no consequence, eligibility effect or notification follows).
--
-- 1. risk.complaints: one row per complaint. The work order and its service request as plain
--    references to Service Execution records (no cross-schema foreign key); the subject kind (the
--    job, the technician on it or the contractor on it; no party id is stored); the category code and
--    the version of the policy trust-risk.complaint-categories that listed it (a same-schema foreign
--    key: the list is a policy version's value, never a constant here); the status; the opening
--    person; the operation id; a version and the timestamps. No free text, no severity, no party id,
--    no media or evidence reference. No category code is written in this file: the CHECK only bounds
--    the token grammar of the policy (an upper-case token).
-- 2. risk.complaint_transitions: one append-only row per state change, with the acting person and
--    the operation id of the change (its replay key).
--
-- The state machine is section 5's, one step at a time and never back:
--   OPEN -> TRIAGED -> INVESTIGATING -> RESOLUTION_PENDING -> RESOLVED -> CLOSED
-- A complaint is born OPEN at version 1; an update may change only status, version and updated_at,
-- by exactly one step and one version. No row of either table is ever deleted (reject_delete, as on
-- the other risk tables). Every CHECK and unique constraint is named. Trigger functions name their
-- tables schema-qualified and set no search_path (the runner's empty search_path). Only SQL valid on
-- PostgreSQL 16 and 18.

CREATE TABLE risk.complaints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  service_request_id uuid NOT NULL,
  subject_kind text NOT NULL CONSTRAINT complaints_subject_kind_check
    CHECK (subject_kind IN ('WORK_ORDER', 'TECHNICIAN', 'CONTRACTOR')),
  category_code text NOT NULL CONSTRAINT complaints_category_code_check
    CHECK (category_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  category_policy_version_id uuid NOT NULL
    CONSTRAINT complaints_category_policy_version_fkey REFERENCES risk.policy_versions (id),
  status text NOT NULL DEFAULT 'OPEN' CONSTRAINT complaints_status_check
    CHECK (status IN ('OPEN', 'TRIAGED', 'INVESTIGATING', 'RESOLUTION_PENDING', 'RESOLVED', 'CLOSED')),
  opened_by_actor_type text NOT NULL CONSTRAINT complaints_opened_by_actor_type_check
    CHECK (opened_by_actor_type IN ('user')),
  opened_by_actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CONSTRAINT complaints_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT complaints_operation_id_key UNIQUE (operation_id)
);

-- The staff read: the complaints of one work order, newest first.
CREATE INDEX complaints_work_order_idx
  ON risk.complaints (work_order_id, created_at DESC, id);

-- The category list version a complaint names (a foreign key's referencing side).
CREATE INDEX complaints_category_policy_version_idx
  ON risk.complaints (category_policy_version_id);

CREATE TABLE risk.complaint_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id uuid NOT NULL
    CONSTRAINT complaint_transitions_complaint_fkey REFERENCES risk.complaints (id),
  from_status text NOT NULL,
  to_status text NOT NULL,
  actor_type text NOT NULL CONSTRAINT complaint_transitions_actor_type_check
    CHECK (actor_type IN ('user')),
  actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  -- the five forward steps of section 5, and nothing else
  CONSTRAINT complaint_transitions_step_check CHECK (
    (from_status, to_status) IN (
      ('OPEN', 'TRIAGED'),
      ('TRIAGED', 'INVESTIGATING'),
      ('INVESTIGATING', 'RESOLUTION_PENDING'),
      ('RESOLUTION_PENDING', 'RESOLVED'),
      ('RESOLVED', 'CLOSED')
    )
  ),
  CONSTRAINT complaint_transitions_operation_id_key UNIQUE (operation_id),
  -- each step happens at most once per complaint (there is no way back)
  CONSTRAINT complaint_transitions_step_key UNIQUE (complaint_id, to_status)
);

-- Guards -------------------------------------------------------------------------------------------

-- A complaint is born OPEN, at version 1.
CREATE FUNCTION risk.guard_complaint_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'OPEN' OR NEW.version <> 1 THEN
    RAISE EXCEPTION 'risk.complaints: a complaint is born OPEN at version 1'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'complaints_born_open';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER complaints_guard_insert
  BEFORE INSERT ON risk.complaints
  FOR EACH ROW EXECUTE FUNCTION risk.guard_complaint_insert();

-- The content of a complaint is fixed once recorded; the status moves one step forward along
-- section 5 and the version by exactly one.
CREATE FUNCTION risk.guard_complaint_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.id, NEW.work_order_id, NEW.service_request_id, NEW.subject_kind, NEW.category_code,
      NEW.category_policy_version_id, NEW.opened_by_actor_type, NEW.opened_by_actor_id,
      NEW.operation_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.work_order_id, OLD.service_request_id, OLD.subject_kind, OLD.category_code,
      OLD.category_policy_version_id, OLD.opened_by_actor_type, OLD.opened_by_actor_id,
      OLD.operation_id, OLD.created_at) THEN
    RAISE EXCEPTION 'risk.complaints: the content of a complaint is fixed once recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'complaints_immutable';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (
      ('OPEN', 'TRIAGED'),
      ('TRIAGED', 'INVESTIGATING'),
      ('INVESTIGATING', 'RESOLUTION_PENDING'),
      ('RESOLUTION_PENDING', 'RESOLVED'),
      ('RESOLVED', 'CLOSED')
    ) THEN
    RAISE EXCEPTION 'risk.complaints: a complaint moves one step forward along its state machine'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'complaints_transition';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'risk.complaints: each change raises the version by one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'complaints_version_step';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER complaints_guard_update
  BEFORE UPDATE ON risk.complaints
  FOR EACH ROW EXECUTE FUNCTION risk.guard_complaint_update();

CREATE TRIGGER complaints_reject_delete
  BEFORE DELETE ON risk.complaints
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER complaints_reject_truncate
  BEFORE TRUNCATE ON risk.complaints
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

-- A step row records the step the complaint row has just made (review MINOR-3): the command updates
-- the complaint first, then inserts the step, so the complaint's current status must equal the step's
-- target. A step row for another state, or for no complaint, is refused.
CREATE FUNCTION risk.guard_complaint_transition_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  current_status text;
BEGIN
  SELECT c.status INTO current_status FROM risk.complaints AS c WHERE c.id = NEW.complaint_id;
  IF current_status IS DISTINCT FROM NEW.to_status THEN
    RAISE EXCEPTION 'risk.complaint_transitions: a step row records the step its complaint has just made'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'complaint_transitions_matches_complaint';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER complaint_transitions_guard_insert
  BEFORE INSERT ON risk.complaint_transitions
  FOR EACH ROW EXECUTE FUNCTION risk.guard_complaint_transition_insert();

-- A transition row is a record of what happened: it never changes and is never deleted.
CREATE TRIGGER complaint_transitions_reject_update
  BEFORE UPDATE ON risk.complaint_transitions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER complaint_transitions_reject_delete
  BEFORE DELETE ON risk.complaint_transitions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER complaint_transitions_reject_truncate
  BEFORE TRUNCATE ON risk.complaint_transitions
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.complaints IS 'CONFIDENTIAL. Complaints (Trust & Risk specification sections 3, 5 and 18; OD-W6-15 placeholder): a complaint about a job, the technician on it or the contractor on it, opened by a person from the approved category list of the policy trust-risk.complaint-categories. References to the work order and its service request, the subject kind, the category code and the policy version that listed it, the status and the opener; no free text, no severity, no party id. Content never changes, the status moves one step forward, rows are never deleted; retention class risk-complaint is deferred (OD-RISK-008-03).';

COMMENT ON TABLE risk.complaint_transitions IS 'CONFIDENTIAL. The state changes of risk.complaints (FIX-RISK-008 D-2): the step, the acting person and the operation id of the change; append-only, never deleted; retention class risk-complaint-transition is deferred (OD-RISK-008-03).';
