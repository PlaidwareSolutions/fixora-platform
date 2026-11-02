-- 0008_risk-policy-foundation.sql (FIX-RISK-001)
-- owner: trust-risk
--
-- The Trust & Risk tables of Wave 1 in the risk schema (Trust & Risk Domain Specification section
-- 3; ADR-0010 PE-1, PE-2, PE-7(a), PE-12 to PE-14, PE-21, PE-22, PE-25; FD-14 statements 2, 3 and 5
-- and follow-up F-6; FIX-RISK-001 decisions D1 to D10, D15 and D16). Four aggregates, each written
-- only by its domain repository through the caller's Transaction: Policy definition
-- (policy_definitions), Policy version (policy_versions with its scope columns and window, and its
-- parameter values in policy_conditions), Policy decision (policy_decisions) and Retention hold
-- (retention_holds). Foreign keys stay inside risk: a Market, Service Region or Trade id, an actor
-- id and a hold or decision subject are bare references (Data Architecture section 10). The state
-- columns carry the ADR-0010 PE-12 lifecycle and the hold states as closed sets; transition rules
-- are FIX-RISK-003's. No row is ever deleted: risk's own trigger functions refuse DELETE and
-- TRUNCATE on all five tables, freeze a version's content once it leaves DRAFT (PE-13), keep the
-- window to what PE-13 and PE-16 allow after activation, and make decisions append-only. At most
-- one ACTIVE version per policy and exact scope at any instant is a locked check in a trigger
-- (D7), not an exclusion constraint, so no extension is needed. Every trigger function names its
-- tables schema-qualified and sets no search_path: it runs under the transaction runner's empty
-- search_path. Every CHECK and unique constraint is named, and every guard raises with a constraint
-- name of its own, so a test can tell which one fired. No policy definition, version, value or
-- decision row is created here or by any later migration or seed (PE-21). Only SQL valid on
-- PostgreSQL 16 and 18 (FIX-ID-001 D15).

-- Policy definition -------------------------------------------------------------------------------

-- One row per declared policy name (PE-17: logic, parameters and reasons stay in code). The name and
-- owner bounds are those of definePolicy in platform/policy. last_version_number is the per-policy
-- version counter (D5); activation_guard is bumped by every activation of the policy so that
-- concurrent activations serialise on this row (D7) and holds no business meaning.
CREATE TABLE risk.policy_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CONSTRAINT policy_definitions_name_check
    CHECK (length(name) <= 128 AND name ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$'),
  owner text NOT NULL CONSTRAINT policy_definitions_owner_check
    CHECK (length(owner) <= 64 AND owner ~ '\S' AND owner !~ '[\x01-\x1f\x7f-\x9f]'),
  last_version_number integer NOT NULL DEFAULT 0
    CONSTRAINT policy_definitions_last_version_number_check CHECK (last_version_number >= 0),
  activation_guard bigint NOT NULL DEFAULT 0
    CONSTRAINT policy_definitions_activation_guard_check CHECK (activation_guard >= 0),
  registered_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT policy_definitions_name_key UNIQUE (name)
);

-- Policy version ----------------------------------------------------------------------------------

