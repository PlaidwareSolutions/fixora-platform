-- 0134_engagement-promotional-delivery.sql (FIX-ENG-007 Part A)
-- owner: engagement
--
-- Promotional delivery from Growth (FIX-ENG-007 plan decisions D-2, D-5, D-6, D-7, D-9, D-14). Growth
-- decides who, why and when (CAMPAIGN_SEND_REQUESTED); Engagement owns how. This expand migration:
--
-- 1. `message_class` (TRANSACTIONAL by default, PROMOTIONAL) on message templates and notifications,
--    written once. A notice's class equals its template's (checked on insert), and a notice is
--    PROMOTIONAL exactly when its related record is a Growth campaign recipient. One promotional
--    notice per campaign recipient and channel.
-- 2. `final_reason` on notifications: why a notice ended FAILED_FINAL (a closed code), written once
--    with that move, so a promotional send can be settled as refused or failed (D-6).
-- 3. `scope` on suppressions (ALL by default, MARKETING): a marketing suppression never stops a
--    service notice (D-9). Existing rows and every existing writer stay ALL.
-- 4. `engagement.promotional_sends`: one row per send request (unique campaign recipient), settled
--    once (D-5, D-6); deleted only on the ADR-0017 erasure path (D-14).
--
-- No row is touched; no founder value (channel switch, frequency, quiet hours, wording, token
-- lifetime) is written. Campaign, run and recipient ids are bare identifiers of Growth with no
-- foreign key and no cross-schema name. Only SQL valid on PostgreSQL 16 and 18.

-- 1. Message class -------------------------------------------------------------------------------

ALTER TABLE engagement.message_templates
  ADD COLUMN message_class text NOT NULL DEFAULT 'TRANSACTIONAL'
    CONSTRAINT message_templates_message_class_check
      CHECK (message_class IN ('TRANSACTIONAL', 'PROMOTIONAL'));

ALTER TABLE engagement.notifications
  ADD COLUMN message_class text NOT NULL DEFAULT 'TRANSACTIONAL'
    CONSTRAINT notifications_message_class_check
      CHECK (message_class IN ('TRANSACTIONAL', 'PROMOTIONAL'));

ALTER TABLE engagement.notifications
  ADD CONSTRAINT notifications_promotional_related_check
    CHECK ((message_class = 'PROMOTIONAL') = (related_record_type IS NOT DISTINCT FROM 'CAMPAIGN_RECIPIENT'));

CREATE UNIQUE INDEX notifications_campaign_recipient_channel_key
  ON engagement.notifications (related_record_id, channel)
  WHERE related_record_type = 'CAMPAIGN_RECIPIENT';

CREATE FUNCTION engagement.message_templates_class_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.message_class IS DISTINCT FROM OLD.message_class THEN
    RAISE EXCEPTION 'engagement.message_templates the message class is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'message_templates_message_class_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER message_templates_class_guard_update
  BEFORE UPDATE ON engagement.message_templates
  FOR EACH ROW EXECUTE FUNCTION engagement.message_templates_class_guard();

-- Column comments mark sensitive columns only (FIX-ENG-001 D-17); the classes are notes here.
-- A notice's class is its template's: a promotional notice renders only a promotional template and a
-- transactional notice only a transactional one (D-2). Written once.
CREATE FUNCTION engagement.notifications_class_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  template_class text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.message_class IS DISTINCT FROM OLD.message_class THEN
      RAISE EXCEPTION 'engagement.notifications the message class is written once'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_message_class_fixed';
    END IF;
    RETURN NEW;
  END IF;
  SELECT t.message_class INTO template_class
    FROM engagement.template_versions v
    JOIN engagement.message_templates t ON t.id = v.message_template_id
   WHERE v.id = NEW.template_version_id;
  -- no such version: the foreign key refuses it (invariant 4 keeps its own constraint name)
  IF FOUND AND template_class IS DISTINCT FROM NEW.message_class THEN
    RAISE EXCEPTION 'engagement.notifications the message class is the template''s'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_message_class_template';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_class_guard
  BEFORE INSERT OR UPDATE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.notifications_class_guard();

