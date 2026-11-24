-- 0059_engagement-foundation.sql (FIX-ENG-001)
-- owner: engagement
--
-- The Engagement entities Wave 7 uses, in the engagement schema (Engagement Domain Specification
-- sections 3 to 6, 12, 13 and 18; Data Architecture sections 5 to 10, 13, 15 and 25; Architecture
-- Constitution section 3; FIX-ENG-001 decisions D-1 to D-25). Written only by the domain's
-- repositories through the caller's Transaction. The aggregates are: the message template with its
-- immutable versions; the notification with its delivery attempts; the review; the suppression;
-- and the projection of Customer & Identity's communication preferences. The notification and
-- review states are constrained text with the values of specification section 5 that apply; the
-- legal moves between them are FIX-ENG-003's: no state-machine trigger exists here.
--
-- What is deliberately not here (founder round 19, 2026-11-23). No Conversation or Message table
-- (OD-W7-11 is open; its placeholder is "no conversation table, command or route"). No Referral
-- table (OD-W7-06: referrals move to Wave 9 with Growth). The channels are IN_APP and EMAIL only
-- (OD-W7-03 option B): no text message, no phone push, no value, column or table for them. Email
-- stays switched off until counsel answers and a provider is chosen; that switch is composition, not
-- schema, and nothing here depends on a provider: a provider reference is opaque adapter metadata,
-- never a key (invariant 5). No column holds an email address, a phone number or any contact
-- address (outline G-5: Customer & Identity owns them, FIX-ID-008): recipients are user references.
-- Reviews are private feedback to Fixora only (OD-W7-06 option A): no score, rating or star column,
-- nothing published, no technician column; one request per job. No MODERATED state: no moderation
-- flow for private feedback is decided (handed to FIX-ENG-003). The answers wait for the founder's
-- questions (OD-ENG-001-01): no answer column, and no review can be SUBMITTED yet. No rendered content, no
-- message variables, no scheduled time, no quiet hours and no frequency (OD-W7-13, OD-W7-10). No
-- retention duration (OD-W7-14), role, permission, membership (ADR-0012 R8), price or payment.
--
-- Nothing is deleted yet. No row of the seven entity tables may be deleted while OD-W7-14 (retention
-- of engagement records, founder with counsel) is open: the records are kept under deferred retention
-- classes. Account erasure (ADR-0017) is a separate path: FIX-ENG-004's erasure participant relaxes
-- the specific guards it needs by an expand migration; until it exists, account erasure must not be
-- activated for real users (docs/runbooks/account-erasure.md). Only engagement.aggregate_operations, the idempotency keys, has no delete guard, because
-- the expiry operation FIX-ENG-004 exports removes keys 30 days old (FD-14 statement 8). Template
-- versions, delivery attempts' results and submitted reviews are written once. User, work-order,
-- related-record and event ids are bare identifiers of other domains with no foreign key and no
-- cross-schema name (Data Architecture section 10). Classification (Data Architecture section 9) is
-- in the table and column comments. Every CHECK and unique constraint is named so a test can tell
-- which one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION engagement.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on the roots and the projection: nothing is deleted while
-- OD-W7-14 is open and before FIX-ENG-004's ADR-0017 erasure participant exists. The test harness drops the schema; it never deletes rows.
CREATE FUNCTION engagement.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Message template (specification section 3, invariant 4; decision D-5) -------------------------