-- The scope is columns of the version row, fixed at creation (D3, PE-2): ISO 3166-1 alpha-2
-- country, ISO 3166-2 state whose prefix is the country, then Market and Service Region ids of Home
-- Intelligence. The stored geography path is the set of ancestor columns, so every ancestor of the
-- deepest present level must be present. No trade node is accepted until ADR-0010 is amended. The
-- identifier is v<n>, a per-policy number across all scopes (PE-14), with the label generated from
-- it. effective_to may equal effective_from (an empty window, so PE-16 can close a predecessor
-- scheduled at the same instant). Actors are internal user or system identifiers only (D10).
CREATE TABLE risk.policy_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_definition_id uuid NOT NULL REFERENCES risk.policy_definitions (id),
  version_number integer NOT NULL
    CONSTRAINT policy_versions_version_number_check CHECK (version_number >= 1),
  policy_version text GENERATED ALWAYS AS ('v' || version_number::text) STORED,
  scope_country text CONSTRAINT policy_versions_scope_country_check
    CHECK (scope_country ~ '^[A-Z]{2}$'),
  scope_state text CONSTRAINT policy_versions_scope_state_check
    CHECK (scope_state ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  scope_market_id uuid,
  scope_service_region_id uuid,
  scope_trade_id uuid CONSTRAINT policy_versions_scope_trade_id_check CHECK (scope_trade_id IS NULL),
  state text NOT NULL DEFAULT 'DRAFT' CONSTRAINT policy_versions_state_check
    CHECK (state IN ('DRAFT', 'VALIDATED', 'APPROVED', 'ACTIVE', 'RETIRED')),
  effective_from timestamptz,
  effective_to timestamptz,
  created_by_actor_type text NOT NULL CONSTRAINT policy_versions_created_by_actor_type_check
    CHECK (created_by_actor_type IN ('user', 'system')),
  created_by_actor_id uuid NOT NULL,
  approved_by_actor_type text CONSTRAINT policy_versions_approved_by_actor_type_check
    CHECK (approved_by_actor_type IN ('user', 'system')),
  approved_by_actor_id uuid,
  approved_at timestamptz,
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  retired_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT policy_versions_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT policy_versions_scope_path_check CHECK (
    (scope_state IS NULL OR scope_country IS NOT NULL)
    AND (scope_market_id IS NULL OR scope_state IS NOT NULL)
    AND (scope_service_region_id IS NULL OR scope_market_id IS NOT NULL)
  ),
  CONSTRAINT policy_versions_scope_state_country_check
    CHECK (scope_state IS NULL OR substr(scope_state, 1, 3) = scope_country || '-'),
  CONSTRAINT policy_versions_effective_window_check
    CHECK (effective_to IS NULL OR (effective_from IS NOT NULL AND effective_to >= effective_from)),
  CONSTRAINT policy_versions_active_check
    CHECK (state <> 'ACTIVE' OR (effective_from IS NOT NULL AND activated_at IS NOT NULL)),
  CONSTRAINT policy_versions_approved_by_check CHECK (
    (approved_by_actor_type IS NULL) = (approved_by_actor_id IS NULL)
    AND (approved_by_actor_type IS NULL) = (approved_at IS NULL)
  ),
  CONSTRAINT policy_versions_policy_definition_id_version_number_key
    UNIQUE (policy_definition_id, version_number),
  -- the target of the composite foreign key from policy_decisions (D8)
  CONSTRAINT policy_versions_id_policy_definition_id_key UNIQUE (id, policy_definition_id)
);

-- Lookup by policy, state and window: the FIX-RISK-002 resolution read and the D7 overlap check.
CREATE INDEX policy_versions_resolution_idx
  ON risk.policy_versions (policy_definition_id, state, effective_from, effective_to);

