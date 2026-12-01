-- 0125_growth-campaign-approval.sql (FIX-GROW-002)
-- owner: growth
--
-- Who drafted, which version was validated and who approved it (FIX-GROW-002 plan D-4 to D-6;
-- lead items G-GROW-001-1 and G-GROW-003-3; founder round 27, OD-W9-06: a second staff member,
-- different from the proposer, approves each campaign send, in every environment). The file number
-- is provisional: the lead renumbers it at merge (a file rename and this header line only). Expand
-- only: nullable columns, named constraints, two guard functions and their triggers; no row is
-- written or changed, no column is dropped. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. The drafter of each part a campaign version is built from: the campaign, the version, its
--    audience definition and each of that definition's segments carry `created_by_user_id`, a
--    Customer & Identity staff user by reference (no foreign key, Data Architecture section 10). The
--    columns are nullable so rows written before this migration stay valid; the commands always
--    write them, and the approval guard refuses an approval while any drafter is unknown.
-- 2. `growth.campaigns` records the validated version and its validator, and the approved version
--    and its approver, each written once (G-GROW-003-3). The approved version is the validated one;
--    both are versions of the same campaign (`campaigns_decision_version`, checked by the guard: a
--    foreign key back to campaign_versions would close a reference cycle with
--    campaign_versions.campaign_id, and a version is never deleted). The approver is none of the drafters and not the validator
--    (`campaigns_approver_is_drafter`), checked again here for a writer that bypasses the command.
-- 3. A validated version is frozen (G-GROW-003-3, the first option): it gains no trigger, eligibility
--    or suppression rule and its row is not updated (`<table>_validated`). The campaign row is
--    share-locked first, so a child write racing a validation waits for it and is then refused.
--    The run created at approval freezes it again through the FIX-GROW-001 `*_run_started` guards.
--
-- Nothing here stores a consent, a preference, a contact address, content or an amount.

-- Columns ---------------------------------------------------------------------------------------

ALTER TABLE growth.audience_definitions ADD COLUMN created_by_user_id uuid;
ALTER TABLE growth.segments ADD COLUMN created_by_user_id uuid;
ALTER TABLE growth.campaign_versions ADD COLUMN created_by_user_id uuid;
ALTER TABLE growth.campaigns ADD COLUMN created_by_user_id uuid;
ALTER TABLE growth.campaigns ADD COLUMN validated_version_id uuid;
ALTER TABLE growth.campaigns ADD COLUMN validated_by_user_id uuid;
ALTER TABLE growth.campaigns ADD COLUMN validated_at timestamptz;
ALTER TABLE growth.campaigns ADD COLUMN approved_version_id uuid;
ALTER TABLE growth.campaigns ADD COLUMN approved_by_user_id uuid;
ALTER TABLE growth.campaigns ADD COLUMN approved_at timestamptz;

-- The validation and the approval are each recorded whole: version, person and instant together.
ALTER TABLE growth.campaigns ADD CONSTRAINT campaigns_validation_check
  CHECK ((validated_version_id IS NULL) = (validated_by_user_id IS NULL)
    AND (validated_version_id IS NULL) = (validated_at IS NULL)
    AND (validated_at IS NULL OR isfinite(validated_at)));
ALTER TABLE growth.campaigns ADD CONSTRAINT campaigns_approval_check
  CHECK ((approved_version_id IS NULL) = (approved_by_user_id IS NULL)
    AND (approved_version_id IS NULL) = (approved_at IS NULL)
    AND (approved_at IS NULL OR isfinite(approved_at)));
-- The version approved is the version validated (FIX-GROW-003 review M-1).
ALTER TABLE growth.campaigns ADD CONSTRAINT campaigns_approved_validated_check
  CHECK (approved_version_id IS NULL OR approved_version_id = validated_version_id);
