-- 0109_platform-feature-flags.sql (FIX-PLAT-010)
-- owner: platform
--
-- The feature flag store and its governed write path (plan docs/implementation/FIX-PLAT-010-plan.md
-- D-2 to D-9; Initial Deployment Specification section 38: "initial flags can live in PostgreSQL
-- with cached reads"; Data Architecture section 3 lists platform.feature_flags; founder round 27:
-- OD-W9-01 A (the store) and the second-person answer of OD-W9-18; OD-W9-18 A as adopted: every
-- change an audit row with a reason and an expected version, rollback as a new version, no
-- canonical event). The file number is provisional: the lead renumbers it at merge (a file rename
-- and this header line only). Expand only: two tables, their guards, one validation function and
-- one index. Only SQL valid on PostgreSQL 16 and 18. No row is inserted: no flag holds a state,
-- and no default value exists anywhere, until a second person approves a proposed rollout.
--
-- platform.feature_flag_rollouts holds one proposed change of one flag's state: a CHANGE (new
-- rules) or a ROLLBACK (the rules of the version before the current one, restored as a new
-- version). It is born PROPOSED against the version its proposer read (base_version, 0 when the flag
-- has no state yet) and is decided once: APPROVED by a user who is not its proposer (applied_version
-- = base_version + 1), or DECLINED. The reason of each step is its audit row's; this table holds no
-- free text: ids, codes, the rules and instants.
--
-- platform.feature_flags holds the versioned states in the shape resolveFlag reads ({ flag,
-- version, rules }): append only, versions 1, 2, 3 ... per flag with no gap, each row tied by a
-- composite foreign key to the APPROVED rollout that produced it, so no state exists that a second
-- person did not approve. The current state of a flag is its highest version.
--
-- A rule targets only the four attributes of FIX-PLAT-007 D-3 (environment, market, trade, cohort),
-- with an optional integer percentage on an enabled rule (the fifth dimension); the validation
-- function repeats in the database what @fixora/platform-feature-flags checks in code.

CREATE FUNCTION platform.feature_flag_rules_valid(rules jsonb) RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  rule jsonb;
  item record;