-- The version's parameter values (D4). value is a parameter value or a governed placeholder stored
-- as itself, exactly { "kind": "unresolved", "decision": "<reference>" } with the platform/policy
-- reference grammar, and never replaced by a default (Constitution section 13.6). Kinds against
-- the code definition are FIX-RISK-003's (PE-15).
CREATE TABLE risk.policy_conditions (
  policy_version_id uuid NOT NULL REFERENCES risk.policy_versions (id),
  parameter_name text NOT NULL CONSTRAINT policy_conditions_parameter_name_check
    CHECK (length(parameter_name) <= 64 AND parameter_name ~ '^[a-z][a-zA-Z0-9_]*$'),
  value jsonb NOT NULL CONSTRAINT policy_conditions_value_check CHECK (
    CASE jsonb_typeof(value)
      WHEN 'object' THEN
        value - 'kind' - 'decision' = '{}'::jsonb
        AND jsonb_typeof(value -> 'kind') = 'string'
        AND value ->> 'kind' = 'unresolved'
        AND jsonb_typeof(value -> 'decision') = 'string'
        AND length(value ->> 'decision') <= 64
        AND value ->> 'decision' ~ '^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$'
      ELSE jsonb_typeof(value) IN ('number', 'boolean', 'string', 'array')
    END
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT policy_conditions_pkey PRIMARY KEY (policy_version_id, parameter_name)
);

-- Policy decision ---------------------------------------------------------------------------------

-- The decision record of FIX-PLAT-006 D-5 plus its identifier, service version, request,
-- correlation and causation identifiers and a unique operation identifier (PE-22; ADR-0011 S3).
-- A decision names exactly one version of its policy (composite foreign key); policyName and
-- policyVersion are read back by join. Subject bounds and reason-code grammar are platform/policy's;
-- scope and context are the evaluation snapshots, bounded to 16 KiB each by the aggregate (FD-14
-- statement 2) and holding no personal data (PE-25). Append-only: UPDATE, DELETE and TRUNCATE are
-- refused.
CREATE TABLE risk.policy_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL,
  policy_definition_id uuid NOT NULL,
  policy_version_id uuid NOT NULL,
  subject_type text NOT NULL CONSTRAINT policy_decisions_subject_type_check
    CHECK (length(subject_type) <= 64 AND subject_type ~ '^[a-z][a-z0-9_-]*$'),
  subject_id text NOT NULL CONSTRAINT policy_decisions_subject_id_check
    CHECK (length(subject_id) <= 256 AND subject_id ~ '\S' AND subject_id !~ '[\x01-\x1f\x7f-\x9f]'),
  inputs_scope jsonb NOT NULL CONSTRAINT policy_decisions_inputs_scope_check
    CHECK (jsonb_typeof(inputs_scope) = 'object'),
  inputs_context jsonb NOT NULL,
  outcome text NOT NULL CONSTRAINT policy_decisions_outcome_check
    CHECK (outcome IN ('allow', 'deny', 'review')),
  reason_codes text[] NOT NULL CONSTRAINT policy_decisions_reason_codes_check CHECK (
    cardinality(reason_codes) >= 1
    AND array_ndims(reason_codes) = 1
    AND array_position(reason_codes, NULL) IS NULL
    AND array_to_string(reason_codes, ',')
      ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*(,[A-Z][A-Z0-9]*(_[A-Z0-9]+)*)*$'
  ),
  evaluated_at timestamptz NOT NULL,
  service_version text NOT NULL CONSTRAINT policy_decisions_service_version_check
    CHECK (length(service_version) <= 64 AND service_version ~ '\S'
      AND service_version !~ '[\x01-\x1f\x7f-\x9f]'),
  request_id text CONSTRAINT policy_decisions_request_id_check
    CHECK (length(request_id) <= 256 AND request_id ~ '\S'),
  correlation_id text NOT NULL CONSTRAINT policy_decisions_correlation_id_check
    CHECK (length(correlation_id) <= 256 AND correlation_id ~ '\S'),
  causation_id text CONSTRAINT policy_decisions_causation_id_check
    CHECK (length(causation_id) <= 256 AND causation_id ~ '\S'),
  actor_type text NOT NULL CONSTRAINT policy_decisions_actor_type_check
    CHECK (actor_type IN ('user', 'system')),
  actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT policy_decisions_operation_id_key UNIQUE (operation_id),
  CONSTRAINT policy_decisions_policy_version_fkey FOREIGN KEY (policy_version_id, policy_definition_id)
    REFERENCES risk.policy_versions (id, policy_definition_id)
);

CREATE INDEX policy_decisions_policy_version_idx
  ON risk.policy_decisions (policy_definition_id, policy_version_id);