-- OD-W9-06: the approver is not the person who proposed the version for approval.
ALTER TABLE growth.campaigns ADD CONSTRAINT campaigns_second_person_check
  CHECK (approved_by_user_id IS NULL OR approved_by_user_id <> validated_by_user_id);

-- The approval guard ------------------------------------------------------------------------------

-- A campaign is created undecided; the validated version is a version of this campaign. The drafter
-- is fixed once written; the validation and the approval are each written once; an approval is
-- refused while any drafter of the approved version is unknown or is the approver.
CREATE FUNCTION growth.campaigns_approval_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  audience uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.validated_version_id IS NOT NULL OR NEW.approved_version_id IS NOT NULL THEN
      RAISE EXCEPTION 'growth.campaigns a campaign is created undecided'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'campaigns_decision_version';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.validated_version_id IS NULL AND NEW.validated_version_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM growth.campaign_versions v
      WHERE v.id = NEW.validated_version_id AND v.campaign_id = NEW.id) THEN
    RAISE EXCEPTION 'growth.campaigns the validated version is not a version of this campaign'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaigns_decision_version';
  END IF;
  IF OLD.created_by_user_id IS NOT NULL
    AND NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id THEN
    RAISE EXCEPTION 'growth.campaigns the drafter is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaigns_drafter_fixed';
  END IF;
  IF (OLD.validated_version_id IS NOT NULL AND (
      NEW.validated_version_id IS DISTINCT FROM OLD.validated_version_id
      OR NEW.validated_by_user_id IS DISTINCT FROM OLD.validated_by_user_id
      OR NEW.validated_at IS DISTINCT FROM OLD.validated_at))
    OR (OLD.approved_version_id IS NOT NULL AND (
      NEW.approved_version_id IS DISTINCT FROM OLD.approved_version_id
      OR NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id
      OR NEW.approved_at IS DISTINCT FROM OLD.approved_at)) THEN
    RAISE EXCEPTION 'growth.campaigns a validation or an approval is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaigns_decision_fixed';
  END IF;
  IF OLD.approved_by_user_id IS NULL AND NEW.approved_by_user_id IS NOT NULL THEN
    PERFORM growth.require_read_committed(TG_TABLE_NAME);
    SELECT v.audience_definition_id INTO audience
      FROM growth.campaign_versions v WHERE v.id = NEW.approved_version_id;
    -- a version with no audience has no audience or segment drafter to prove: unknown, refused
    IF NEW.created_by_user_id IS NULL
      OR audience IS NULL
      OR EXISTS (SELECT 1 FROM growth.campaign_versions v
        WHERE v.id = NEW.approved_version_id AND v.created_by_user_id IS NULL)
      OR EXISTS (SELECT 1 FROM growth.audience_definitions a
        WHERE a.id = audience AND a.created_by_user_id IS NULL)
      OR EXISTS (SELECT 1 FROM growth.segments s
        WHERE s.audience_definition_id = audience AND s.created_by_user_id IS NULL) THEN
      RAISE EXCEPTION 'growth.campaigns a drafter of the approved version is unknown'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'campaigns_drafter_unknown';
    END IF;
    IF NEW.approved_by_user_id = NEW.created_by_user_id
      OR NEW.approved_by_user_id = NEW.validated_by_user_id
      OR EXISTS (SELECT 1 FROM growth.campaign_versions v
        WHERE v.id = NEW.approved_version_id AND v.created_by_user_id = NEW.approved_by_user_id)
      OR EXISTS (SELECT 1 FROM growth.audience_definitions a
        WHERE a.id = audience AND a.created_by_user_id = NEW.approved_by_user_id)
      OR EXISTS (SELECT 1 FROM growth.segments s
        WHERE s.audience_definition_id = audience AND s.created_by_user_id = NEW.approved_by_user_id) THEN
      RAISE EXCEPTION 'growth.campaigns the approver drafted the approved version'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'campaigns_approver_is_drafter';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaigns_approval_guard_insert
  BEFORE INSERT ON growth.campaigns
  FOR EACH ROW EXECUTE FUNCTION growth.campaigns_approval_guard();
