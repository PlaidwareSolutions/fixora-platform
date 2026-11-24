-- 0053_service-foundation.sql (FIX-SVC-001)
-- owner: service-execution
--
-- The eleven entities of Service Execution in the service schema (Service Execution Domain
-- Specification sections 3 to 6, 12, 13 and 18; Data Architecture sections 5 to 10, 15 to 17 and
-- 25; Architecture Constitution section 3; FIX-SVC-001 decisions D-1 to D-26). Written only by the
-- domain's repositories through the caller's Transaction. The aggregates are: the work order with
-- its findings, scope versions, scope confirmations, tasks, installed parts, technician completion,
-- customer sign-off and outcomes; the scope change; and the completion evidence object. The work
-- order state is constrained text with the fifteen values of specification section 5; the legal
-- moves between them are FIX-SVC-003's: no state-machine trigger exists here.
--
-- Fail-closed shape. No column holds an amount, a price, a fee, a cost, a payment or an estimate
-- (OD-W5-04 option A: a scope version records the work authorised, never what it costs). No column
-- holds a role, a permission or a membership (ADR-0012 R8), an address or a position (OD-W4-09,
-- OD-W4-05), a reminder period, a retention duration, a file limit or a checklist condition
-- (OD-W5-07, 08, 09, 11, OD-SVC-001-01): those come later as versioned policy or governed
-- configuration (ADR-0010), not as columns or defaults. OD-W5-06 (option A, decided in round 17)
-- sets no expiry and no automatic outcome, and one pending scope change per work order: a partial
-- unique index holds the second. The history of the work
-- (findings, scope versions, confirmations, tasks, parts, completion, sign-off, outcomes) is append
-- only; a correction is a new row naming the row it supersedes. No row of the eleven entity tables
-- is ever deleted (OD-W5-11: records are kept under a deferred retention class until a period is
-- named); only service.aggregate_operations, the idempotency keys, has no delete guard, because
-- FIX-SVC-004's expiry operation removes keys 30 days old (FD-14 statement 8). A
-- technician finding is technician-confirmed by construction (invariant 1); a scope change can be
-- decided once and a stale decision loses on the version (invariant 4). Service request,
-- assignment, technician, user and actor ids are bare identifiers of other domains with no foreign
-- key and no cross-schema name (Data Architecture section 10). Classification (Data Architecture
-- section 9) is in the table and column comments. Every CHECK and unique constraint is named so a
-- test can tell which one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION service.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on the aggregate roots: history is kept (specification section
-- 12; OD-W5-11). The test harness drops the schema; it never deletes rows.
CREATE FUNCTION service.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Work order (specification sections 3 and 5; decisions D-2 to D-4) -----------------------------