CREATE INDEX policy_decisions_subject_idx ON risk.policy_decisions (subject_type, subject_id);
CREATE INDEX policy_decisions_evaluated_at_idx ON risk.policy_decisions (evaluated_at);

-- Retention hold ----------------------------------------------------------------------------------

-- A legal or claim hold on another domain's aggregate, held as a plain { type, id } reference with
-- no foreign key (FD-14 statement 5 and F-6). A subject is held while at least one ACTIVE hold names
-- it. No expiry, duration or default period. The reason is minimal text, never document content
-- (specification section 18); its bound is an implementation safety bound, not a business rule.
-- The release fields are present exactly when the hold is RELEASED. placed_at defaults to the
-- database time at the millisecond, the precision the driver reads back, so a release stamped with
-- the placement instant read from the row satisfies released_at >= placed_at.
CREATE TABLE risk.retention_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CONSTRAINT retention_holds_subject_type_check
    CHECK (length(subject_type) <= 64 AND subject_type ~ '^[a-z][a-z0-9_-]*$'),
  subject_id text NOT NULL CONSTRAINT retention_holds_subject_id_check
    CHECK (length(subject_id) <= 256 AND subject_id ~ '\S' AND subject_id !~ '[\x01-\x1f\x7f-\x9f]'),
  kind text NOT NULL CONSTRAINT retention_holds_kind_check CHECK (kind IN ('legal', 'claim')),
  state text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT retention_holds_state_check
    CHECK (state IN ('ACTIVE', 'RELEASED')),
  reason text NOT NULL CONSTRAINT retention_holds_reason_check
    CHECK (length(reason) <= 1000 AND reason ~ '\S' AND reason !~ '[\x01-\x1f\x7f-\x9f]'),
  placed_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  placed_by_actor_type text NOT NULL CONSTRAINT retention_holds_placed_by_actor_type_check
    CHECK (placed_by_actor_type IN ('user', 'system')),
  placed_by_actor_id uuid NOT NULL,
  released_at timestamptz,
  released_by_actor_type text CONSTRAINT retention_holds_released_by_actor_type_check
    CHECK (released_by_actor_type IN ('user', 'system')),
  released_by_actor_id uuid,
  release_reason text CONSTRAINT retention_holds_release_reason_check
    CHECK (length(release_reason) <= 1000 AND release_reason ~ '\S'
      AND release_reason !~ '[\x01-\x1f\x7f-\x9f]'),
  version integer NOT NULL DEFAULT 1 CONSTRAINT retention_holds_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT retention_holds_release_check CHECK (
    (state = 'RELEASED') = (released_at IS NOT NULL)
    AND (state = 'RELEASED') = (released_by_actor_type IS NOT NULL)
    AND (state = 'RELEASED') = (released_by_actor_id IS NOT NULL)
    AND (state = 'RELEASED') = (release_reason IS NOT NULL)
  ),
  CONSTRAINT retention_holds_released_at_check
    CHECK (released_at IS NULL OR released_at >= placed_at)
);

-- isHeld: is any ACTIVE hold naming this subject.
CREATE INDEX retention_holds_active_subject_idx
  ON risk.retention_holds (subject_type, subject_id) WHERE state = 'ACTIVE';

-- Guards (D6, D7) -------------------------------------------------------------------------------