-- engagement.message_templates.message_class: INTERNAL: TRANSACTIONAL or PROMOTIONAL (FIX-ENG-007 D-2); written once.
-- engagement.notifications.message_class: INTERNAL: TRANSACTIONAL or PROMOTIONAL, equal to the template's (FIX-ENG-007 D-2); written once.
COMMENT ON FUNCTION engagement.message_templates_class_guard() IS 'FIX-ENG-007 D-2: a template''s message class is written once.';
COMMENT ON FUNCTION engagement.notifications_class_guard() IS 'FIX-ENG-007 D-2: a notice''s message class equals its template''s and is written once.';

-- 2. Final reason --------------------------------------------------------------------------------

ALTER TABLE engagement.notifications
  ADD COLUMN final_reason text
    CONSTRAINT notifications_final_reason_check
      CHECK (final_reason IN ('FAILURE_PERMANENT', 'RETRY_POLICY_UNCONFIGURED', 'RETRY_BUDGET_EXHAUSTED', 'NOT_ELIGIBLE'));

-- only a FAILED_FINAL notice carries one (rows that ended before this migration carry none)
ALTER TABLE engagement.notifications
  ADD CONSTRAINT notifications_final_reason_state_check
    CHECK (final_reason IS NULL OR state = 'FAILED_FINAL');

CREATE FUNCTION engagement.notifications_final_reason_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.final_reason IS NOT NULL AND NEW.final_reason IS DISTINCT FROM OLD.final_reason THEN
    RAISE EXCEPTION 'engagement.notifications the final reason is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_final_reason_fixed';
  END IF;
  IF OLD.final_reason IS NULL AND NEW.final_reason IS NOT NULL AND OLD.state = 'FAILED_FINAL' THEN
    RAISE EXCEPTION 'engagement.notifications the final reason is written with the move into FAILED_FINAL'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_final_reason_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_final_reason_guard_update
  BEFORE UPDATE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.notifications_final_reason_guard();

-- engagement.notifications.final_reason: INTERNAL: why the notice ended FAILED_FINAL (a closed code), written once with that move (FIX-ENG-007 D-6); never logged with a person.
COMMENT ON FUNCTION engagement.notifications_final_reason_guard() IS 'FIX-ENG-007 D-6: the final reason is written once, with the move into FAILED_FINAL.';

-- 3. Suppression scope ---------------------------------------------------------------------------

-- suppressions are append only (0059), so the scope is written once
ALTER TABLE engagement.suppressions
  ADD COLUMN scope text NOT NULL DEFAULT 'ALL'
    CONSTRAINT suppressions_scope_check CHECK (scope IN ('ALL', 'MARKETING'));

-- engagement.suppressions.scope: INTERNAL: ALL (every notice on the channel) or MARKETING (promotional notices only: a marketing suppression never stops a service notice, FIX-ENG-007 D-9).

-- 4. Promotional sends ---------------------------------------------------------------------------

CREATE TABLE engagement.promotional_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Growth's campaign recipient: the key, one send per recipient whatever the event (D-3)
  campaign_recipient_id uuid NOT NULL,
  -- the CAMPAIGN_SEND_REQUESTED event that asked for it
  source_event_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  campaign_run_id uuid NOT NULL,
  -- Customer & Identity user: by reference, never an address
  recipient_user_id uuid NOT NULL,
  -- Growth's closed campaign type (the WHY); Engagement maps it to its own template (D-2)
  campaign_type text NOT NULL CONSTRAINT promotional_sends_campaign_type_check
    CHECK (campaign_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz CONSTRAINT promotional_sends_settled_at_check
    CHECK (settled_at IS NULL OR isfinite(settled_at)),
  settled_outcome text CONSTRAINT promotional_sends_settled_outcome_check
    CHECK (settled_outcome IN ('DELIVERED', 'REFUSED', 'FAILED')),
  CONSTRAINT promotional_sends_campaign_recipient_key UNIQUE (campaign_recipient_id),
  CONSTRAINT promotional_sends_source_event_key UNIQUE (source_event_id),
  CONSTRAINT promotional_sends_settled_pair_check
    CHECK ((settled_at IS NULL) = (settled_outcome IS NULL))
);

