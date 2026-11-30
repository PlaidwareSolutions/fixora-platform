-- 0095_operations-foundation.sql (FIX-OPS-001; numbered by the lead at merge, 2026-11-28)
-- owner: operations
--
-- The Operations entities, in the operations schema (Operations Domain Specification sections 3 to
-- 6, 12, 13 and 18; Data Architecture sections 5 to 10, 13 and 22; FIX-OPS-001 decisions D-1 to
-- D-24). Written only by the domain's repositories through the caller's Transaction. The aggregates
-- are: the case with its assignments, escalations and internal notes; the manual action; the queue;
-- the runbook reference; and the SLA. The case and manual-action states are constrained text with
-- the values of specification section 5; the legal moves between them are FIX-OPS-003's: no
-- state-machine trigger exists here. The manual action's steps are held coherent (an execution needs
-- an authorization; each step is written once) because no update may remove an earlier step.
--
-- Operations owns the human case, not the underlying business entity (invariant 1): a case's subject,
-- a manual action's target and every staff user are bare identifiers of other domains with no
-- foreign key and no cross-schema name (Data Architecture section 10; ADR-0011), and no column copies
-- another domain's state. Queue assignment grants nothing (invariant 5): no role, permission or scope
-- column exists (ADR-0012 R8).
--
-- What is deliberately not here (founder round 23, 2026-11-27). No SLA target (OD-W8-05 option B, age
-- only): operations.slas refuses every row until the FD-15 values are named. No seeded queue (OD-W8-15:
-- FIX-OPS-002 creates the queues as the case kinds are named). No closed list of case kinds, subject
-- types, manual-action kinds or reason codes (OD-W8-14, OD-W8-17: FIX-OPS-002 and FIX-OPS-004). No
-- second-person rule in the schema (OD-W8-04 depends on the kind: FIX-OPS-003). No money column
-- (OD-W6-08 unchanged). No address, email, phone or contact (OD-W8-06). No search index on note text
-- (OD-W8-06, OD-W8-07). No idempotency table (FIX-API-003 stores HTTP keys; consumers use consumeOnce).
-- No retention period (OD-W8-12).
--
-- Nothing is deleted. No row of any table may be deleted while OD-W8-12 (retention of operations
-- records, founder with counsel) is open: the records are kept under deferred retention classes.
-- Account erasure (ADR-0017) is a separate path whose Operations participant no row owns yet
-- (G-OPS-001-1); until it exists, account erasure must not be activated for real users
-- (docs/runbooks/account-erasure.md). Internal notes are RESTRICTED and append only. Classification
-- (Data Architecture section 9) is in the table and column comments. Every CHECK and unique
-- constraint is named so a test can tell which one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION operations.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on every other table: nothing is deleted while OD-W8-12 is open and
-- before an ADR-0017 Operations participant exists. The test harness drops the schema; it never
-- deletes rows.
CREATE FUNCTION operations.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Queue (specification section 3; OD-W8-15; decision D-10) ---------------------------------------

CREATE TABLE operations.ops_queues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- opaque key; no queue is seeded (FIX-OPS-002 creates them as the case kinds are named)
  queue_key text NOT NULL CONSTRAINT ops_queues_queue_key_check
    CHECK (queue_key ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ops_queues_queue_key_key UNIQUE (queue_key)
);

COMMENT ON TABLE operations.ops_queues IS 'INTERNAL: a work queue of Operations, one per key (immutable; no person, no customer data).';

-- Case (specification sections 3 and 5; decision D-4) ---------------------------------------------