-- No row of the five tables is ever deleted (invariant 3). A row trigger refuses DELETE and a
-- statement trigger TRUNCATE; PostgreSQL itself refuses a plain TRUNCATE of a table another one
-- references, before any trigger fires.
CREATE FUNCTION risk.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- PE-13: once a version leaves DRAFT its policy, number, scope (the stored path included), creator
-- and creation time are fixed, and it never returns to DRAFT, so its content cannot be reopened.
-- The approval is written once: the move to APPROVED sets it after DRAFT, and from then on the
-- approver and approved_at can be neither replaced nor cleared, so the PE-19 evidence of a version
-- that was approved or in force stays as recorded.
-- PE-13 and PE-16: the window may be set until the version is first activated; activated_at is set
-- once; afterwards effective_from is fixed and effective_to may only be shortened (set from null,
-- or lowered), never lengthened or cleared.
CREATE FUNCTION risk.guard_policy_version_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.state <> 'DRAFT' THEN
    IF (NEW.id, NEW.policy_definition_id, NEW.version_number, NEW.scope_country, NEW.scope_state,
        NEW.scope_market_id, NEW.scope_service_region_id, NEW.scope_trade_id,
        NEW.created_by_actor_type, NEW.created_by_actor_id, NEW.created_at)
       IS DISTINCT FROM
       (OLD.id, OLD.policy_definition_id, OLD.version_number, OLD.scope_country, OLD.scope_state,
        OLD.scope_market_id, OLD.scope_service_region_id, OLD.scope_trade_id,
        OLD.created_by_actor_type, OLD.created_by_actor_id, OLD.created_at) THEN
      RAISE EXCEPTION 'risk.policy_versions: the content of a version is fixed once it leaves DRAFT'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_versions_content_immutable';
    END IF;
    IF NEW.state = 'DRAFT' THEN
      RAISE EXCEPTION 'risk.policy_versions: a version that has left DRAFT never returns to it'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_versions_draft_not_reopened';
    END IF;
  END IF;
  IF OLD.approved_at IS NOT NULL
     AND (NEW.approved_by_actor_type, NEW.approved_by_actor_id, NEW.approved_at)
       IS DISTINCT FROM (OLD.approved_by_actor_type, OLD.approved_by_actor_id, OLD.approved_at) THEN
    RAISE EXCEPTION 'risk.policy_versions: the approval of a version is fixed once recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_versions_approval_immutable';
  END IF;
  IF OLD.activated_at IS NOT NULL AND (
    NEW.activated_at IS DISTINCT FROM OLD.activated_at
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR (NEW.effective_to IS DISTINCT FROM OLD.effective_to
        AND (NEW.effective_to IS NULL
             OR (OLD.effective_to IS NOT NULL AND NEW.effective_to > OLD.effective_to)))
  ) THEN
    RAISE EXCEPTION 'risk.policy_versions: after activation only a shortening of effective_to may change the window'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_versions_window_immutable';
  END IF;
  RETURN NEW;
END;
$$;

-- Invariant 3 and PE-13: a value is written only while its version is DRAFT, and a value row never
-- moves to another version or parameter. The parent row is locked FOR SHARE so a concurrent state
-- change waits for this write, or this write sees the changed state.
CREATE FUNCTION risk.guard_policy_condition_write() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_state text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.policy_version_id, NEW.parameter_name, NEW.created_at)
     IS DISTINCT FROM (OLD.policy_version_id, OLD.parameter_name, OLD.created_at) THEN
    RAISE EXCEPTION 'risk.policy_conditions: a value never moves to another version or parameter'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_conditions_immutable';
  END IF;
  SELECT v.state INTO parent_state
  FROM risk.policy_versions AS v
  WHERE v.id = NEW.policy_version_id
  FOR SHARE;
  IF FOUND AND parent_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'risk.policy_conditions: the values of a version are fixed once it leaves DRAFT'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_conditions_immutable';
  END IF;
  -- an unknown version is refused by the foreign key
  RETURN NEW;
END;
$$;

-- A definition's identity, name, owner and registration are fixed; only the version counter, the
-- activation guard and updated_at change.
CREATE FUNCTION risk.guard_policy_definition_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.id, NEW.name, NEW.owner, NEW.registered_at, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.name, OLD.owner, OLD.registered_at, OLD.created_at) THEN
    RAISE EXCEPTION 'risk.policy_definitions: the identity, name, owner and registration of a definition are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_definitions_immutable';
  END IF;
  RETURN NEW;
END;
$$;