BEGIN
  IF rules IS NULL OR jsonb_typeof(rules) <> 'array' OR jsonb_array_length(rules) > 1000 THEN
    RETURN false;
  END IF;
  FOR rule IN SELECT value FROM jsonb_array_elements(rules) LOOP
    IF jsonb_typeof(rule) <> 'object'
      OR jsonb_typeof(rule -> 'target') IS DISTINCT FROM 'object'
      OR jsonb_typeof(rule -> 'enabled') IS DISTINCT FROM 'boolean' THEN
      RETURN false;
    END IF;
    FOR item IN SELECT key FROM jsonb_each(rule) LOOP
      IF item.key NOT IN ('target', 'enabled', 'percentage') THEN
        RETURN false;
      END IF;
    END LOOP;
    FOR item IN SELECT key, value FROM jsonb_each(rule -> 'target') LOOP
      IF item.key NOT IN ('environment', 'market', 'trade', 'cohort')
        OR jsonb_typeof(item.value) <> 'string'
        OR btrim(item.value #>> '{}') = ''
        OR length(item.value #>> '{}') > 64 THEN
        RETURN false;
      END IF;
    END LOOP;
    IF rule ? 'percentage' THEN
      IF (rule ->> 'enabled') <> 'true'
        OR jsonb_typeof(rule -> 'percentage') <> 'number'
        OR (rule ->> 'percentage') !~ '^(0|[1-9][0-9]?|100)$' THEN
        RETURN false;
      END IF;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE TABLE platform.feature_flag_rollouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- a key declared in code (defineFlag: upper snake case, at most 64 characters); the command refuses
  -- a key no package declares, the database repeats only its grammar
  flag text NOT NULL CONSTRAINT feature_flag_rollouts_flag_check
    CHECK (flag ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$' AND length(flag) <= 64),
  kind text NOT NULL CONSTRAINT feature_flag_rollouts_kind_check
    CHECK (kind IN ('CHANGE', 'ROLLBACK')),
  -- the flag version the proposer read: the expected version (0 when the flag has no state)
  base_version integer NOT NULL CONSTRAINT feature_flag_rollouts_base_version_check
    CHECK (base_version >= 0),
  rules jsonb NOT NULL CONSTRAINT feature_flag_rollouts_rules_check
    CHECK (platform.feature_flag_rules_valid(rules)),
  -- a rollback restores the version before the current one, so there must be one
  restores_version integer,
  status text NOT NULL DEFAULT 'PROPOSED' CONSTRAINT feature_flag_rollouts_status_check
    CHECK (status IN ('PROPOSED', 'APPROVED', 'DECLINED')),
  -- internal user ids, no foreign key: identity rows belong to Customer & Identity (R11), as the
  -- actor ids of platform.audit_events
  proposed_by uuid NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  applied_version integer,
  version integer NOT NULL DEFAULT 1 CONSTRAINT feature_flag_rollouts_version_check
    CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feature_flag_rollouts_restores_check CHECK (
    (kind = 'CHANGE' AND restores_version IS NULL)
    OR (kind = 'ROLLBACK' AND base_version >= 2 AND restores_version = base_version - 1)
  ),
  CONSTRAINT feature_flag_rollouts_decision_check CHECK (
    (status = 'PROPOSED') = (decided_by IS NULL AND decided_at IS NULL)
    AND (decided_at IS NULL OR decided_at >= proposed_at)
  ),
  -- founder round 27 (OD-W9-18): a second staff member, different from the proposer, approves
  CONSTRAINT feature_flag_rollouts_second_person_check
    CHECK (status <> 'APPROVED' OR decided_by <> proposed_by),
  -- an approved rollout names the version it became; nothing else does
  CONSTRAINT feature_flag_rollouts_applied_check CHECK (
    (status = 'APPROVED') = (applied_version IS NOT NULL)
    AND (applied_version IS NULL OR applied_version = base_version + 1)
  ),
  -- the target of the composite foreign key of platform.feature_flags
  CONSTRAINT feature_flag_rollouts_applied_key UNIQUE (id, flag, applied_version)
);

-- one open rollout per flag (as one open role change per subject, 0103)
CREATE UNIQUE INDEX feature_flag_rollouts_open_key
  ON platform.feature_flag_rollouts (flag) WHERE status = 'PROPOSED';

CREATE TABLE platform.feature_flags (
  flag text NOT NULL,
  version integer NOT NULL CONSTRAINT feature_flags_version_check CHECK (version >= 1),
  rules jsonb NOT NULL CONSTRAINT feature_flags_rules_check
    CHECK (platform.feature_flag_rules_valid(rules)),
  rollout_id uuid NOT NULL CONSTRAINT feature_flags_rollout_id_key UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feature_flags_pkey PRIMARY KEY (flag, version),
  -- every state is the applied version of an APPROVED rollout of the same flag (applied_version is
  -- set only on approval, by a second person: feature_flag_rollouts_second_person_check)
  CONSTRAINT feature_flags_rollout_fkey FOREIGN KEY (rollout_id, flag, version)
    REFERENCES platform.feature_flag_rollouts (id, flag, applied_version)
);

CREATE FUNCTION platform.feature_flags_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'platform.feature_flags is append-only: % is not permitted', TG_OP
      USING ERRCODE = 'check_violation', CONSTRAINT = 'feature_flags_append_only';
  END IF;
  -- versions follow one another with no gap: a new state is the current version plus one
  IF NEW.version <> COALESCE(
    (SELECT max(f.version) FROM platform.feature_flags f WHERE f.flag = NEW.flag), 0) + 1 THEN
    RAISE EXCEPTION 'platform.feature_flags a new state follows the current version'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'feature_flags_version_sequence';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER feature_flags_guard_insert
  BEFORE INSERT ON platform.feature_flags
  FOR EACH ROW EXECUTE FUNCTION platform.feature_flags_guard();

CREATE TRIGGER feature_flags_reject_update_delete
  BEFORE UPDATE OR DELETE ON platform.feature_flags
  FOR EACH ROW EXECUTE FUNCTION platform.feature_flags_guard();

CREATE TRIGGER feature_flags_reject_truncate
  BEFORE TRUNCATE ON platform.feature_flags
  FOR EACH STATEMENT EXECUTE FUNCTION platform.feature_flags_guard();

CREATE FUNCTION platform.feature_flag_rollouts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'platform.feature_flag_rollouts rows are never deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'feature_flag_rollouts_no_delete';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.flag IS DISTINCT FROM OLD.flag
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.base_version IS DISTINCT FROM OLD.base_version
    OR NEW.rules IS DISTINCT FROM OLD.rules
    OR NEW.restores_version IS DISTINCT FROM OLD.restores_version
    OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
    OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'platform.feature_flag_rollouts identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'feature_flag_rollouts_identity_fixed';
  END IF;
  -- decided once: PROPOSED -> APPROVED or PROPOSED -> DECLINED, the version by exactly one
  IF OLD.status <> 'PROPOSED' OR NEW.status = 'PROPOSED' OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'platform.feature_flag_rollouts a rollout is decided once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'feature_flag_rollouts_decided_once';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER feature_flag_rollouts_guard_update
  BEFORE UPDATE OR DELETE ON platform.feature_flag_rollouts
  FOR EACH ROW EXECUTE FUNCTION platform.feature_flag_rollouts_guard();

CREATE TRIGGER feature_flag_rollouts_reject_truncate
  BEFORE TRUNCATE ON platform.feature_flag_rollouts
  FOR EACH STATEMENT EXECUTE FUNCTION platform.feature_flag_rollouts_guard();

COMMENT ON TABLE platform.feature_flag_rollouts IS
  'INTERNAL. Proposed changes and rollbacks of a feature flag state (FIX-PLAT-010; founder round 27, OD-W9-18): applied only when a staff member who did not propose one approves it. Ids, codes, rules and instants only; the reason is the audit row''s.';

COMMENT ON TABLE platform.feature_flags IS
  'INTERNAL. The versioned states of the feature flags declared in code (FIX-PLAT-010; Initial Deployment Specification section 38), in the shape resolveFlag reads: append only, each the applied version of an approved rollout. Release control, never authority (Architecture Constitution section 13).';
