-- 0106_growth-foundation.sql (FIX-GROW-001)
-- owner: growth
--
-- The Growth & Demand Orchestration entities Wave 9 uses and the idempotency key, in the growth
-- schema (Growth specification sections 3 to 6, 12, 13 and 18; Data Architecture sections 5 to 10
-- and 25; Architecture Constitution sections 14 and 24; FIX-GROW-001 decisions D-1 to D-26).
-- Written only by the domain's repositories through the caller's Transaction. The aggregates are:
-- the audience definition with its segments; the campaign with its versions and each version's
-- trigger, eligibility rules and suppression rules; the campaign run; the campaign recipient; the
-- attribution; and the lifecycle state. The campaign and recipient states and the lifecycle states
-- are constrained text; the legal moves between them are FIX-GROW-003's: no state-machine trigger
-- exists here.
--
-- What is deliberately not here (founder round 27, 2026-11-28). No offers or promotions table and
-- no amount, price, discount, credit or fee column (OD-W9-08 A: information-only campaigns; the
-- register's placeholder "No offer or promotion table holds an amount; CreateOffer is not built"):
-- no table at all is created for them. No experiment_variants table (OD-W9-11 A: no live
-- experiment; outline A-4: Intelligence owns experiments). No contact address, consent record or
-- communication preference (FD-14 statement 1: they are Customer & Identity's): a recipient is a
-- Customer & Identity user id and, optionally, a Home Intelligence property id, both by reference;
-- consent is read live at decision time and only the instant of that read is kept. No message
-- content, template text or AI output (OD-W9-20 A). No score (OD-W9-26 A). No json, jsonb or bytea
-- column (no free-form query or payload: OD-W9-07's closed allowlist). The one campaign type is the
-- seasonal maintenance reminder (OD-W9-04 (i)); the segment attributes are OD-W9-07's allowlist, and
-- equipment type and past service are refused by their own named CHECK until counsel answers
-- (OD-W9-22). No retention duration (OD-W9-21).
--
-- Invariant 4 (a campaign version is immutable once a run starts) is held by the schema: a version
-- that a run references refuses every UPDATE, and no trigger, eligibility rule or suppression rule
-- can be added to it; an audience definition that a version references refuses new segments. The
-- run insert locks its version row, and a child insert or version update locks it too, so a version
-- change racing a run start waits and is then refused (decision D-26). These guards hold only under
-- READ COMMITTED, the platform's isolation level: after waiting on a lock, a READ COMMITTED statement
-- sees the run the other transaction committed, but a REPEATABLE READ or SERIALIZABLE snapshot taken
-- before that commit would not. So every invariant-4 guard refuses a write made at any other level
-- (`<table>_read_committed`, review m-1); a writer that needs a stronger level is refused, never
-- silently let through.
--
-- Nothing is deleted. Every entity table refuses DELETE and TRUNCATE while OD-W9-21 is open: the
-- records are kept under deferred retention classes and nothing is deleted by a job. Erasure of
-- person-linked rows (campaign_recipients, attributions, lifecycle_states) is FIX-GROW-004's ADR-0017
-- participant, which relaxes exactly the guards it needs by expand migration. Only
-- growth.aggregate_operations, the idempotency keys, has no delete guard, because the expiry
-- operation FIX-GROW-002 exports removes keys 30 days old (FD-14 statement 8). User, property and
-- event ids are bare identifiers of other domains with no foreign key and no cross-schema name (Data
-- Architecture section 10). Classification (Data Architecture section 9) is in the table and column
-- comments. Every CHECK and unique constraint is named so a test can tell which one fired. Only SQL
-- valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- The invariant-4 guards below reason about rows other transactions committed while this one waited
-- on a lock: true only under READ COMMITTED (review m-1). Any other level is refused by name.
CREATE FUNCTION growth.require_read_committed(table_name text) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'growth.% invariant 4 is guarded only under READ COMMITTED, not %', table_name,
      current_setting('transaction_isolation')
      USING ERRCODE = 'check_violation', CONSTRAINT = table_name || '_read_committed';
  END IF;
END;
$$;

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION growth.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on every entity table while OD-W9-21 is open. The test harness
-- drops the schema; it never deletes rows.
CREATE FUNCTION growth.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Audience definition (decision D-7) ------------------------------------------------------------

CREATE TABLE growth.audience_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL CONSTRAINT audience_definitions_display_name_check
    CHECK (char_length(display_name) BETWEEN 1 AND 200 AND display_name ~ '\S'
      AND display_name !~ '[\x01-\x1f\x7f-\x9f]'),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE growth.audience_definitions IS 'INTERNAL: a named audience: the segments every recipient must match (append only; frozen once a campaign version names it).';

-- Segment (OD-W9-07; decision D-7) ---------------------------------------------------------------

CREATE TABLE growth.segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audience_definition_id uuid NOT NULL CONSTRAINT segments_audience_definition_id_fkey
    REFERENCES growth.audience_definitions (id),
  -- OD-W9-07 (founder round 27): the closed allowlist, never a free-form query
  attribute text NOT NULL CONSTRAINT segments_attribute_check
    CHECK (attribute IN (
      'OPEN_SERVICE_REGION', 'MARKETING_CONSENT', 'COMMUNICATION_PREFERENCE', 'EQUIPMENT_TYPE',
      'PAST_SERVICE'
    )),
  -- the value the attribute is matched against: an upper-case code (a channel or category) or a
  -- lowercase uuid (a region or trade reference), never free text, so no address or name can be a
  -- criterion (review m-4); marketing consent has none (the recipient must hold it)
  attribute_value text CONSTRAINT segments_attribute_value_check
    CHECK (attribute_value ~ '^[A-Z][A-Z0-9_]{0,63}$'
      OR attribute_value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT segments_value_presence_check
    CHECK ((attribute = 'MARKETING_CONSENT') = (attribute_value IS NULL)),
  -- OD-W9-07 and OD-W9-22: equipment type and past service stay refused until counsel answers the
  -- purpose-limitation question; an expand migration drops this constraint when it does
  CONSTRAINT segments_attribute_gated_check
    CHECK (attribute NOT IN ('EQUIPMENT_TYPE', 'PAST_SERVICE'))
);

CREATE INDEX segments_audience_definition_idx ON growth.segments (audience_definition_id);

COMMENT ON TABLE growth.segments IS 'INTERNAL: one criterion of an audience: an allowlisted attribute (OD-W9-07) and the reference it is matched against (append only).';

-- Campaign (OD-W9-04; decision D-5) -------------------------------------------------------------

CREATE TABLE growth.campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- OD-W9-04 (founder round 27): the seasonal maintenance reminder is the only campaign type
  campaign_type text NOT NULL CONSTRAINT campaigns_campaign_type_check
    CHECK (campaign_type IN ('SEASONAL_MAINTENANCE_REMINDER')),
  display_name text NOT NULL CONSTRAINT campaigns_display_name_check
    CHECK (char_length(display_name) BETWEEN 1 AND 200 AND display_name ~ '\S'
      AND display_name !~ '[\x01-\x1f\x7f-\x9f]'),
  state text NOT NULL DEFAULT 'DRAFT' CONSTRAINT campaigns_state_check
    CHECK (state IN (
      'DRAFT', 'VALIDATED', 'SCHEDULED', 'RUNNING', 'PAUSED', 'COMPLETED', 'CANCELLED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT campaigns_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX campaigns_state_changed_idx ON growth.campaigns (state, state_changed_at);

-- What kind of campaign it is is fixed once it exists. The name, the state, its time, the version
-- and updated_at move.
CREATE FUNCTION growth.campaigns_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.campaign_type IS DISTINCT FROM OLD.campaign_type
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'growth.campaigns identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaigns_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaigns_guard_update
  BEFORE UPDATE ON growth.campaigns
  FOR EACH ROW EXECUTE FUNCTION growth.campaigns_guard();

COMMENT ON TABLE growth.campaigns IS 'INTERNAL: a staff-built campaign of the one decided type and its state (no amount, no content).';

-- Campaign version (invariant 4; decision D-6) ---------------------------------------------------

CREATE TABLE growth.campaign_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL CONSTRAINT campaign_versions_campaign_id_fkey
    REFERENCES growth.campaigns (id),
  version_number integer NOT NULL CONSTRAINT campaign_versions_version_number_check
    CHECK (version_number >= 1),
  -- who the version is for; set while the version is a draft, fixed once a run references it
  audience_definition_id uuid CONSTRAINT campaign_versions_audience_definition_id_fkey
    REFERENCES growth.audience_definitions (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaign_versions_number_key UNIQUE (campaign_id, version_number),
  -- the target of the run's "a version of the same campaign" key
  CONSTRAINT campaign_versions_id_campaign_key UNIQUE (id, campaign_id)
);

CREATE INDEX campaign_versions_audience_definition_idx
  ON growth.campaign_versions (audience_definition_id) WHERE audience_definition_id IS NOT NULL;

-- Invariant 4: a version that a run references is immutable. Naming an audience definition locks
-- that definition against a concurrent segment insert (FOR UPDATE conflicts with the segment
-- guard's FOR SHARE), so a definition never gains a segment after a version names it.
CREATE FUNCTION growth.campaign_versions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM growth.require_read_committed(TG_TABLE_NAME);
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
      OR NEW.version_number IS DISTINCT FROM OLD.version_number
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'growth.campaign_versions identity columns are fixed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_versions_identity_fixed';
    END IF;
    IF EXISTS (SELECT 1 FROM growth.campaign_runs WHERE campaign_version_id = OLD.id) THEN
      RAISE EXCEPTION 'growth.campaign_versions a version a run references is immutable'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_versions_run_started';
    END IF;
  END IF;
  IF NEW.audience_definition_id IS NOT NULL THEN
    PERFORM 1 FROM growth.audience_definitions WHERE id = NEW.audience_definition_id FOR UPDATE;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaign_versions_guard_write
  BEFORE INSERT OR UPDATE ON growth.campaign_versions
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_versions_guard();

COMMENT ON TABLE growth.campaign_versions IS 'INTERNAL: a numbered version of a campaign: the audience it is for and, as children, its trigger and rules; immutable once a run references it (invariant 4).';

-- An audience definition gains no segment once a campaign version names it: the definition row is
-- locked FOR SHARE first, so a version naming it concurrently waits or is waited for.
CREATE FUNCTION growth.segments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM growth.require_read_committed(TG_TABLE_NAME);
  PERFORM 1 FROM growth.audience_definitions WHERE id = NEW.audience_definition_id FOR SHARE;
  IF EXISTS (
    SELECT 1 FROM growth.campaign_versions WHERE audience_definition_id = NEW.audience_definition_id
  ) THEN
    RAISE EXCEPTION 'growth.segments the audience definition is in use'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'segments_definition_in_use';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER segments_guard_insert
  BEFORE INSERT ON growth.segments
  FOR EACH ROW EXECUTE FUNCTION growth.segments_guard();

-- A version that a run references gains no trigger or rule (invariant 4). The version row is locked
-- FOR SHARE first: a run start holds it FOR UPDATE, so a child insert racing a run start waits for
-- the run and then sees it.
CREATE FUNCTION growth.campaign_version_children_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM growth.require_read_committed(TG_TABLE_NAME);
  PERFORM 1 FROM growth.campaign_versions WHERE id = NEW.campaign_version_id FOR SHARE;
  IF EXISTS (SELECT 1 FROM growth.campaign_runs WHERE campaign_version_id = NEW.campaign_version_id) THEN
    RAISE EXCEPTION '%.% a version a run references is immutable', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_run_started';
  END IF;
  RETURN NEW;
END;
$$;

-- Campaign trigger (OD-W9-04; decision D-8) -----------------------------------------------------

CREATE TABLE growth.campaign_triggers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_version_id uuid NOT NULL CONSTRAINT campaign_triggers_campaign_version_id_fkey
    REFERENCES growth.campaign_versions (id),
  -- OD-W9-04 (i): staff pick the date per run; event triggers have no producer (outline G-8)
  trigger_type text NOT NULL CONSTRAINT campaign_triggers_trigger_type_check
    CHECK (trigger_type IN ('STAFF_SCHEDULED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- one trigger per version
  CONSTRAINT campaign_triggers_version_key UNIQUE (campaign_version_id)
);

COMMENT ON TABLE growth.campaign_triggers IS 'INTERNAL: what starts a run of a campaign version (staff scheduling only; append only).';

-- Eligibility and suppression rules (decision D-9) -----------------------------------------------

CREATE TABLE growth.eligibility_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_version_id uuid NOT NULL CONSTRAINT eligibility_rules_campaign_version_id_fkey
    REFERENCES growth.campaign_versions (id),
  -- an opaque code of a pure rule (FIX-GROW-003); no list is seeded and no query is stored
  rule_code text NOT NULL CONSTRAINT eligibility_rules_rule_code_check
    CHECK (rule_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eligibility_rules_version_rule_key UNIQUE (campaign_version_id, rule_code)
);

COMMENT ON TABLE growth.eligibility_rules IS 'INTERNAL: a rule a candidate must pass to become eligible for a campaign version, by code (append only).';

CREATE TABLE growth.suppression_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_version_id uuid NOT NULL CONSTRAINT suppression_rules_campaign_version_id_fkey
    REFERENCES growth.campaign_versions (id),
  rule_code text NOT NULL CONSTRAINT suppression_rules_rule_code_check
    CHECK (rule_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT suppression_rules_version_rule_key UNIQUE (campaign_version_id, rule_code)
);

COMMENT ON TABLE growth.suppression_rules IS 'INTERNAL: a rule that suppresses a recipient of a campaign version, by code (append only).';

-- Campaign run (decision D-10) ------------------------------------------------------------------

CREATE TABLE growth.campaign_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL,
  campaign_version_id uuid NOT NULL,
  -- OD-W9-04 (i): the date staff pick for this run
  scheduled_for timestamptz NOT NULL CONSTRAINT campaign_runs_scheduled_for_check
    CHECK (isfinite(scheduled_for)),
  started_at timestamptz,
  ended_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT campaign_runs_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- the run uses a version of its own campaign
  CONSTRAINT campaign_runs_version_fkey FOREIGN KEY (campaign_version_id, campaign_id)
    REFERENCES growth.campaign_versions (id, campaign_id),
  CONSTRAINT campaign_runs_started_check CHECK (started_at IS NULL OR isfinite(started_at)),
  CONSTRAINT campaign_runs_ended_check
    CHECK (ended_at IS NULL OR (started_at IS NOT NULL AND isfinite(ended_at)
      AND ended_at >= started_at))
);

CREATE INDEX campaign_runs_campaign_idx ON growth.campaign_runs (campaign_id);
CREATE INDEX campaign_runs_version_idx ON growth.campaign_runs (campaign_version_id);
CREATE INDEX campaign_runs_scheduled_idx ON growth.campaign_runs (scheduled_for) WHERE started_at IS NULL;

-- A run start locks its version (invariant 4; decision D-26). What a run is of is fixed; its start
-- and end are written once.
CREATE FUNCTION growth.campaign_runs_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM growth.require_read_committed(TG_TABLE_NAME);
    PERFORM 1 FROM growth.campaign_versions WHERE id = NEW.campaign_version_id FOR UPDATE;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
    OR NEW.campaign_version_id IS DISTINCT FROM OLD.campaign_version_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'growth.campaign_runs identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_runs_identity_fixed';
  END IF;
  IF (OLD.started_at IS NOT NULL AND NEW.started_at IS DISTINCT FROM OLD.started_at)
    OR (OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at) THEN
    RAISE EXCEPTION 'growth.campaign_runs a start or an end is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_runs_progress_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaign_runs_guard_write
  BEFORE INSERT OR UPDATE ON growth.campaign_runs
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_runs_guard();

CREATE TRIGGER campaign_triggers_guard_insert
  BEFORE INSERT ON growth.campaign_triggers
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_version_children_guard();
CREATE TRIGGER eligibility_rules_guard_insert
  BEFORE INSERT ON growth.eligibility_rules
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_version_children_guard();
CREATE TRIGGER suppression_rules_guard_insert
  BEFORE INSERT ON growth.suppression_rules
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_version_children_guard();

COMMENT ON TABLE growth.campaign_runs IS 'INTERNAL: one run of a campaign version: the date staff picked, when it started and ended.';

-- Campaign recipient (invariants 1 and 2; FD-14 statement 1; decision D-11) ---------------------

CREATE TABLE growth.campaign_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_run_id uuid NOT NULL CONSTRAINT campaign_recipients_campaign_run_id_fkey
    REFERENCES growth.campaign_runs (id),
  -- the person: a Customer & Identity user, by reference; never a contact address
  recipient_user_id uuid NOT NULL,
  -- the home the message is about: a Home Intelligence property, by reference
  property_id uuid,
  state text NOT NULL DEFAULT 'CANDIDATE' CONSTRAINT campaign_recipients_state_check
    CHECK (state IN (
      'CANDIDATE', 'ELIGIBLE', 'SEND_REQUESTED', 'SENT', 'CONVERTED', 'SUPPRESSED', 'INELIGIBLE',
      'FAILED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  -- suppression evidence (OD-W9-21; specification section 18): why, as an opaque code
  reason_code text CONSTRAINT campaign_recipients_reason_code_check
    CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- invariant 2: the instant consent, preference and suppression were read live before the send
  -- request; the read itself stays Customer & Identity's
  consent_checked_at timestamptz CONSTRAINT campaign_recipients_consent_checked_at_check
    CHECK (isfinite(consent_checked_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- one recipient per person per run: a person is asked to be sent to once per run
  CONSTRAINT campaign_recipients_run_user_key UNIQUE (campaign_run_id, recipient_user_id),
  -- a terminal refusal names its reason, and only a refusal does
  CONSTRAINT campaign_recipients_reason_check
    CHECK ((state IN ('SUPPRESSED', 'INELIGIBLE', 'FAILED')) = (reason_code IS NOT NULL)),
  -- invariant 2 shaped in storage: no send request without the instant of the live read
  CONSTRAINT campaign_recipients_consent_check
    CHECK (state NOT IN ('SEND_REQUESTED', 'SENT', 'CONVERTED') OR consent_checked_at IS NOT NULL)
);

CREATE INDEX campaign_recipients_run_state_idx
  ON growth.campaign_recipients (campaign_run_id, state, state_changed_at);
CREATE INDEX campaign_recipients_user_idx ON growth.campaign_recipients (recipient_user_id);

-- Whom and in which run is fixed. Only the state, its time, the reason and updated_at move; the
-- consent-read instant is written once (review m-2): once set it never changes or clears.
CREATE FUNCTION growth.campaign_recipients_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.campaign_run_id IS DISTINCT FROM OLD.campaign_run_id
    OR NEW.recipient_user_id IS DISTINCT FROM OLD.recipient_user_id
    OR NEW.property_id IS DISTINCT FROM OLD.property_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'growth.campaign_recipients identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_recipients_identity_fixed';
  END IF;
  IF OLD.consent_checked_at IS NOT NULL
    AND NEW.consent_checked_at IS DISTINCT FROM OLD.consent_checked_at THEN
    RAISE EXCEPTION 'growth.campaign_recipients the consent-read instant is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'campaign_recipients_consent_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER campaign_recipients_guard_update
  BEFORE UPDATE ON growth.campaign_recipients
  FOR EACH ROW EXECUTE FUNCTION growth.campaign_recipients_guard();

COMMENT ON TABLE growth.campaign_recipients IS 'CONFIDENTIAL: one person considered by a campaign run, by reference, and where they stand (no contact address, no consent record).';
COMMENT ON COLUMN growth.campaign_recipients.recipient_user_id IS 'CONFIDENTIAL: the Customer & Identity user, by reference (no foreign key); erased by the FIX-GROW-004 participant; never logged.';
COMMENT ON COLUMN growth.campaign_recipients.property_id IS 'CONFIDENTIAL: the Home Intelligence property, by reference (no foreign key); erased by the FIX-GROW-004 participant; never logged.';

-- Attribution (invariant 5; OD-W9-10; decision D-12) --------------------------------------------

CREATE TABLE growth.attributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_recipient_id uuid NOT NULL CONSTRAINT attributions_campaign_recipient_id_fkey
    REFERENCES growth.campaign_recipients (id),
  -- the canonical event observed after the campaign: by reference (no foreign key)
  source_event_id uuid NOT NULL,
  -- its type, as an opaque code: which events count is FIX-GROW-004's (OD-W9-10 placeholder)
  source_event_type text NOT NULL CONSTRAINT attributions_source_event_type_check
    CHECK (source_event_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  occurred_at timestamptz NOT NULL CONSTRAINT attributions_occurred_at_check
    CHECK (isfinite(occurred_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- one fact per event per recipient: a redelivered event records nothing new
  CONSTRAINT attributions_event_key UNIQUE (campaign_recipient_id, source_event_id)
);

COMMENT ON TABLE growth.attributions IS 'CONFIDENTIAL: a derived fact linking a campaign recipient to a later canonical event; never changes the event''s own record (invariant 5; append only).';
COMMENT ON COLUMN growth.attributions.source_event_id IS 'INTERNAL: the canonical event observed, by reference (no foreign key).';

-- Lifecycle state (OD-W9-26 A; decision D-13) ---------------------------------------------------

CREATE TABLE growth.lifecycle_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the person: a Customer & Identity user, by reference
  user_id uuid NOT NULL,
  -- OD-W9-26 A: only states derivable from registered events; never a score
  state text NOT NULL CONSTRAINT lifecycle_states_state_check
    CHECK (state IN (
      'REGISTERED', 'PROPERTY_CREATED', 'FIRST_DIAGNOSIS', 'FIRST_SERVICE_REQUEST',
      'FIRST_COMPLETED_JOB'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- one lifecycle state per person
  CONSTRAINT lifecycle_states_user_key UNIQUE (user_id)
);

CREATE INDEX lifecycle_states_state_idx ON growth.lifecycle_states (state, state_changed_at);

CREATE FUNCTION growth.lifecycle_states_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'growth.lifecycle_states identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'lifecycle_states_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER lifecycle_states_guard_update
  BEFORE UPDATE ON growth.lifecycle_states
  FOR EACH ROW EXECUTE FUNCTION growth.lifecycle_states_guard();

COMMENT ON TABLE growth.lifecycle_states IS 'CONFIDENTIAL: where one person stands in the lifecycle, derived from registered events (OD-W9-26 A; never a score).';
COMMENT ON COLUMN growth.lifecycle_states.user_id IS 'CONFIDENTIAL: the Customer & Identity user, by reference (no foreign key); erased by the FIX-GROW-004 participant; never logged.';

-- Append-only and no-delete guards (decisions D-1, D-17) -----------------------------------------

CREATE TRIGGER audience_definitions_append_only
  BEFORE UPDATE OR DELETE ON growth.audience_definitions
  FOR EACH ROW EXECUTE FUNCTION growth.reject_append_only_change();
CREATE TRIGGER audience_definitions_no_truncate
  BEFORE TRUNCATE ON growth.audience_definitions
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_append_only_change();

CREATE TRIGGER segments_append_only
  BEFORE UPDATE OR DELETE ON growth.segments
  FOR EACH ROW EXECUTE FUNCTION growth.reject_append_only_change();
CREATE TRIGGER segments_no_truncate
  BEFORE TRUNCATE ON growth.segments
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_append_only_change();

CREATE TRIGGER campaign_triggers_append_only
  BEFORE UPDATE OR DELETE ON growth.campaign_triggers
  FOR EACH ROW EXECUTE FUNCTION growth.reject_append_only_change();
CREATE TRIGGER campaign_triggers_no_truncate
  BEFORE TRUNCATE ON growth.campaign_triggers
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_append_only_change();

CREATE TRIGGER eligibility_rules_append_only
  BEFORE UPDATE OR DELETE ON growth.eligibility_rules
  FOR EACH ROW EXECUTE FUNCTION growth.reject_append_only_change();
CREATE TRIGGER eligibility_rules_no_truncate
  BEFORE TRUNCATE ON growth.eligibility_rules
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_append_only_change();

CREATE TRIGGER suppression_rules_append_only
  BEFORE UPDATE OR DELETE ON growth.suppression_rules
  FOR EACH ROW EXECUTE FUNCTION growth.reject_append_only_change();
CREATE TRIGGER suppression_rules_no_truncate
  BEFORE TRUNCATE ON growth.suppression_rules
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_append_only_change();

CREATE TRIGGER attributions_append_only
  BEFORE UPDATE OR DELETE ON growth.attributions
  FOR EACH ROW EXECUTE FUNCTION growth.reject_append_only_change();
CREATE TRIGGER attributions_no_truncate
  BEFORE TRUNCATE ON growth.attributions
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_append_only_change();

CREATE TRIGGER campaigns_no_delete
  BEFORE DELETE ON growth.campaigns
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete();
CREATE TRIGGER campaigns_no_truncate
  BEFORE TRUNCATE ON growth.campaigns
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_delete();

CREATE TRIGGER campaign_versions_no_delete
  BEFORE DELETE ON growth.campaign_versions
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete();
CREATE TRIGGER campaign_versions_no_truncate
  BEFORE TRUNCATE ON growth.campaign_versions
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_delete();

CREATE TRIGGER campaign_runs_no_delete
  BEFORE DELETE ON growth.campaign_runs
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete();
CREATE TRIGGER campaign_runs_no_truncate
  BEFORE TRUNCATE ON growth.campaign_runs
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_delete();

CREATE TRIGGER campaign_recipients_no_delete
  BEFORE DELETE ON growth.campaign_recipients
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete();
CREATE TRIGGER campaign_recipients_no_truncate
  BEFORE TRUNCATE ON growth.campaign_recipients
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_delete();

CREATE TRIGGER lifecycle_states_no_delete
  BEFORE DELETE ON growth.lifecycle_states
  FOR EACH ROW EXECUTE FUNCTION growth.reject_delete();
CREATE TRIGGER lifecycle_states_no_truncate
  BEFORE TRUNCATE ON growth.lifecycle_states
  FOR EACH STATEMENT EXECUTE FUNCTION growth.reject_delete();

-- Idempotency key (D-14): 30 days by FD-14 statement 8; its class is activated by FIX-GROW-002 ---

CREATE TABLE growth.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN (
      'AudienceDefinition', 'Campaign', 'CampaignRun', 'CampaignRecipient', 'Attribution',
      'LifecycleState'
    )),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON growth.aggregate_operations (recorded_at);

COMMENT ON TABLE growth.aggregate_operations IS 'INTERNAL: stored idempotency keys of the Growth commands (aggregate, operation id, command name); kept 30 days after recorded_at once FIX-GROW-002 activates the class (FD-14 statement 8).';