-- Decision records are append-only (invariant 6).
CREATE FUNCTION risk.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append-only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- A hold's identity, subject, kind, reason and placement are fixed; state, the release fields,
-- version and updated_at change. While a hold stays RELEASED its release record (who, when, why) is
-- fixed too. Whether RELEASED is terminal, so whether a hold may return to ACTIVE, is a transition
-- rule and FIX-RISK-003's; the release command's audit row (FIX-RISK-002) keeps the record then.
CREATE FUNCTION risk.guard_retention_hold_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.id, NEW.subject_type, NEW.subject_id, NEW.kind, NEW.reason, NEW.placed_at,
      NEW.placed_by_actor_type, NEW.placed_by_actor_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.subject_type, OLD.subject_id, OLD.kind, OLD.reason, OLD.placed_at,
      OLD.placed_by_actor_type, OLD.placed_by_actor_id, OLD.created_at) THEN
    RAISE EXCEPTION 'risk.retention_holds: the subject, kind, reason and placement of a hold are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'retention_holds_immutable';
  END IF;
  IF OLD.state = 'RELEASED' AND NEW.state = 'RELEASED'
     AND (NEW.released_at, NEW.released_by_actor_type, NEW.released_by_actor_id, NEW.release_reason)
       IS DISTINCT FROM
       (OLD.released_at, OLD.released_by_actor_type, OLD.released_by_actor_id, OLD.release_reason) THEN
    RAISE EXCEPTION 'risk.retention_holds: the release record of a released hold is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'retention_holds_release_immutable';
  END IF;
  RETURN NEW;
END;
$$;

-- PE-7(a), D7: at most one ACTIVE version per policy and exact scope at any instant. The bump of
-- the definition row serialises every activation of one policy: under READ COMMITTED a second
-- writer waits for the first and its check then sees the committed version; under REPEATABLE
-- READ or SERIALIZABLE its update of a row changed by a committed concurrent transaction fails
-- with 40001. The check compares the five scope columns with IS NOT DISTINCT FROM (the Global
-- scope is all null) and the windows as half-open ranges, so an empty window overlaps nothing.
-- BEFORE triggers run before the row CHECKs, so an ACTIVE row with no effective_from is left to
-- policy_versions_active_check: tstzrange(NULL, ...) would be unbounded below and the refusal would
-- then depend on whether another version happens to be ACTIVE.
CREATE FUNCTION risk.guard_exclusive_active() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.effective_from IS NULL THEN
    RETURN NEW;
  END IF;
  UPDATE risk.policy_definitions SET activation_guard = activation_guard + 1
  WHERE id = NEW.policy_definition_id;
  PERFORM 1
  FROM risk.policy_versions AS v
  WHERE v.policy_definition_id = NEW.policy_definition_id
    AND v.id <> NEW.id
    AND v.state = 'ACTIVE'
    AND v.scope_country IS NOT DISTINCT FROM NEW.scope_country
    AND v.scope_state IS NOT DISTINCT FROM NEW.scope_state
    AND v.scope_market_id IS NOT DISTINCT FROM NEW.scope_market_id
    AND v.scope_service_region_id IS NOT DISTINCT FROM NEW.scope_service_region_id
    AND v.scope_trade_id IS NOT DISTINCT FROM NEW.scope_trade_id
    AND tstzrange(v.effective_from, v.effective_to, '[)')
      && tstzrange(NEW.effective_from, NEW.effective_to, '[)');
  IF FOUND THEN
    RAISE EXCEPTION 'risk.policy_versions: another ACTIVE version of this policy covers this exact scope in an overlapping window'
      USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'policy_versions_exclusive_active';
  END IF;
  RETURN NEW;
END;
$$;

-- BEFORE triggers of one table fire in name order: on policy_versions the content guard (c) runs
-- before the exclusive-activation guard (e).

