-- 0177_platform-business-settings.sql (FIX-MGMT-008 Part 2, G-MGMT-008-1)
-- owner: platform
--
-- The store of the business settings: values staff change that are neither a policy nor a feature
-- flag (ADR-0024; plan docs/implementation/FIX-MGMT-008-part-2-plan.md). One setting exists, the
-- support contact. The file number is provisional: it is renumbered at merge (a file rename and this
-- header line only). Expand only: two tables, their guards, two validation functions and one index.
-- Only SQL valid on PostgreSQL 16 and 18. No row is inserted: no contact is in use until two people
-- took one through the steps.
--
-- platform.business_setting_changes holds one proposed value: a CHANGE (a new value) or a ROLLBACK
-- (the value of the version before the current one). DRAFT -> VALIDATED -> APPROVED -> ACTIVATED, or
-- DECLINED from any of the first three. A person who did not draft it approves it. The reason of
-- each step is its audit row's, never a column here.
--
-- platform.business_settings holds the values that were in use: append only, versions 1, 2, 3 ... per
-- setting with no gap, each tied by a composite foreign key to the ACTIVATED change that made it. The
-- value in use is the highest version.

-- What @fixora/platform-business-settings checks in code, repeated: a phone number and an address a
-- link can be built from, one short line of hours, and a placeholder that nobody can ring or write to.
CREATE FUNCTION platform.business_setting_value_valid(setting text, value jsonb) RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  reserved_phone boolean;
  reserved_email boolean;
BEGIN
  -- a setting without a rule here cannot be stored
  IF setting IS DISTINCT FROM 'SUPPORT_CONTACT' OR value IS NULL OR jsonb_typeof(value) <> 'object' THEN
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(value)) <> 4
    OR jsonb_typeof(value -> 'phone') IS DISTINCT FROM 'string'
    OR jsonb_typeof(value -> 'email') IS DISTINCT FROM 'string'
    OR jsonb_typeof(value -> 'hours') IS DISTINCT FROM 'string'
    OR jsonb_typeof(value -> 'placeholder') IS DISTINCT FROM 'boolean' THEN
    RETURN false;
  END IF;
  IF (value ->> 'phone') !~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$'
    OR length(value ->> 'email') > 254
    OR (value ->> 'email') !~ '^[a-z0-9]+([._-][a-z0-9]+)*@([a-z0-9]+(-+[a-z0-9]+)*\.)+[a-z]{2,24}$'
    OR (value ->> 'hours') !~ '^[A-Za-z0-9][A-Za-z0-9 ,.:;&()-]{1,78}[A-Za-z0-9.)]$' THEN
    RETURN false;
  END IF;
  reserved_phone := (value ->> 'phone') ~ '^\+1[0-9]{3}55501[0-9]{2}$';
  reserved_email := (value ->> 'email') ~ '(\.(example|test|invalid|localhost)|[@.]example\.(com|net|org))$';
  IF (value ->> 'placeholder') = 'true' THEN
    RETURN reserved_phone AND reserved_email;
  END IF;
  RETURN NOT reserved_phone AND NOT reserved_email;
END;
$$;

CREATE TABLE platform.business_setting_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  setting text NOT NULL,
  kind text NOT NULL CONSTRAINT business_setting_changes_kind_check
    CHECK (kind IN ('CHANGE', 'ROLLBACK')),
  -- the version of the setting its author read (0 when none was ever in use)
  base_version integer NOT NULL CONSTRAINT business_setting_changes_base_version_check
    CHECK (base_version >= 0),
  value jsonb NOT NULL,
  restores_version integer,
  status text NOT NULL DEFAULT 'DRAFT' CONSTRAINT business_setting_changes_status_check
    CHECK (status IN ('DRAFT', 'VALIDATED', 'APPROVED', 'ACTIVATED', 'DECLINED')),
  -- internal user ids, no foreign key: identity rows belong to Customer & Identity (ADR-0012 R11)
  drafted_by uuid NOT NULL,
  drafted_at timestamptz NOT NULL DEFAULT now(),
  validated_by uuid,
  validated_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  -- who activated or declined it
  closed_by uuid,
  closed_at timestamptz,
  applied_version integer,
  version integer NOT NULL DEFAULT 1 CONSTRAINT business_setting_changes_version_check
    CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_setting_changes_value_check
    CHECK (platform.business_setting_value_valid(setting, value)),
  CONSTRAINT business_setting_changes_restores_check CHECK (
    (kind = 'CHANGE' AND restores_version IS NULL)
    OR (kind = 'ROLLBACK' AND base_version >= 2 AND restores_version IS NOT NULL
      AND restores_version = base_version - 1)
  ),
  CONSTRAINT business_setting_changes_steps_check CHECK (
    (validated_by IS NULL) = (validated_at IS NULL)
    AND (approved_by IS NULL) = (approved_at IS NULL)
    AND (closed_by IS NULL) = (closed_at IS NULL)
    AND (approved_by IS NULL OR validated_by IS NOT NULL)
    AND CASE status
      WHEN 'DRAFT' THEN validated_by IS NULL AND closed_by IS NULL
      WHEN 'VALIDATED' THEN validated_by IS NOT NULL AND approved_by IS NULL AND closed_by IS NULL
      WHEN 'APPROVED' THEN approved_by IS NOT NULL AND closed_by IS NULL
      WHEN 'ACTIVATED' THEN approved_by IS NOT NULL AND closed_by IS NOT NULL
      ELSE closed_by IS NOT NULL
    END
  ),
  -- a person who did not draft it approves it
  CONSTRAINT business_setting_changes_second_person_check
    CHECK (approved_by IS NULL OR approved_by <> drafted_by),
  CONSTRAINT business_setting_changes_applied_check CHECK (
    (status = 'ACTIVATED') = (applied_version IS NOT NULL)
    AND (applied_version IS NULL OR applied_version = base_version + 1)
  ),
  -- the target of the composite foreign key of platform.business_settings
  CONSTRAINT business_setting_changes_applied_key UNIQUE (id, setting, applied_version)
);