CREATE INDEX promotional_sends_recipient_idx
  ON engagement.promotional_sends (recipient_user_id, created_at);
CREATE INDEX promotional_sends_unsettled_idx
  ON engagement.promotional_sends (created_at) WHERE settled_at IS NULL;

-- Identity is fixed; the settlement is written once (D-6).
CREATE FUNCTION engagement.promotional_sends_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.campaign_recipient_id IS DISTINCT FROM OLD.campaign_recipient_id
    OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
    OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
    OR NEW.campaign_run_id IS DISTINCT FROM OLD.campaign_run_id
    OR NEW.recipient_user_id IS DISTINCT FROM OLD.recipient_user_id
    OR NEW.campaign_type IS DISTINCT FROM OLD.campaign_type
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.promotional_sends identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'promotional_sends_identity_fixed';
  END IF;
  IF OLD.settled_at IS NOT NULL
    AND (NEW.settled_at IS DISTINCT FROM OLD.settled_at
      OR NEW.settled_outcome IS DISTINCT FROM OLD.settled_outcome) THEN
    RAISE EXCEPTION 'engagement.promotional_sends the settlement is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'promotional_sends_settled_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER promotional_sends_guard_update
  BEFORE UPDATE ON engagement.promotional_sends
  FOR EACH ROW EXECUTE FUNCTION engagement.promotional_sends_guard();

-- the ADR-0017 erasure path only (D-14): the person's sends go with their notices
CREATE OR REPLACE FUNCTION engagement.reject_delete_unless_erased() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  subject uuid;
BEGIN
  IF TG_TABLE_NAME = 'notifications' THEN
    subject := OLD.recipient_user_id;
  ELSIF TG_TABLE_NAME = 'delivery_attempts' THEN
    SELECT n.recipient_user_id INTO subject
      FROM engagement.notifications n WHERE n.id = OLD.notification_id;
  ELSIF TG_TABLE_NAME = 'preference_projections' THEN
    subject := OLD.user_id;
  ELSIF TG_TABLE_NAME = 'reviews' THEN
    subject := OLD.requested_of_user_id;
  ELSIF TG_TABLE_NAME = 'promotional_sends' THEN
    subject := OLD.recipient_user_id;
  END IF;
  IF subject IS NULL OR NOT engagement.is_erasable_user(subject) THEN
    RAISE EXCEPTION '%.% rows are deleted only by account erasure: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER promotional_sends_no_delete
  BEFORE DELETE ON engagement.promotional_sends
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

CREATE TRIGGER promotional_sends_no_truncate
  BEFORE TRUNCATE ON engagement.promotional_sends
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.promotional_sends IS 'CONFIDENTIAL: one Growth send request (CAMPAIGN_SEND_REQUESTED) as Engagement delivers it, settled once (FIX-ENG-007 D-5, D-6); deleted only by account erasure.';
COMMENT ON COLUMN engagement.promotional_sends.recipient_user_id IS 'CONFIDENTIAL: the Customer & Identity user the campaign asked to reach; never logged.';
-- engagement.promotional_sends.campaign_recipient_id: INTERNAL: the Growth campaign recipient (a bare id); the key of the send.
-- engagement.promotional_sends.settled_outcome: INTERNAL: DELIVERED, REFUSED or FAILED, written once with settled_at (FIX-ENG-007 D-6).
COMMENT ON FUNCTION engagement.reject_delete_unless_erased() IS 'FIX-ENG-004 D-12, FIX-ENG-007 D-14: a row of notifications, delivery_attempts, preference_projections, reviews or promotional_sends is deleted only on the ADR-0017 erasure path (reuses the _no_delete constraint names).';
COMMENT ON FUNCTION engagement.promotional_sends_guard() IS 'FIX-ENG-007 D-5, D-6: identity fixed; the settlement written once.';