CREATE TRIGGER policy_definitions_guard_update
  BEFORE UPDATE ON risk.policy_definitions
  FOR EACH ROW EXECUTE FUNCTION risk.guard_policy_definition_update();

CREATE TRIGGER policy_definitions_reject_delete
  BEFORE DELETE ON risk.policy_definitions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER policy_definitions_reject_truncate
  BEFORE TRUNCATE ON risk.policy_definitions
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER policy_versions_guard_content
  BEFORE UPDATE ON risk.policy_versions
  FOR EACH ROW EXECUTE FUNCTION risk.guard_policy_version_update();

CREATE TRIGGER policy_versions_guard_exclusive_active
  BEFORE INSERT OR UPDATE OF state, effective_from, effective_to, policy_definition_id,
    scope_country, scope_state, scope_market_id, scope_service_region_id, scope_trade_id
  ON risk.policy_versions
  FOR EACH ROW WHEN (NEW.state = 'ACTIVE') EXECUTE FUNCTION risk.guard_exclusive_active();

CREATE TRIGGER policy_versions_reject_delete
  BEFORE DELETE ON risk.policy_versions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER policy_versions_reject_truncate
  BEFORE TRUNCATE ON risk.policy_versions
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER policy_conditions_guard_write
  BEFORE INSERT OR UPDATE ON risk.policy_conditions
  FOR EACH ROW EXECUTE FUNCTION risk.guard_policy_condition_write();

CREATE TRIGGER policy_conditions_reject_delete
  BEFORE DELETE ON risk.policy_conditions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER policy_conditions_reject_truncate
  BEFORE TRUNCATE ON risk.policy_conditions
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER policy_decisions_reject_update
  BEFORE UPDATE ON risk.policy_decisions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER policy_decisions_reject_delete
  BEFORE DELETE ON risk.policy_decisions
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER policy_decisions_reject_truncate
  BEFORE TRUNCATE ON risk.policy_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER retention_holds_guard_update
  BEFORE UPDATE ON risk.retention_holds
  FOR EACH ROW EXECUTE FUNCTION risk.guard_retention_hold_update();

CREATE TRIGGER retention_holds_reject_delete
  BEFORE DELETE ON risk.retention_holds
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER retention_holds_reject_truncate
  BEFORE TRUNCATE ON risk.retention_holds
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

-- Data Architecture section 9 classification of every table ------------------------------------

COMMENT ON TABLE risk.policy_definitions IS 'INTERNAL. One row per declared policy name and owner (FIX-RISK-001; ADR-0010 PE-17): logic, parameters and reasons stay in code; carries the per-policy version counter and the activation guard; never inserted by a migration or seed (PE-21); written only by the Trust & Risk PolicyDefinitionRepository.';
COMMENT ON TABLE risk.policy_versions IS 'INTERNAL. Policy versions with their scope columns (the stored geography path, fixed at creation, PE-2), effective window and PE-12 state; content fixed once a version leaves DRAFT (PE-13); at most one ACTIVE version per policy and exact scope at any instant (PE-7(a)); never deleted; written only by the Trust & Risk PolicyVersionRepository.';
COMMENT ON TABLE risk.policy_conditions IS 'CONFIDENTIAL. Parameter values of a policy version (commercial values), including governed placeholders stored as themselves; written only while the version is DRAFT; never deleted.';
COMMENT ON TABLE risk.policy_decisions IS 'CONFIDENTIAL. Append-only policy decision records (ADR-0010 PE-22) with subject references and evaluation snapshots holding no personal data (PE-25); UPDATE, DELETE and TRUNCATE are rejected; not purged (OD-0010-2 open).';
COMMENT ON TABLE risk.retention_holds IS 'RESTRICTED. Legal and claim holds on a subject reference (FD-14 statement 5 and F-6); a subject is held while at least one ACTIVE hold names it; no expiry; the reason is minimal text, never document content; never deleted.';