CREATE TRIGGER campaigns_approval_guard_update
  BEFORE UPDATE ON growth.campaigns
  FOR EACH ROW EXECUTE FUNCTION growth.campaigns_approval_guard();

-- The drafter of a version, an audience definition or a segment is fixed: the append-only guards of
-- the definition and the segment already refuse every update; the version's is checked here.
CREATE FUNCTION growth.campaign_versions_drafter_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.created_by_user_id IS NOT NULL
    AND NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id THEN
    RAISE EXCEPTION 'growth.campaign_versions the drafter is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_versions_drafter_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaign_versions_drafter_guard_update
  BEFORE UPDATE ON growth.campaign_versions
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_versions_drafter_guard();

-- The validated version is frozen (G-GROW-003-3) -------------------------------------------------

-- The campaign row is share-locked before the check: a validation in flight holds it, so a child
-- write racing it waits, then reads the committed validation (READ COMMITTED) and is refused.
CREATE FUNCTION growth.campaign_version_validated_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target uuid;
BEGIN
  PERFORM growth.require_read_committed(TG_TABLE_NAME);
  IF TG_TABLE_NAME = 'campaign_versions' THEN
    target := OLD.id;
  ELSE
    target := NEW.campaign_version_id;
  END IF;
  PERFORM 1 FROM growth.campaigns c
    JOIN growth.campaign_versions v ON v.campaign_id = c.id
    WHERE v.id = target FOR SHARE OF c;
  IF EXISTS (SELECT 1 FROM growth.campaigns c WHERE c.validated_version_id = target) THEN
    RAISE EXCEPTION '%.% a validated version is frozen', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_validated';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaign_versions_validated_guard_update
  BEFORE UPDATE ON growth.campaign_versions
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_version_validated_guard();
CREATE TRIGGER campaign_triggers_validated_guard_insert
  BEFORE INSERT ON growth.campaign_triggers
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_version_validated_guard();
CREATE TRIGGER eligibility_rules_validated_guard_insert
  BEFORE INSERT ON growth.eligibility_rules
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_version_validated_guard();
CREATE TRIGGER suppression_rules_validated_guard_insert
  BEFORE INSERT ON growth.suppression_rules
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_version_validated_guard();

CREATE INDEX campaigns_validated_version_idx
  ON growth.campaigns (validated_version_id) WHERE validated_version_id IS NOT NULL;

COMMENT ON COLUMN growth.campaigns.created_by_user_id IS 'INTERNAL: the staff user who created the campaign (OD-W9-06), by reference.';
COMMENT ON COLUMN growth.campaigns.validated_version_id IS 'INTERNAL: the version ValidateCampaign validated (G-GROW-003-3); written once.';
COMMENT ON COLUMN growth.campaigns.validated_by_user_id IS 'INTERNAL: the staff user who validated it and so proposed it for approval (OD-W9-06), by reference.';
COMMENT ON COLUMN growth.campaigns.approved_version_id IS 'INTERNAL: the version ScheduleCampaign approved, the validated one (G-GROW-003-3); written once.';
COMMENT ON COLUMN growth.campaigns.approved_by_user_id IS 'INTERNAL: the second staff member who approved the send (OD-W9-06), by reference; never a drafter.';
COMMENT ON COLUMN growth.campaign_versions.created_by_user_id IS 'INTERNAL: the staff user who created the version with its trigger (OD-W9-06), by reference.';
COMMENT ON COLUMN growth.audience_definitions.created_by_user_id IS 'INTERNAL: the staff user who created the audience definition (OD-W9-06), by reference.';
COMMENT ON COLUMN growth.segments.created_by_user_id IS 'INTERNAL: the staff user who added the segment (OD-W9-06), by reference.';