CREATE TABLE engagement.message_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- opaque key; no catalogue is seeded (OD-W7-18 is FIX-ENG-002's)
  template_key text NOT NULL CONSTRAINT message_templates_template_key_check
    CHECK (template_key ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- OD-W7-03 option B: in-app plus email, nothing else
  channel text NOT NULL CONSTRAINT message_templates_channel_check
    CHECK (channel IN ('IN_APP', 'EMAIL')),
  version integer NOT NULL DEFAULT 1 CONSTRAINT message_templates_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT message_templates_key_channel_key UNIQUE (template_key, channel),
  -- the target of the "a version has its template's channel" foreign key below
  CONSTRAINT message_templates_id_channel_key UNIQUE (id, channel)
);

-- A template's key and channel are fixed once it exists; only its version and updated_at move.
CREATE FUNCTION engagement.message_templates_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.template_key IS DISTINCT FROM OLD.template_key
    OR NEW.channel IS DISTINCT FROM OLD.channel
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.message_templates identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'message_templates_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER message_templates_guard_update
  BEFORE UPDATE ON engagement.message_templates
  FOR EACH ROW EXECUTE FUNCTION engagement.message_templates_guard();

CREATE TRIGGER message_templates_no_delete
  BEFORE DELETE ON engagement.message_templates
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete();

CREATE TRIGGER message_templates_no_truncate
  BEFORE TRUNCATE ON engagement.message_templates
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.message_templates IS 'INTERNAL: a Fixora message template, one per key and channel (no recipient data).';

-- Template version (invariant 4; Data Architecture section 7; decision D-5) ---------------------

CREATE TABLE engagement.template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_template_id uuid NOT NULL,
  -- the template's channel, held equal by the composite foreign key
  channel text NOT NULL CONSTRAINT template_versions_channel_check
    CHECK (channel IN ('IN_APP', 'EMAIL')),
  version_number integer NOT NULL CONSTRAINT template_versions_version_number_check
    CHECK (version_number >= 1),
  -- one line: no control character at all
  subject_text text CONSTRAINT template_versions_subject_text_check
    CHECK (char_length(subject_text) BETWEEN 1 AND 200 AND subject_text ~ '\S'
      AND subject_text !~ '[\x01-\x1f\x7f]'),
  body_text text NOT NULL CONSTRAINT template_versions_body_text_check
    CHECK (char_length(body_text) BETWEEN 1 AND 4000 AND body_text ~ '\S'
      AND body_text !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT template_versions_number_key UNIQUE (message_template_id, version_number),
  -- the target of the "a notification renders a version of its own channel" foreign key below
  CONSTRAINT template_versions_id_channel_key UNIQUE (id, channel),
  CONSTRAINT template_versions_template_channel_fkey FOREIGN KEY (message_template_id, channel)
    REFERENCES engagement.message_templates (id, channel)
);

COMMENT ON TABLE engagement.template_versions IS 'INTERNAL: immutable, numbered versions of a template''s Fixora-authored wording (append only), so every send is reproducible (invariant 4).';
COMMENT ON COLUMN engagement.template_versions.subject_text IS 'INTERNAL: Fixora-authored wording (counsel approves wording before real users, OD-W7-13); never holds recipient data; never logged.';
COMMENT ON COLUMN engagement.template_versions.body_text IS 'INTERNAL: Fixora-authored wording (counsel approves wording before real users, OD-W7-13); never holds recipient data; never logged.';

-- Notification (specification sections 3 and 5; decision D-6) ----------------------------------

CREATE TABLE engagement.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Customer & Identity user: by reference, never an address (outline G-5)
  recipient_user_id uuid NOT NULL,
  -- opaque code; the catalogue is FIX-ENG-002's (OD-W7-18)
  notification_type text NOT NULL CONSTRAINT notifications_notification_type_check
    CHECK (notification_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  channel text NOT NULL CONSTRAINT notifications_channel_check
    CHECK (channel IN ('IN_APP', 'EMAIL')),
  -- invariant 4: the version rendered, of the notification's own channel
  template_version_id uuid NOT NULL,
  -- the record the notice is about, in any domain: by reference (both or neither)
  related_record_type text CONSTRAINT notifications_related_record_type_check
    CHECK (related_record_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  related_record_id uuid,
  -- the canonical event that caused it, when one did: by reference
  source_event_id uuid,
  state text NOT NULL DEFAULT 'CREATED' CONSTRAINT notifications_state_check
    CHECK (state IN (
      'CREATED', 'QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'RETRYING', 'FAILED_FINAL'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT notifications_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_template_version_fkey FOREIGN KEY (template_version_id, channel)
    REFERENCES engagement.template_versions (id, channel),
  CONSTRAINT notifications_related_record_check
    CHECK ((related_record_type IS NULL) = (related_record_id IS NULL))
);

CREATE INDEX notifications_recipient_created_idx
  ON engagement.notifications (recipient_user_id, created_at);
CREATE INDEX notifications_state_changed_idx ON engagement.notifications (state, state_changed_at);

-- one event yields one notice per recipient, type and channel: a duplicate delivery conflicts
CREATE UNIQUE INDEX notifications_source_event_key
  ON engagement.notifications (source_event_id, recipient_user_id, notification_type, channel)
  WHERE source_event_id IS NOT NULL;

-- Who is told what, through which template and why is fixed once it exists. Only the state, its
-- time, the version and updated_at move.
CREATE FUNCTION engagement.notifications_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.recipient_user_id IS DISTINCT FROM OLD.recipient_user_id
    OR NEW.notification_type IS DISTINCT FROM OLD.notification_type
    OR NEW.channel IS DISTINCT FROM OLD.channel
    OR NEW.template_version_id IS DISTINCT FROM OLD.template_version_id
    OR NEW.related_record_type IS DISTINCT FROM OLD.related_record_type
    OR NEW.related_record_id IS DISTINCT FROM OLD.related_record_id
    OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.notifications identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_guard_update
  BEFORE UPDATE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.notifications_guard();

CREATE TRIGGER notifications_no_delete
  BEFORE DELETE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete();

CREATE TRIGGER notifications_no_truncate
  BEFORE TRUNCATE ON engagement.notifications
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.notifications IS 'CONFIDENTIAL: a transactional notice to one user on one channel (customer and service context by reference; no content, no address).';
COMMENT ON COLUMN engagement.notifications.recipient_user_id IS 'CONFIDENTIAL: the Customer & Identity user told; never logged.';

-- Delivery attempt (invariant 5; decision D-7) --------------------------------------------------

CREATE TABLE engagement.delivery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES engagement.notifications (id),
  attempt_number integer NOT NULL CONSTRAINT delivery_attempts_attempt_number_check
    CHECK (attempt_number >= 1),
  attempted_at timestamptz NOT NULL CONSTRAINT delivery_attempts_attempted_at_check
    CHECK (isfinite(attempted_at)),
  -- invariant 5: opaque adapter metadata (FIX-ENG-006), never a key; written once
  provider_reference text CONSTRAINT delivery_attempts_provider_reference_check
    CHECK (char_length(provider_reference) BETWEEN 1 AND 256 AND provider_reference ~ '\S'
      AND provider_reference !~ '[\x01-\x1f\x7f-\x9f]'),
  -- opaque code: no list is seeded (FIX-ENG-003, FIX-ENG-006); written once
  outcome_code text CONSTRAINT delivery_attempts_outcome_code_check
    CHECK (outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  outcome_recorded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delivery_attempts_number_key UNIQUE (notification_id, attempt_number),
  -- an outcome has its instant, finite and not before the attempt
  CONSTRAINT delivery_attempts_outcome_check
    CHECK ((outcome_code IS NULL) = (outcome_recorded_at IS NULL)
      AND (outcome_recorded_at IS NULL
        OR (isfinite(outcome_recorded_at) AND outcome_recorded_at >= attempted_at)))
);

-- the later provider webhook looks an attempt up by its reference; not unique (invariant 5)
CREATE INDEX delivery_attempts_provider_reference_idx
  ON engagement.delivery_attempts (provider_reference) WHERE provider_reference IS NOT NULL;

-- An attempt's identity is fixed; its provider reference and its outcome are each written once.
CREATE FUNCTION engagement.delivery_attempts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.notification_id IS DISTINCT FROM OLD.notification_id
    OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
    OR NEW.attempted_at IS DISTINCT FROM OLD.attempted_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.delivery_attempts identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_attempts_identity_fixed';
  END IF;
  IF (OLD.provider_reference IS NOT NULL
      AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference)
    OR (OLD.outcome_code IS NOT NULL AND NEW.outcome_code IS DISTINCT FROM OLD.outcome_code)
    OR (OLD.outcome_recorded_at IS NOT NULL
      AND NEW.outcome_recorded_at IS DISTINCT FROM OLD.outcome_recorded_at) THEN
    RAISE EXCEPTION 'engagement.delivery_attempts results are written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_attempts_result_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER delivery_attempts_guard_update
  BEFORE UPDATE ON engagement.delivery_attempts
  FOR EACH ROW EXECUTE FUNCTION engagement.delivery_attempts_guard();

CREATE TRIGGER delivery_attempts_no_delete
  BEFORE DELETE ON engagement.delivery_attempts
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete();

CREATE TRIGGER delivery_attempts_no_truncate
  BEFORE TRUNCATE ON engagement.delivery_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.delivery_attempts IS 'CONFIDENTIAL: one attempt to deliver a notification and its result (results written once).';
COMMENT ON COLUMN engagement.delivery_attempts.provider_reference IS 'CONFIDENTIAL: the delivery provider''s opaque id for the message (adapter metadata, never a key); never logged.';

-- Preference projection (invariant 1; decision D-8) ---------------------------------------------

CREATE TABLE engagement.preference_projections (
  -- Customer & Identity user: by reference
  user_id uuid NOT NULL,
  channel text NOT NULL CONSTRAINT preference_projections_channel_check
    CHECK (channel IN ('IN_APP', 'EMAIL')),
  -- Customer & Identity's topic key format (migration 0006); the vocabulary is theirs (OD-W7-18)
  topic text NOT NULL CONSTRAINT preference_projections_topic_check
    CHECK (length(topic) <= 64 AND topic ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  enabled boolean NOT NULL,
  -- the time of the Customer & Identity change this row reflects
  source_occurred_at timestamptz NOT NULL CONSTRAINT preference_projections_source_occurred_at_check
    CHECK (isfinite(source_occurred_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel, topic)
);

-- A projection never overrides newer authority (invariant 1): its key is fixed, and an update must
-- reflect a strictly later Customer & Identity change.
CREATE FUNCTION engagement.preference_projections_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.channel IS DISTINCT FROM OLD.channel
    OR NEW.topic IS DISTINCT FROM OLD.topic
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.preference_projections key columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'preference_projections_identity_fixed';
  END IF;
  IF NEW.source_occurred_at <= OLD.source_occurred_at THEN
    RAISE EXCEPTION 'engagement.preference_projections only a later change is projected'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'preference_projections_source_order';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER preference_projections_guard_update
  BEFORE UPDATE ON engagement.preference_projections
  FOR EACH ROW EXECUTE FUNCTION engagement.preference_projections_guard();

CREATE TRIGGER preference_projections_no_delete
  BEFORE DELETE ON engagement.preference_projections
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete();

CREATE TRIGGER preference_projections_no_truncate
  BEFORE TRUNCATE ON engagement.preference_projections
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.preference_projections IS 'CONFIDENTIAL: a projection of Customer & Identity communication preferences (never the authority, invariant 1).';
COMMENT ON COLUMN engagement.preference_projections.user_id IS 'CONFIDENTIAL: the Customer & Identity user whose preference this reflects; never logged.';

-- Suppression (decision D-10) -------------------------------------------------------------------

CREATE TABLE engagement.suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- by user reference and channel, never an address or a hash of one (OD-W7-14, FIX-ID-008)
  user_id uuid NOT NULL,
  channel text NOT NULL CONSTRAINT suppressions_channel_check
    CHECK (channel IN ('IN_APP', 'EMAIL')),
  -- opaque code: no list is seeded. No lift operation exists yet (interim, fail-closed): who may lift
  -- a suppression, whether it binds the user or an address, and opt-back-in are OD-ENG-001-03
  reason_code text NOT NULL CONSTRAINT suppressions_reason_code_check
    CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  effective_at timestamptz NOT NULL CONSTRAINT suppressions_effective_at_check
    CHECK (isfinite(effective_at)),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX suppressions_user_channel_idx
  ON engagement.suppressions (user_id, channel, effective_at);

COMMENT ON TABLE engagement.suppressions IS 'CONFIDENTIAL: a record that a user must not be messaged on a channel (append only; no lift operation exists yet: interim, fail-closed, OD-ENG-001-03).';
COMMENT ON COLUMN engagement.suppressions.user_id IS 'CONFIDENTIAL: the Customer & Identity user suppressed; never logged.';

-- Review (OD-W7-06 option A: private feedback; decision D-11) -----------------------------------

CREATE TABLE engagement.reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Service Execution work order: the job, by reference
  work_order_id uuid NOT NULL,
  -- Customer & Identity user asked for feedback: by reference
  requested_of_user_id uuid NOT NULL,
  requested_at timestamptz NOT NULL CONSTRAINT reviews_requested_at_check
    CHECK (isfinite(requested_at)),
  -- OD-W7-06 option A: nothing is published; no moderation flow is decided; only these two states
  state text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT reviews_state_check
    CHECK (state IN ('REQUESTED', 'SUBMITTED')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT reviews_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- OD-W7-06 option A: one request after sign-off, so one review per job
  CONSTRAINT reviews_work_order_key UNIQUE (work_order_id),
  -- submitted exactly when SUBMITTED, finite and not before the request
  CONSTRAINT reviews_submitted_check
    CHECK ((state = 'SUBMITTED') = (submitted_at IS NOT NULL)
      AND (submitted_at IS NULL OR (isfinite(submitted_at) AND submitted_at >= requested_at))),
  -- OD-ENG-001-01: no answer can be stored until the founder names the questions, so no review can
  -- be submitted yet. The expand migration that adds the answer columns drops this one CHECK. Named
  -- to sort after reviews_state_check, so an unknown state is still reported by the state CHECK.
  CONSTRAINT reviews_submission_undecided_check CHECK (state = 'REQUESTED')
);

CREATE INDEX reviews_requested_of_state_idx ON engagement.reviews (requested_of_user_id, state);
CREATE INDEX reviews_state_changed_idx ON engagement.reviews (state, state_changed_at);

-- What a review is for is fixed once it exists, and a submission stays submitted.
CREATE FUNCTION engagement.reviews_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.work_order_id IS DISTINCT FROM OLD.work_order_id
    OR NEW.requested_of_user_id IS DISTINCT FROM OLD.requested_of_user_id
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.reviews identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'reviews_identity_fixed';
  END IF;
  IF OLD.submitted_at IS NOT NULL AND NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
    RAISE EXCEPTION 'engagement.reviews a submission is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'reviews_submitted_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reviews_guard_update
  BEFORE UPDATE ON engagement.reviews
  FOR EACH ROW EXECUTE FUNCTION engagement.reviews_guard();

CREATE TRIGGER reviews_no_delete
  BEFORE DELETE ON engagement.reviews
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete();

CREATE TRIGGER reviews_no_truncate
  BEFORE TRUNCATE ON engagement.reviews
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.reviews IS 'CONFIDENTIAL: a request for private feedback to Fixora about one job and its submission (OD-W7-06: never published, no score; answers wait for OD-ENG-001-01).';
COMMENT ON COLUMN engagement.reviews.requested_of_user_id IS 'CONFIDENTIAL: the Customer & Identity user asked for feedback; never logged.';

-- Append-only guards (decisions D-5 and D-10) ---------------------------------------------------

CREATE TRIGGER template_versions_append_only
  BEFORE UPDATE OR DELETE ON engagement.template_versions
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_append_only_change();
CREATE TRIGGER template_versions_no_truncate
  BEFORE TRUNCATE ON engagement.template_versions
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_append_only_change();

CREATE TRIGGER suppressions_append_only
  BEFORE UPDATE OR DELETE ON engagement.suppressions
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_append_only_change();
CREATE TRIGGER suppressions_no_truncate
  BEFORE TRUNCATE ON engagement.suppressions
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_append_only_change();

-- Idempotency key (D-15): 30 days by FD-14 statement 8; its class is activated by FIX-ENG-004 ----

CREATE TABLE engagement.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN ('MessageTemplate', 'Notification', 'Review', 'Suppression')),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON engagement.aggregate_operations (recorded_at);

COMMENT ON TABLE engagement.aggregate_operations IS 'INTERNAL: stored idempotency keys of the Engagement commands (aggregate, operation id, command name); kept 30 days after recorded_at once FIX-ENG-004 activates the class (FD-14 statement 8).';