CREATE TABLE service.work_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Marketplace Fulfillment request and assignment, Marketplace Supply technician: by reference
  service_request_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  technician_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'CREATED' CONSTRAINT work_orders_state_check
    CHECK (state IN (
      'CREATED', 'ACCEPTED', 'TECH_REVIEW', 'SCOPE_CONFIRMED', 'SCHEDULED', 'EN_ROUTE', 'ARRIVED',
      'IN_PROGRESS', 'COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED', 'SCOPE_CHANGE_PENDING',
      'CUSTOMER_APPROVED', 'CUSTOMER_REJECTED', 'CANCELLED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT work_orders_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- one work order per assignment: a replayed creation conflicts instead of duplicating (D-2)
  CONSTRAINT work_orders_assignment_key UNIQUE (assignment_id),
  -- the target of every "held equal to the work order's technician" foreign key below
  CONSTRAINT work_orders_id_technician_key UNIQUE (id, technician_id)
);

CREATE INDEX work_orders_state_changed_idx ON service.work_orders (state, state_changed_at);
CREATE INDEX work_orders_technician_state_idx ON service.work_orders (technician_id, state);
CREATE INDEX work_orders_service_request_idx ON service.work_orders (service_request_id);

-- What a work order is for is fixed once it exists: the findings, scope and work that follow were
-- recorded for it. Only the state, its time, the version and updated_at move.
CREATE FUNCTION service.work_orders_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.service_request_id IS DISTINCT FROM OLD.service_request_id
    OR NEW.assignment_id IS DISTINCT FROM OLD.assignment_id
    OR NEW.technician_id IS DISTINCT FROM OLD.technician_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'service.work_orders identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'work_orders_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER work_orders_guard_update
  BEFORE UPDATE ON service.work_orders
  FOR EACH ROW EXECUTE FUNCTION service.work_orders_guard();

CREATE TRIGGER work_orders_no_delete
  BEFORE DELETE ON service.work_orders
  FOR EACH ROW EXECUTE FUNCTION service.reject_delete();

CREATE TRIGGER work_orders_no_truncate
  BEFORE TRUNCATE ON service.work_orders
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_delete();

COMMENT ON TABLE service.work_orders IS 'CONFIDENTIAL: the authoritative professional work record of one Fulfillment assignment (references only; the address and the customer stay in their own domains).';

-- Technician finding (invariant 1; decision D-6) ------------------------------------------------

CREATE TABLE service.technician_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  -- the author is the work order's technician (composite foreign key)
  technician_id uuid NOT NULL,
  -- invariant 1: a finding here is technician-confirmed by construction; the AI preliminary
  -- diagnosis stays in the diagnosis schema
  source_type text NOT NULL DEFAULT 'TECHNICIAN_CONFIRMED'
    CONSTRAINT technician_findings_source_type_check CHECK (source_type = 'TECHNICIAN_CONFIRMED'),
  description text NOT NULL CONSTRAINT technician_findings_description_check
    CHECK (char_length(description) BETWEEN 1 AND 4000 AND description ~ '\S'
      AND description !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  observed_at timestamptz NOT NULL CONSTRAINT technician_findings_observed_at_check
    CHECK (isfinite(observed_at)),
  supersedes_finding_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT technician_findings_id_work_order_key UNIQUE (id, work_order_id),
  CONSTRAINT technician_findings_work_order_technician_fkey FOREIGN KEY (work_order_id, technician_id)
    REFERENCES service.work_orders (id, technician_id),
  -- a correction names one earlier finding of the same work order, and each is superseded once
  CONSTRAINT technician_findings_supersedes_fkey FOREIGN KEY (supersedes_finding_id, work_order_id)
    REFERENCES service.technician_findings (id, work_order_id),
  CONSTRAINT technician_findings_supersedes_key UNIQUE (supersedes_finding_id),
  CONSTRAINT technician_findings_supersedes_self_check CHECK (supersedes_finding_id <> id)
);

CREATE INDEX technician_findings_work_order_idx ON service.technician_findings (work_order_id, created_at);

COMMENT ON TABLE service.technician_findings IS 'CONFIDENTIAL: technician-confirmed findings at a home (append only; a correction supersedes).';
COMMENT ON COLUMN service.technician_findings.description IS 'CONFIDENTIAL: the technician''s own free text about the home; never logged.';

-- Scope version (invariant 2; decision D-7) -----------------------------------------------------

CREATE TABLE service.scope_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  version_number integer NOT NULL CONSTRAINT scope_versions_version_number_check
    CHECK (version_number >= 1),
  based_on_scope_version_id uuid,
  -- the work authorised (OD-W5-04: never an amount)
  work_description text NOT NULL CONSTRAINT scope_versions_work_description_check
    CHECK (char_length(work_description) BETWEEN 1 AND 4000 AND work_description ~ '\S'
      AND work_description !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  authored_by_technician_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scope_versions_id_work_order_key UNIQUE (id, work_order_id),
  CONSTRAINT scope_versions_number_key UNIQUE (work_order_id, version_number),
  CONSTRAINT scope_versions_work_order_technician_fkey
    FOREIGN KEY (work_order_id, authored_by_technician_id)
    REFERENCES service.work_orders (id, technician_id),
  CONSTRAINT scope_versions_based_on_fkey FOREIGN KEY (based_on_scope_version_id, work_order_id)
    REFERENCES service.scope_versions (id, work_order_id),
  -- the first version is based on none; every later one on an earlier version of the same order
  CONSTRAINT scope_versions_lineage_check
    CHECK ((version_number = 1) = (based_on_scope_version_id IS NULL)
      AND (based_on_scope_version_id IS NULL OR based_on_scope_version_id <> id))
);

COMMENT ON TABLE service.scope_versions IS 'CONFIDENTIAL: immutable, numbered versions of the work authorised on a work order (no amount, OD-W5-04).';
COMMENT ON COLUMN service.scope_versions.work_description IS 'CONFIDENTIAL: free text describing the work at a home; never logged.';

-- Scope confirmation (decision D-7) -------------------------------------------------------------

CREATE TABLE service.scope_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  scope_version_id uuid NOT NULL,
  confirmed_by_technician_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL CONSTRAINT scope_confirmations_confirmed_at_check
    CHECK (isfinite(confirmed_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- a scope version is confirmed at most once
  CONSTRAINT scope_confirmations_scope_version_key UNIQUE (scope_version_id),
  CONSTRAINT scope_confirmations_scope_version_fkey FOREIGN KEY (scope_version_id, work_order_id)
    REFERENCES service.scope_versions (id, work_order_id),
  CONSTRAINT scope_confirmations_work_order_technician_fkey
    FOREIGN KEY (work_order_id, confirmed_by_technician_id)
    REFERENCES service.work_orders (id, technician_id)
);

CREATE INDEX scope_confirmations_work_order_idx ON service.scope_confirmations (work_order_id);

COMMENT ON TABLE service.scope_confirmations IS 'INTERNAL: the technician''s confirmation of one scope version (ids and instants only; append only).';

-- Scope change (invariants 3 and 4; decision D-8) -----------------------------------------------

CREATE TABLE service.scope_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  base_scope_version_id uuid NOT NULL,
  proposed_scope_version_id uuid NOT NULL,
  requested_by_technician_id uuid NOT NULL,
  requested_at timestamptz NOT NULL CONSTRAINT scope_changes_requested_at_check
    CHECK (isfinite(requested_at)),
  -- the outcomes of the section 5 branch; OD-W5-06 option A: no expiry and no automatic outcome
  status text NOT NULL DEFAULT 'PENDING' CONSTRAINT scope_changes_status_check
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  -- Customer & Identity user who decided: by reference
  decided_by_user_id uuid,
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT scope_changes_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- a proposed version belongs to one change
  CONSTRAINT scope_changes_proposed_key UNIQUE (proposed_scope_version_id),
  CONSTRAINT scope_changes_base_fkey FOREIGN KEY (base_scope_version_id, work_order_id)
    REFERENCES service.scope_versions (id, work_order_id),
  CONSTRAINT scope_changes_proposed_fkey FOREIGN KEY (proposed_scope_version_id, work_order_id)
    REFERENCES service.scope_versions (id, work_order_id),
  CONSTRAINT scope_changes_work_order_technician_fkey
    FOREIGN KEY (work_order_id, requested_by_technician_id)
    REFERENCES service.work_orders (id, technician_id),
  CONSTRAINT scope_changes_distinct_versions_check
    CHECK (base_scope_version_id <> proposed_scope_version_id),
  -- decided exactly when not pending, by someone, finite and not before the request
  CONSTRAINT scope_changes_decision_check
    CHECK ((status = 'PENDING') = (decided_at IS NULL)
      AND (decided_at IS NULL) = (decided_by_user_id IS NULL)
      AND (decided_at IS NULL OR (isfinite(decided_at) AND decided_at >= requested_at)))
);

CREATE INDEX scope_changes_work_order_status_idx ON service.scope_changes (work_order_id, status);
CREATE INDEX scope_changes_status_requested_idx ON service.scope_changes (status, requested_at);

-- OD-W5-06 option A: one pending change per work order; a second request while one is pending is
-- refused, and once the first is decided a new one may be requested
CREATE UNIQUE INDEX scope_changes_one_pending_per_work_order_key
  ON service.scope_changes (work_order_id) WHERE status = 'PENDING';

-- What a change proposes is fixed once it exists, and a decided change stays as decided.
CREATE FUNCTION service.scope_changes_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.work_order_id IS DISTINCT FROM OLD.work_order_id
    OR NEW.base_scope_version_id IS DISTINCT FROM OLD.base_scope_version_id
    OR NEW.proposed_scope_version_id IS DISTINCT FROM OLD.proposed_scope_version_id
    OR NEW.requested_by_technician_id IS DISTINCT FROM OLD.requested_by_technician_id
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'service.scope_changes identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scope_changes_identity_fixed';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'service.scope_changes a decided change stays as decided'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scope_changes_decided_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER scope_changes_guard_update
  BEFORE UPDATE ON service.scope_changes
  FOR EACH ROW EXECUTE FUNCTION service.scope_changes_guard();

CREATE TRIGGER scope_changes_no_delete
  BEFORE DELETE ON service.scope_changes
  FOR EACH ROW EXECUTE FUNCTION service.reject_delete();

CREATE TRIGGER scope_changes_no_truncate
  BEFORE TRUNCATE ON service.scope_changes
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_delete();

COMMENT ON TABLE service.scope_changes IS 'CONFIDENTIAL: a proposed change from one scope version to another and the homeowner''s decision on it.';
COMMENT ON COLUMN service.scope_changes.decided_by_user_id IS 'CONFIDENTIAL: the Customer & Identity user who approved or rejected; never logged.';

-- Work task (decision D-9) ----------------------------------------------------------------------

CREATE TABLE service.work_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  -- the scope version the task was performed under (invariant 3 is checkable afterwards)
  scope_version_id uuid NOT NULL,
  description text NOT NULL CONSTRAINT work_tasks_description_check
    CHECK (char_length(description) BETWEEN 1 AND 4000 AND description ~ '\S'
      AND description !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  performed_by_technician_id uuid NOT NULL,
  completed_at timestamptz NOT NULL CONSTRAINT work_tasks_completed_at_check
    CHECK (isfinite(completed_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_tasks_id_work_order_key UNIQUE (id, work_order_id),
  CONSTRAINT work_tasks_scope_version_fkey FOREIGN KEY (scope_version_id, work_order_id)
    REFERENCES service.scope_versions (id, work_order_id),
  CONSTRAINT work_tasks_work_order_technician_fkey
    FOREIGN KEY (work_order_id, performed_by_technician_id)
    REFERENCES service.work_orders (id, technician_id)
);

CREATE INDEX work_tasks_work_order_idx ON service.work_tasks (work_order_id, completed_at);

COMMENT ON TABLE service.work_tasks IS 'CONFIDENTIAL: tasks performed at a home under a scope version (append only).';
COMMENT ON COLUMN service.work_tasks.description IS 'CONFIDENTIAL: free text describing the work at a home; never logged.';

-- Installed part (invariant 6; decision D-10) ---------------------------------------------------

CREATE TABLE service.installed_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  work_task_id uuid,
  description text NOT NULL CONSTRAINT installed_parts_description_check
    CHECK (char_length(description) BETWEEN 1 AND 4000 AND description ~ '\S'
      AND description !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  manufacturer text CONSTRAINT installed_parts_manufacturer_check
    CHECK (char_length(manufacturer) BETWEEN 1 AND 200 AND manufacturer ~ '\S'
      AND manufacturer !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  model_number text CONSTRAINT installed_parts_model_number_check
    CHECK (char_length(model_number) BETWEEN 1 AND 200 AND model_number ~ '\S'
      AND model_number !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  serial_number text CONSTRAINT installed_parts_serial_number_check
    CHECK (char_length(serial_number) BETWEEN 1 AND 200 AND serial_number ~ '\S'
      AND serial_number !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  quantity integer NOT NULL CONSTRAINT installed_parts_quantity_check CHECK (quantity >= 1),
  installed_by_technician_id uuid NOT NULL,
  installed_at timestamptz NOT NULL CONSTRAINT installed_parts_installed_at_check
    CHECK (isfinite(installed_at)),
  supersedes_installed_part_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT installed_parts_id_work_order_key UNIQUE (id, work_order_id),
  CONSTRAINT installed_parts_work_task_fkey FOREIGN KEY (work_task_id, work_order_id)
    REFERENCES service.work_tasks (id, work_order_id),
  CONSTRAINT installed_parts_work_order_technician_fkey
    FOREIGN KEY (work_order_id, installed_by_technician_id)
    REFERENCES service.work_orders (id, technician_id),
  CONSTRAINT installed_parts_supersedes_fkey
    FOREIGN KEY (supersedes_installed_part_id, work_order_id)
    REFERENCES service.installed_parts (id, work_order_id),
  CONSTRAINT installed_parts_supersedes_key UNIQUE (supersedes_installed_part_id),
  CONSTRAINT installed_parts_supersedes_self_check CHECK (supersedes_installed_part_id <> id)
);

CREATE INDEX installed_parts_work_order_idx ON service.installed_parts (work_order_id, installed_at);

COMMENT ON TABLE service.installed_parts IS 'CONFIDENTIAL: parts installed at a home (append only; a correction supersedes; no price, OD-W5-04).';
COMMENT ON COLUMN service.installed_parts.description IS 'CONFIDENTIAL: free text describing a part installed at a home; never logged.';
COMMENT ON COLUMN service.installed_parts.serial_number IS 'CONFIDENTIAL: identifies equipment in a home; never logged.';

-- Completion evidence (Data Architecture sections 16 and 17; decision D-13) ---------------------

CREATE TABLE service.completion_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES service.work_orders (id),
  -- the four work-order prefixes of Data Architecture section 16
  evidence_kind text NOT NULL CONSTRAINT completion_evidence_evidence_kind_check
    CHECK (evidence_kind IN ('BEFORE', 'AFTER', 'SCOPE_CHANGE', 'COMPLETION')),
  owner_domain text NOT NULL DEFAULT 'service-execution'
    CONSTRAINT completion_evidence_owner_domain_check CHECK (owner_domain = 'service-execution'),
  bucket text NOT NULL CONSTRAINT completion_evidence_bucket_check
    CHECK (bucket ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'),
  -- work-orders/{work_order_id}/{before|after|scope-change|completion}/{name}
  object_key text NOT NULL CONSTRAINT completion_evidence_object_key_check
    CHECK (object_key ~ ('^work-orders/' || work_order_id::text || '/'
      || lower(replace(evidence_kind, '_', '-')) || '/[A-Za-z0-9][A-Za-z0-9._-]{0,199}$')),
  content_type text NOT NULL CONSTRAINT completion_evidence_content_type_check
    CHECK (content_type ~ '^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$'),
  -- no maximum and no type list: OD-SVC-001-01 is open and no upload path exists here
  size_bytes bigint NOT NULL CONSTRAINT completion_evidence_size_bytes_check CHECK (size_bytes > 0),
  checksum text CONSTRAINT completion_evidence_checksum_check
    CHECK (length(checksum) BETWEEN 1 AND 256 AND checksum !~ '[\x01-\x1f\x7f-\x9f]'),
  classification text NOT NULL DEFAULT 'RESTRICTED'
    CONSTRAINT completion_evidence_classification_check CHECK (classification = 'RESTRICTED'),
  -- OD-W5-11: one placeholder class, no duration; nothing expires until the founder decides
  retention_policy text NOT NULL DEFAULT 'SERVICE_RETENTION_UNDECIDED'
    CONSTRAINT completion_evidence_retention_policy_check
    CHECK (retention_policy IN ('SERVICE_RETENTION_UNDECIDED')),
  deletion_status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT completion_evidence_deletion_status_check
    CHECK (deletion_status IN ('ACTIVE', 'DELETION_PENDING', 'DELETED')),
  -- the actor who asked for the upload: by reference
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz,
  verified_at timestamptz,
  processing_status text NOT NULL DEFAULT 'PENDING_UPLOAD'
    CONSTRAINT completion_evidence_processing_status_check
    CHECK (processing_status IN ('PENDING_UPLOAD', 'UPLOADED', 'REJECTED')),
  version integer NOT NULL DEFAULT 1 CONSTRAINT completion_evidence_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT completion_evidence_object_key_key UNIQUE (object_key),
  CONSTRAINT completion_evidence_uploaded_at_check
    CHECK (uploaded_at IS NULL OR isfinite(uploaded_at)),
  -- verification follows the upload
  CONSTRAINT completion_evidence_verified_after_upload_check
    CHECK (verified_at IS NULL OR (uploaded_at IS NOT NULL AND isfinite(verified_at)
      AND verified_at >= uploaded_at)),
  CONSTRAINT completion_evidence_uploaded_status_check
    CHECK (processing_status <> 'UPLOADED' OR uploaded_at IS NOT NULL)
);

CREATE INDEX completion_evidence_work_order_idx ON service.completion_evidence (work_order_id, evidence_kind);
CREATE INDEX completion_evidence_processing_idx ON service.completion_evidence (processing_status, created_at);

-- Once the row exists its identity is fixed; only the upload, verification, checksum, deletion and
-- processing columns move. The upload and verification instants and the checksum are written once,
-- processing never returns to PENDING_UPLOAD, a rejected object stays rejected, and a deleted
-- object does not come back.
CREATE FUNCTION service.completion_evidence_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.work_order_id IS DISTINCT FROM OLD.work_order_id
    OR NEW.evidence_kind IS DISTINCT FROM OLD.evidence_kind
    OR NEW.owner_domain IS DISTINCT FROM OLD.owner_domain
    OR NEW.bucket IS DISTINCT FROM OLD.bucket
    OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.content_type IS DISTINCT FROM OLD.content_type
    OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
    OR NEW.classification IS DISTINCT FROM OLD.classification
    OR NEW.retention_policy IS DISTINCT FROM OLD.retention_policy
    OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'service.completion_evidence identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'completion_evidence_identity_fixed';
  END IF;
  IF (OLD.uploaded_at IS NOT NULL AND NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at)
    OR (OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at)
    OR (OLD.checksum IS NOT NULL AND NEW.checksum IS DISTINCT FROM OLD.checksum) THEN
    RAISE EXCEPTION 'service.completion_evidence upload facts are written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'completion_evidence_upload_fixed';
  END IF;
  IF (OLD.processing_status <> 'PENDING_UPLOAD' AND NEW.processing_status = 'PENDING_UPLOAD')
    OR (OLD.processing_status = 'REJECTED' AND NEW.processing_status <> 'REJECTED') THEN
    RAISE EXCEPTION 'service.completion_evidence processing does not go back'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'completion_evidence_processing_fixed';
  END IF;
  IF OLD.deletion_status = 'DELETED' AND NEW.deletion_status <> 'DELETED' THEN
    RAISE EXCEPTION 'service.completion_evidence a deleted object does not come back'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'completion_evidence_deleted_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER completion_evidence_guard_update
  BEFORE UPDATE ON service.completion_evidence
  FOR EACH ROW EXECUTE FUNCTION service.completion_evidence_guard();

CREATE TRIGGER completion_evidence_no_delete
  BEFORE DELETE ON service.completion_evidence
  FOR EACH ROW EXECUTE FUNCTION service.reject_delete();

CREATE TRIGGER completion_evidence_no_truncate
  BEFORE TRUNCATE ON service.completion_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_delete();

COMMENT ON TABLE service.completion_evidence IS 'RESTRICTED: metadata of a private work-order evidence object (Data Architecture sections 16 and 17; specification section 18).';
COMMENT ON COLUMN service.completion_evidence.object_key IS 'RESTRICTED: the private object key of work media at a home; never logged or returned to a client.';

-- Technician completion (decision D-11) ---------------------------------------------------------

CREATE TABLE service.technician_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  completed_by_technician_id uuid NOT NULL,
  completed_at timestamptz NOT NULL CONSTRAINT technician_completions_completed_at_check
    CHECK (isfinite(completed_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- one completion per work order (a reopen path is an expand migration)
  CONSTRAINT technician_completions_work_order_key UNIQUE (work_order_id),
  CONSTRAINT technician_completions_id_work_order_key UNIQUE (id, work_order_id),
  CONSTRAINT technician_completions_work_order_technician_fkey
    FOREIGN KEY (work_order_id, completed_by_technician_id)
    REFERENCES service.work_orders (id, technician_id)
);

COMMENT ON TABLE service.technician_completions IS 'INTERNAL: the technician''s completion of a work order (ids and instants only; append only).';

-- Customer sign-off (decision D-11) -------------------------------------------------------------

CREATE TABLE service.customer_signoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  technician_completion_id uuid NOT NULL,
  -- Customer & Identity user who signed off: by reference
  signed_off_by_user_id uuid NOT NULL,
  -- OD-W5-09: the person who recorded it at the homeowner's explicit instruction, when not the
  -- homeowner; Customer & Identity user, by reference
  recorded_by_user_id uuid,
  signed_off_at timestamptz NOT NULL CONSTRAINT customer_signoffs_signed_off_at_check
    CHECK (isfinite(signed_off_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- one sign-off per work order
  CONSTRAINT customer_signoffs_work_order_key UNIQUE (work_order_id),
  -- a recorder is named only when someone other than the signer entered it
  CONSTRAINT customer_signoffs_recorded_by_check
    CHECK (recorded_by_user_id IS NULL OR recorded_by_user_id <> signed_off_by_user_id),
  CONSTRAINT customer_signoffs_completion_fkey FOREIGN KEY (technician_completion_id, work_order_id)
    REFERENCES service.technician_completions (id, work_order_id)
);

COMMENT ON TABLE service.customer_signoffs IS 'CONFIDENTIAL: the homeowner''s sign-off of a technician completion (append only).';
COMMENT ON COLUMN service.customer_signoffs.signed_off_by_user_id IS 'CONFIDENTIAL: the Customer & Identity user who signed off; never logged.';
COMMENT ON COLUMN service.customer_signoffs.recorded_by_user_id IS 'CONFIDENTIAL: the person who recorded the sign-off at the homeowner''s explicit instruction (OD-W5-09), null when the homeowner did; never logged.';

-- Service outcome (invariant 6; decision D-11) --------------------------------------------------

CREATE TABLE service.service_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES service.work_orders (id),
  -- opaque code: no list is seeded (OD-W5-09)
  outcome_code text NOT NULL CONSTRAINT service_outcomes_outcome_code_check
    CHECK (outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  summary text CONSTRAINT service_outcomes_summary_check
    CHECK (char_length(summary) BETWEEN 1 AND 4000 AND summary ~ '\S'
      AND summary !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  -- the actor who recorded it (no actor kind is decided, outline A-9): by reference
  recorded_by_actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL CONSTRAINT service_outcomes_recorded_at_check
    CHECK (isfinite(recorded_at)),
  supersedes_outcome_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_outcomes_id_work_order_key UNIQUE (id, work_order_id),
  CONSTRAINT service_outcomes_supersedes_fkey FOREIGN KEY (supersedes_outcome_id, work_order_id)
    REFERENCES service.service_outcomes (id, work_order_id),
  CONSTRAINT service_outcomes_supersedes_key UNIQUE (supersedes_outcome_id),
  CONSTRAINT service_outcomes_supersedes_self_check CHECK (supersedes_outcome_id <> id)
);

CREATE INDEX service_outcomes_work_order_idx ON service.service_outcomes (work_order_id, recorded_at);

COMMENT ON TABLE service.service_outcomes IS 'CONFIDENTIAL: the final outcome of a work order (append only; a correction supersedes).';
COMMENT ON COLUMN service.service_outcomes.summary IS 'CONFIDENTIAL: free text about the work at a home; never logged.';

-- Append-only and no-delete guards of the history tables (decisions D-5 and D-12) ---------------

CREATE TRIGGER technician_findings_append_only
  BEFORE UPDATE OR DELETE ON service.technician_findings
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER technician_findings_no_truncate
  BEFORE TRUNCATE ON service.technician_findings
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TRIGGER scope_versions_append_only
  BEFORE UPDATE OR DELETE ON service.scope_versions
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER scope_versions_no_truncate
  BEFORE TRUNCATE ON service.scope_versions
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TRIGGER scope_confirmations_append_only
  BEFORE UPDATE OR DELETE ON service.scope_confirmations
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER scope_confirmations_no_truncate
  BEFORE TRUNCATE ON service.scope_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TRIGGER work_tasks_append_only
  BEFORE UPDATE OR DELETE ON service.work_tasks
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER work_tasks_no_truncate
  BEFORE TRUNCATE ON service.work_tasks
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TRIGGER installed_parts_append_only
  BEFORE UPDATE OR DELETE ON service.installed_parts
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER installed_parts_no_truncate
  BEFORE TRUNCATE ON service.installed_parts
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TRIGGER technician_completions_append_only
  BEFORE UPDATE OR DELETE ON service.technician_completions
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER technician_completions_no_truncate
  BEFORE TRUNCATE ON service.technician_completions
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TRIGGER customer_signoffs_append_only
  BEFORE UPDATE OR DELETE ON service.customer_signoffs
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER customer_signoffs_no_truncate
  BEFORE TRUNCATE ON service.customer_signoffs
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TRIGGER service_outcomes_append_only
  BEFORE UPDATE OR DELETE ON service.service_outcomes
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER service_outcomes_no_truncate
  BEFORE TRUNCATE ON service.service_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

-- Idempotency key (D-16): 30 days by FD-14 statement 8; its class is activated by FIX-SVC-004 ----

CREATE TABLE service.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN ('WorkOrder', 'ScopeChange', 'CompletionEvidence')),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON service.aggregate_operations (recorded_at);

COMMENT ON TABLE service.aggregate_operations IS 'INTERNAL: stored idempotency keys of the Service Execution commands (aggregate, operation id, command name); kept 30 days after recorded_at once FIX-SVC-004 activates the class (FD-14 statement 8).';