CREATE TABLE operations.ops_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- opaque code; the kinds are FIX-OPS-002 and FIX-OPS-004's (OD-W8-14, OD-W8-15)
  case_kind text NOT NULL CONSTRAINT ops_cases_case_kind_check
    CHECK (case_kind ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- the record of another domain the case is about, by reference only (invariant 1; ADR-0011)
  subject_type text NOT NULL CONSTRAINT ops_cases_subject_type_check
    CHECK (subject_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  subject_id uuid NOT NULL,
  -- routing assigns a queue only and may route again (OD-W8-15)
  ops_queue_id uuid REFERENCES operations.ops_queues (id),
  state text NOT NULL DEFAULT 'OPEN' CONSTRAINT ops_cases_state_check
    CHECK (state IN (
      'OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_EXTERNAL', 'WAITING_CUSTOMER', 'RESOLVED',
      'CLOSED', 'ESCALATED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  -- the business time the case opened: the base of "age only" (OD-W8-05)
  opened_at timestamptz NOT NULL CONSTRAINT ops_cases_opened_at_check CHECK (isfinite(opened_at)),
  version integer NOT NULL DEFAULT 1 CONSTRAINT ops_cases_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ops_cases_state_changed_idx ON operations.ops_cases (state, state_changed_at);
CREATE INDEX ops_cases_queue_state_opened_idx
  ON operations.ops_cases (ops_queue_id, state, opened_at);
-- the lookup a consumer makes before it creates or links a case; the "one case per subject and
-- kind" rule of OD-W8-14 is FIX-OPS-004's (decision D-4), so this index is not unique
CREATE INDEX ops_cases_subject_kind_idx
  ON operations.ops_cases (subject_type, subject_id, case_kind);

-- What a case is about and when it opened is fixed once it exists. Only the queue, the state, its
-- time, the version and updated_at move.
CREATE FUNCTION operations.ops_cases_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.case_kind IS DISTINCT FROM OLD.case_kind
    OR NEW.subject_type IS DISTINCT FROM OLD.subject_type
    OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
    OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'operations.ops_cases identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ops_cases_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ops_cases_guard_update
  BEFORE UPDATE ON operations.ops_cases
  FOR EACH ROW EXECUTE FUNCTION operations.ops_cases_guard();

CREATE TRIGGER ops_cases_no_delete
  BEFORE DELETE ON operations.ops_cases
  FOR EACH ROW EXECUTE FUNCTION operations.reject_delete();

CREATE TRIGGER ops_cases_no_truncate
  BEFORE TRUNCATE ON operations.ops_cases
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_delete();

COMMENT ON TABLE operations.ops_cases IS 'CONFIDENTIAL: a human exception case about one record of another domain (by reference; no copied state, no contact data).';
COMMENT ON COLUMN operations.ops_cases.subject_id IS 'CONFIDENTIAL: the id of the record the case is about, in its owning domain; never logged.';

-- Assignment (invariant 5; decision D-5) ----------------------------------------------------------

CREATE TABLE operations.ops_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ops_case_id uuid NOT NULL REFERENCES operations.ops_cases (id),
  -- Customer & Identity staff users, by reference; the assignment grants nothing (invariant 5)
  assignee_user_id uuid NOT NULL,
  assigned_by_user_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL CONSTRAINT ops_assignments_assigned_at_check
    CHECK (isfinite(assigned_at)),
  -- written once; finite and not before the assignment
  ended_at timestamptz CONSTRAINT ops_assignments_ended_at_check
    CHECK (isfinite(ended_at) AND ended_at >= assigned_at),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- at most one current assignment per case
CREATE UNIQUE INDEX ops_assignments_current_key
  ON operations.ops_assignments (ops_case_id) WHERE ended_at IS NULL;
CREATE INDEX ops_assignments_case_assigned_idx
  ON operations.ops_assignments (ops_case_id, assigned_at);
CREATE INDEX ops_assignments_assignee_current_idx
  ON operations.ops_assignments (assignee_user_id) WHERE ended_at IS NULL;

-- An assignment's identity is fixed; its end is written once.
CREATE FUNCTION operations.ops_assignments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.ops_case_id IS DISTINCT FROM OLD.ops_case_id
    OR NEW.assignee_user_id IS DISTINCT FROM OLD.assignee_user_id
    OR NEW.assigned_by_user_id IS DISTINCT FROM OLD.assigned_by_user_id
    OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'operations.ops_assignments identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ops_assignments_identity_fixed';
  END IF;
  IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'operations.ops_assignments an end is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ops_assignments_ended_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ops_assignments_guard_update
  BEFORE UPDATE ON operations.ops_assignments
  FOR EACH ROW EXECUTE FUNCTION operations.ops_assignments_guard();

CREATE TRIGGER ops_assignments_no_delete
  BEFORE DELETE ON operations.ops_assignments
  FOR EACH ROW EXECUTE FUNCTION operations.reject_delete();

CREATE TRIGGER ops_assignments_no_truncate
  BEFORE TRUNCATE ON operations.ops_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_delete();

COMMENT ON TABLE operations.ops_assignments IS 'CONFIDENTIAL: who held a case and when (one current assignment per case; grants no permission).';
COMMENT ON COLUMN operations.ops_assignments.assignee_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user assigned; never logged.';
COMMENT ON COLUMN operations.ops_assignments.assigned_by_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user who assigned; never logged.';

-- Escalation (decision D-6) -----------------------------------------------------------------------

CREATE TABLE operations.ops_escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ops_case_id uuid NOT NULL REFERENCES operations.ops_cases (id),
  escalated_by_user_id uuid NOT NULL,
  -- opaque code: no list is seeded (FIX-OPS-002)
  reason_code text NOT NULL CONSTRAINT ops_escalations_reason_code_check
    CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  escalated_at timestamptz NOT NULL CONSTRAINT ops_escalations_escalated_at_check
    CHECK (isfinite(escalated_at)),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ops_escalations_case_escalated_idx
  ON operations.ops_escalations (ops_case_id, escalated_at);

COMMENT ON TABLE operations.ops_escalations IS 'CONFIDENTIAL: an escalation of a case, who raised it, why (a code) and when (append only).';
COMMENT ON COLUMN operations.ops_escalations.escalated_by_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user who escalated; never logged.';

-- Internal note (OD-W8-07 option A; RESTRICTED; decision D-7) -------------------------------------

CREATE TABLE operations.internal_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ops_case_id uuid NOT NULL REFERENCES operations.ops_cases (id),
  author_user_id uuid NOT NULL,
  -- free text, staff only, never shown to customers; not indexed for search (OD-W8-06, OD-W8-07)
  body_text text NOT NULL CONSTRAINT internal_notes_body_text_check
    CHECK (char_length(body_text) BETWEEN 1 AND 4000 AND body_text ~ '\S'
      AND body_text !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  written_at timestamptz NOT NULL CONSTRAINT internal_notes_written_at_check
    CHECK (isfinite(written_at)),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX internal_notes_case_written_idx ON operations.internal_notes (ops_case_id, written_at);

COMMENT ON TABLE operations.internal_notes IS 'RESTRICTED: free-text staff notes on a case (OD-W8-07: staff only, never shown to customers; append only; never logged, never in an event or audit payload).';
COMMENT ON COLUMN operations.internal_notes.body_text IS 'RESTRICTED: what a staff member wrote; may name a person; never logged, never indexed for search.';
COMMENT ON COLUMN operations.internal_notes.author_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user who wrote the note; never logged.';

-- Manual action (invariants 2 and 3; OD-W8-04, OD-W8-17; decision D-8) ----------------------------

CREATE TABLE operations.manual_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the case the action serves, when there is one
  ops_case_id uuid REFERENCES operations.ops_cases (id),
  -- opaque code; the closed list of kinds is FIX-OPS-002's (OD-W8-17)
  action_kind text NOT NULL CONSTRAINT manual_actions_action_kind_check
    CHECK (action_kind ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- the owning domain's record the action changes, by reference only (invariant 2)
  target_type text NOT NULL CONSTRAINT manual_actions_target_type_check
    CHECK (target_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  target_id uuid NOT NULL,
  -- the recorded reason (invariant 3; OD-W8-04, OD-W8-17): an opaque code, no list seeded
  reason_code text NOT NULL CONSTRAINT manual_actions_reason_code_check
    CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  proposed_by_user_id uuid NOT NULL,
  proposed_at timestamptz NOT NULL CONSTRAINT manual_actions_proposed_at_check
    CHECK (isfinite(proposed_at)),
  state text NOT NULL DEFAULT 'PROPOSED' CONSTRAINT manual_actions_state_check
    CHECK (state IN ('PROPOSED', 'AUTHORIZED', 'EXECUTING', 'SUCCEEDED', 'FAILED', 'REJECTED')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  -- each later step is written once (the guard below)
  authorized_by_user_id uuid,
  authorized_at timestamptz,
  -- the stable operation id the execute step sends to the owning command (OD-W8-17)
  execution_operation_id uuid,
  execution_started_at timestamptz,
  -- opaque code: the owning domain's answer, no list seeded
  outcome_code text CONSTRAINT manual_actions_outcome_code_check
    CHECK (outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  finished_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT manual_actions_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT manual_actions_execution_operation_key UNIQUE (execution_operation_id),
  -- an authorization names its person and instant, finite and not before the proposal
  CONSTRAINT manual_actions_authorization_check
    CHECK ((authorized_by_user_id IS NULL) = (authorized_at IS NULL)
      AND (authorized_at IS NULL OR (isfinite(authorized_at) AND authorized_at >= proposed_at))),
  -- an execution names its operation id and instant, and needs an authorization before it
  -- (AUTHORIZED -> EXECUTING, specification section 5)
  CONSTRAINT manual_actions_execution_check
    CHECK ((execution_operation_id IS NULL) = (execution_started_at IS NULL)
      AND (execution_started_at IS NULL
        OR (isfinite(execution_started_at) AND authorized_at IS NOT NULL
          AND execution_started_at >= authorized_at))),
  -- a finish is finite and not before the last step it follows; an outcome needs a finish
  CONSTRAINT manual_actions_finish_check
    CHECK ((finished_at IS NULL OR (isfinite(finished_at)
        AND finished_at >= COALESCE(execution_started_at, authorized_at, proposed_at)))
      AND (outcome_code IS NULL OR finished_at IS NOT NULL)),
  -- the steps each state has, read from the drawn machine only. Named to sort after
  -- manual_actions_state_check, so an unknown state is reported by the state CHECK.
  CONSTRAINT manual_actions_state_steps_check
    CHECK (CASE state
      WHEN 'PROPOSED' THEN authorized_at IS NULL AND execution_started_at IS NULL
        AND finished_at IS NULL
      WHEN 'AUTHORIZED' THEN authorized_at IS NOT NULL AND execution_started_at IS NULL
        AND finished_at IS NULL
      WHEN 'EXECUTING' THEN execution_started_at IS NOT NULL AND finished_at IS NULL
      WHEN 'SUCCEEDED' THEN execution_started_at IS NOT NULL AND finished_at IS NOT NULL
      WHEN 'FAILED' THEN execution_started_at IS NOT NULL AND finished_at IS NOT NULL
      WHEN 'REJECTED' THEN finished_at IS NOT NULL
    END)
);

CREATE INDEX manual_actions_state_changed_idx
  ON operations.manual_actions (state, state_changed_at);
CREATE INDEX manual_actions_case_proposed_idx
  ON operations.manual_actions (ops_case_id, proposed_at) WHERE ops_case_id IS NOT NULL;
CREATE INDEX manual_actions_target_idx ON operations.manual_actions (target_type, target_id);

-- What is proposed, by whom and why is fixed once it exists; every later step is written once and
-- never cleared, and a finished action keeps its state and outcome: no update removes an earlier
-- step (the requirement; specification section 12).
CREATE FUNCTION operations.manual_actions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.ops_case_id IS DISTINCT FROM OLD.ops_case_id
    OR NEW.action_kind IS DISTINCT FROM OLD.action_kind
    OR NEW.target_type IS DISTINCT FROM OLD.target_type
    OR NEW.target_id IS DISTINCT FROM OLD.target_id
    OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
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

CREATE TRIGGER manual_actions_guard_update
  BEFORE UPDATE ON operations.manual_actions
  FOR EACH ROW EXECUTE FUNCTION operations.manual_actions_guard();

CREATE TRIGGER manual_actions_no_delete
  BEFORE DELETE ON operations.manual_actions
  FOR EACH ROW EXECUTE FUNCTION operations.reject_delete();

CREATE TRIGGER manual_actions_no_truncate
  BEFORE TRUNCATE ON operations.manual_actions
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_delete();

COMMENT ON TABLE operations.manual_actions IS 'CONFIDENTIAL: a manual action on another domain''s record through its owning command: what was proposed, by whom and why, who authorized it, its execution and its result (each step written once).';
COMMENT ON COLUMN operations.manual_actions.target_id IS 'CONFIDENTIAL: the id of the record the action changes, in its owning domain; never logged.';
COMMENT ON COLUMN operations.manual_actions.proposed_by_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user who proposed; never logged.';
COMMENT ON COLUMN operations.manual_actions.authorized_by_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user who authorized; never logged.';

-- SLA (OD-W8-05 option B: age only; decision D-9) -------------------------------------------------

CREATE TABLE operations.slas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ops_queue_id uuid NOT NULL REFERENCES operations.ops_queues (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- OD-W8-05 placeholder: no SLA target exists, so no row may exist. The expand migration that
  -- records the FD-15 values adds the target shape and drops exactly this CHECK.
  CONSTRAINT slas_target_undecided_check CHECK (false)
);

CREATE TRIGGER slas_no_delete
  BEFORE DELETE ON operations.slas
  FOR EACH ROW EXECUTE FUNCTION operations.reject_delete();

CREATE TRIGGER slas_no_truncate
  BEFORE TRUNCATE ON operations.slas
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_delete();

COMMENT ON TABLE operations.slas IS 'INTERNAL: service-level targets of a queue (none exists: OD-W8-05 option B, age only; every row is refused until the FD-15 values are named).';

-- Runbook reference (decision D-11) ---------------------------------------------------------------

CREATE TABLE operations.runbook_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runbook_key text NOT NULL CONSTRAINT runbook_references_runbook_key_check
    CHECK (runbook_key ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- a runbook in the repository; never an external link
  document_path text NOT NULL CONSTRAINT runbook_references_document_path_check
    CHECK (char_length(document_path) <= 200
      AND document_path ~ '^docs/runbooks/[a-z0-9]+(-[a-z0-9]+)*\.md$'),
  -- the queue the runbook serves, when there is one
  ops_queue_id uuid REFERENCES operations.ops_queues (id),
  version integer NOT NULL DEFAULT 1 CONSTRAINT runbook_references_version_check
    CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT runbook_references_runbook_key_key UNIQUE (runbook_key)
);

CREATE INDEX runbook_references_queue_idx
  ON operations.runbook_references (ops_queue_id) WHERE ops_queue_id IS NOT NULL;

-- A runbook reference's key is fixed; its document and queue move by compare-and-set.
CREATE FUNCTION operations.runbook_references_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.runbook_key IS DISTINCT FROM OLD.runbook_key
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'operations.runbook_references identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'runbook_references_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER runbook_references_guard_update
  BEFORE UPDATE ON operations.runbook_references
  FOR EACH ROW EXECUTE FUNCTION operations.runbook_references_guard();

CREATE TRIGGER runbook_references_no_delete
  BEFORE DELETE ON operations.runbook_references
  FOR EACH ROW EXECUTE FUNCTION operations.reject_delete();

CREATE TRIGGER runbook_references_no_truncate
  BEFORE TRUNCATE ON operations.runbook_references
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_delete();

COMMENT ON TABLE operations.runbook_references IS 'INTERNAL: a reference from Operations to a runbook in the repository (docs/runbooks), optionally for one queue.';

-- Append-only guards (decisions D-6, D-7, D-10) ---------------------------------------------------

CREATE TRIGGER ops_queues_append_only
  BEFORE UPDATE OR DELETE ON operations.ops_queues
  FOR EACH ROW EXECUTE FUNCTION operations.reject_append_only_change();
CREATE TRIGGER ops_queues_no_truncate
  BEFORE TRUNCATE ON operations.ops_queues
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_append_only_change();

CREATE TRIGGER ops_escalations_append_only
  BEFORE UPDATE OR DELETE ON operations.ops_escalations
  FOR EACH ROW EXECUTE FUNCTION operations.reject_append_only_change();
CREATE TRIGGER ops_escalations_no_truncate
  BEFORE TRUNCATE ON operations.ops_escalations
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_append_only_change();

CREATE TRIGGER internal_notes_append_only
  BEFORE UPDATE OR DELETE ON operations.internal_notes
  FOR EACH ROW EXECUTE FUNCTION operations.reject_append_only_change();
CREATE TRIGGER internal_notes_no_truncate
  BEFORE TRUNCATE ON operations.internal_notes
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_append_only_change();