-- one open change per setting
CREATE UNIQUE INDEX business_setting_changes_open_key
  ON platform.business_setting_changes (setting)
  WHERE status IN ('DRAFT', 'VALIDATED', 'APPROVED');

CREATE TABLE platform.business_settings (
  setting text NOT NULL,
  version integer NOT NULL CONSTRAINT business_settings_version_check CHECK (version >= 1),
  value jsonb NOT NULL,
  change_id uuid NOT NULL CONSTRAINT business_settings_change_id_key UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_settings_pkey PRIMARY KEY (setting, version),
  CONSTRAINT business_settings_value_check
    CHECK (platform.business_setting_value_valid(setting, value)),
  CONSTRAINT business_settings_change_fkey FOREIGN KEY (change_id, setting, version)
    REFERENCES platform.business_setting_changes (id, setting, applied_version)
);

CREATE FUNCTION platform.business_settings_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'platform.business_settings is append-only: % is not permitted', TG_OP
      USING ERRCODE = 'check_violation', CONSTRAINT = 'business_settings_append_only';
  END IF;
  IF NEW.version <> COALESCE(
    (SELECT max(s.version) FROM platform.business_settings s WHERE s.setting = NEW.setting), 0) + 1 THEN
    RAISE EXCEPTION 'platform.business_settings a new version follows the current one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'business_settings_version_sequence';
  END IF;
  -- the value in use is the value that was approved
  IF NEW.value IS DISTINCT FROM (
    SELECT c.value FROM platform.business_setting_changes c WHERE c.id = NEW.change_id) THEN
    RAISE EXCEPTION 'platform.business_settings a version holds the value of its change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'business_settings_value_of_change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER business_settings_guard_insert
  BEFORE INSERT ON platform.business_settings
  FOR EACH ROW EXECUTE FUNCTION platform.business_settings_guard();

CREATE TRIGGER business_settings_reject_update_delete
  BEFORE UPDATE OR DELETE ON platform.business_settings
  FOR EACH ROW EXECUTE FUNCTION platform.business_settings_guard();

CREATE TRIGGER business_settings_reject_truncate
  BEFORE TRUNCATE ON platform.business_settings
  FOR EACH STATEMENT EXECUTE FUNCTION platform.business_settings_guard();

CREATE FUNCTION platform.business_setting_changes_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'platform.business_setting_changes rows are never deleted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'business_setting_changes_no_delete';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- every change starts as a draft: no row is born approved
    IF NEW.status <> 'DRAFT' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'platform.business_setting_changes a change starts as a draft'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'business_setting_changes_starts_as_draft';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.setting IS DISTINCT FROM OLD.setting
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.base_version IS DISTINCT FROM OLD.base_version
    OR NEW.value IS DISTINCT FROM OLD.value
    OR NEW.restores_version IS DISTINCT FROM OLD.restores_version
    OR NEW.drafted_by IS DISTINCT FROM OLD.drafted_by
    OR NEW.drafted_at IS DISTINCT FROM OLD.drafted_at
    OR (OLD.validated_by IS NOT NULL AND (NEW.validated_by, NEW.validated_at)
      IS DISTINCT FROM (OLD.validated_by, OLD.validated_at))
    OR (OLD.approved_by IS NOT NULL AND (NEW.approved_by, NEW.approved_at)
      IS DISTINCT FROM (OLD.approved_by, OLD.approved_at)) THEN
    RAISE EXCEPTION 'platform.business_setting_changes what was recorded is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'business_setting_changes_fixed';
  END IF;
  IF NEW.version <> OLD.version + 1 OR (OLD.status, NEW.status) NOT IN (
    ('DRAFT', 'VALIDATED'), ('VALIDATED', 'APPROVED'), ('APPROVED', 'ACTIVATED'),
    ('DRAFT', 'DECLINED'), ('VALIDATED', 'DECLINED'), ('APPROVED', 'DECLINED')) THEN
    RAISE EXCEPTION 'platform.business_setting_changes step not allowed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'business_setting_changes_step';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER business_setting_changes_guard_row
  BEFORE INSERT OR UPDATE OR DELETE ON platform.business_setting_changes
  FOR EACH ROW EXECUTE FUNCTION platform.business_setting_changes_guard();

CREATE TRIGGER business_setting_changes_reject_truncate
  BEFORE TRUNCATE ON platform.business_setting_changes
  FOR EACH STATEMENT EXECUTE FUNCTION platform.business_setting_changes_guard();

COMMENT ON TABLE platform.business_setting_changes IS
  'INTERNAL. Proposed values of a business setting and the steps each went through (FIX-MGMT-008 Part 2, ADR-0024). Ids, codes, the value and instants only; the reason is the audit row''s.';

COMMENT ON TABLE platform.business_settings IS
  'INTERNAL. The versions of each business setting that were in use (FIX-MGMT-008 Part 2, ADR-0024): append only, each the value of an activated change. The highest version is in use. Never a policy, a flag or a secret.';
