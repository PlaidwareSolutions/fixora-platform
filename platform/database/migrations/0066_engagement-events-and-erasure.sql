-- 2. Account erasure (D-12; ADR-0017; FD-14 statements 2 and 3). engagement.erasure_intents is the
-- Engagement tombstone of a user's account erasure. It follows the account's own intent
-- (identity.deletion_intents, by bare id: no cross-schema reference) and Trust & Risk's answer to it.
-- What the guards hold: a new tombstone is REQUESTED, with no window, decision or deletion instant
-- (erasure_intents_insert_guard); phase moves only REQUESTED -> CLEARED | VETOED, CLEARED -> DELETED |
-- VETOED and VETOED -> REQUESTED on a higher generation; DELETED is final; the identity columns, and
-- the account intent once set, are fixed; erasable_from (the end of the veto window as Trust & Risk
-- computed it from its decided policy value, never a literal here) is written only by the move into
-- CLEARED and cleared only by a re-open, and decided_at only by a decision or a re-open, so neither
-- moves while the tombstone stays CLEARED (FIX-ENG-004 review M-1, M-2). No intent row is ever
-- deleted. At most one open intent per user. The column is named phase (not state): it is not a
-- section 5 machine.
--
-- The notifications, their delivery attempts, the preference projections and the review requests of
-- a user may be deleted only while an erasure intent of that user is CLEARED and past its window, or
-- DELETED (a row that slipped in after the erasure is removed by the pass's re-sweep, review M-3):
-- the guard below checks it in the deleting transaction, so no other code path, and no hand edit, can
-- delete a row of anyone else. TRUNCATE stays refused. Suppressions, message templates and template
-- versions keep their guards (whether a suppression outlives the account is OD-W7-14).
--
-- 3. The stale mark (review m-1). stale_flagged_at records, once, that a SENT notice's open attempt
-- was surfaced for a person, so it is surfaced exactly once and never starves newer ones.

-- 0066_engagement-events-and-erasure.sql (FIX-ENG-004)
-- owner: engagement
--
-- Two additions for FIX-ENG-004 (plan decisions D-8 and D-12). Expand only: two nullable columns
-- with their constraints and guard, one new table, and the delete guards of four tables replaced by
-- a guard that admits exactly the ADR-0017 erasure path. No row is touched and nothing is deleted by
-- this migration. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. The withheld mark (D-8; OD-ENG-003-01 placeholder C). A notice whose first send the recheck
-- refused stays QUEUED; withheld_at and withheld_reason record, once, that it was withheld and why,
-- so no job ever retries it (retrying after consent returns is option B, which only the founder may
-- choose) and a person can find every withheld notice. Both or neither; written once; only on a
-- QUEUED notice. No order check against created_at: the mark is stamped by the command's clock and
-- a clock skew between the deployable and the database must never stop a notice being marked (the
-- job would retry it on every run). Not a state of specification section 5.
--
-- 2. Account erasure (D-12; ADR-0017; FD-14 statements 2 and 3). engagement.erasure_intents is the
-- Engagement tombstone of a user's account erasure. It follows the account's own intent
-- (identity.deletion_intents, by bare id: no cross-schema reference) and Trust & Risk's answer to it:
-- phase moves REQUESTED -> CLEARED | VETOED, CLEARED -> DELETED | VETOED and VETOED -> REQUESTED on a
-- new generation. DELETED is final. erasable_from is the end of the veto window as Trust & Risk
-- computed it from its decided policy value (its erasable_from), never a literal here. No intent row is ever deleted. At
-- most one open intent per user. The column is named phase (not state): it is not a section 5
-- machine.
--
-- The notifications, their delivery attempts, the preference projections and the review requests of
-- a user may be deleted only while an erasure intent of that user is CLEARED and past its window: the
-- guard below checks it in the deleting transaction, so no other code path, and no hand edit, can
-- delete a row. TRUNCATE stays refused. Suppressions, message templates and template versions keep
-- their guards (whether a suppression outlives the account is OD-W7-14).

-- 1. The withheld mark ---------------------------------------------------------------------------

ALTER TABLE engagement.notifications
  ADD COLUMN withheld_at timestamptz
    CONSTRAINT notifications_withheld_at_check CHECK (withheld_at IS NULL OR isfinite(withheld_at)),
  ADD COLUMN withheld_reason text
    CONSTRAINT notifications_withheld_reason_check
      CHECK (withheld_reason IN ('SUPPRESSED', 'CONSENT_NOT_GRANTED', 'PREFERENCE_NOT_ENABLED', 'QUIET_HOURS_UNCONFIGURED'));

ALTER TABLE engagement.notifications
  ADD CONSTRAINT notifications_withheld_pair_check
    CHECK ((withheld_at IS NULL) = (withheld_reason IS NULL));

CREATE FUNCTION engagement.notifications_withheld_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (OLD.withheld_at IS NOT NULL OR OLD.withheld_reason IS NOT NULL)
    AND (NEW.withheld_at IS DISTINCT FROM OLD.withheld_at
      OR NEW.withheld_reason IS DISTINCT FROM OLD.withheld_reason) THEN
    RAISE EXCEPTION 'engagement.notifications the withheld mark is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_withheld_fixed';
  END IF;
  IF OLD.withheld_at IS NULL AND NEW.withheld_at IS NOT NULL
    AND (OLD.state <> 'QUEUED' OR NEW.state <> 'QUEUED') THEN
    RAISE EXCEPTION 'engagement.notifications only a QUEUED notice is marked withheld'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_withheld_queued';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_withheld_guard_update
  BEFORE UPDATE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.notifications_withheld_guard();

-- 3. The stale mark (review m-1): written once, on a SENT notice only
ALTER TABLE engagement.notifications
  ADD COLUMN stale_flagged_at timestamptz
    CONSTRAINT notifications_stale_flagged_at_check
      CHECK (stale_flagged_at IS NULL OR isfinite(stale_flagged_at));

CREATE FUNCTION engagement.notifications_stale_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.stale_flagged_at IS NOT NULL AND NEW.stale_flagged_at IS DISTINCT FROM OLD.stale_flagged_at THEN
    RAISE EXCEPTION 'engagement.notifications the stale mark is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_stale_fixed';
  END IF;
  IF OLD.stale_flagged_at IS NULL AND NEW.stale_flagged_at IS NOT NULL
    AND (OLD.state <> 'SENT' OR NEW.state <> 'SENT') THEN
    RAISE EXCEPTION 'engagement.notifications only a SENT notice is marked stale'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_stale_sent';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_stale_guard_update
  BEFORE UPDATE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.notifications_stale_guard();

COMMENT ON COLUMN engagement.notifications.stale_flagged_at IS 'INTERNAL: when a SENT notice whose attempt stayed open was surfaced for a person; written once (FIX-ENG-004 review m-1); never logged.';
COMMENT ON FUNCTION engagement.notifications_stale_guard() IS 'FIX-ENG-004 review m-1: the stale mark is written once, on a SENT notice only.';

-- the send job reads queued notices that were never withheld
CREATE INDEX notifications_sendable_idx
  ON engagement.notifications (created_at, id)
  WHERE state = 'QUEUED' AND withheld_at IS NULL;

COMMENT ON COLUMN engagement.notifications.withheld_at IS 'CONFIDENTIAL: when the first send was withheld by the recheck; written once, only while QUEUED (FIX-ENG-004 D-8); never logged.';
COMMENT ON COLUMN engagement.notifications.withheld_reason IS 'CONFIDENTIAL: why the recheck withheld the first send (a closed code: whether the person consented, switched the topic on or is suppressed); written once with withheld_at; never logged.';
COMMENT ON FUNCTION engagement.notifications_withheld_guard() IS 'FIX-ENG-004 D-8: the withheld mark is written once, on a QUEUED notice only.';

-- 2. Erasure intents -----------------------------------------------------------------------------

CREATE TABLE engagement.erasure_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Customer & Identity user: by reference
  user_id uuid NOT NULL,
  -- the account's intent (identity.deletion_intents) this one follows: by reference, set once known
  account_intent_id uuid,
  generation integer NOT NULL DEFAULT 1 CONSTRAINT erasure_intents_generation_check CHECK (generation >= 1),
  phase text NOT NULL DEFAULT 'REQUESTED' CONSTRAINT erasure_intents_phase_check
    CHECK (phase IN ('REQUESTED', 'CLEARED', 'VETOED', 'DELETED')),
  requested_at timestamptz NOT NULL CONSTRAINT erasure_intents_requested_at_check
    CHECK (isfinite(requested_at)),
  erasable_from timestamptz,
  decided_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT erasure_intents_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erasure_intents_cleared_window_check
    CHECK (phase <> 'CLEARED' OR (erasable_from IS NOT NULL AND decided_at IS NOT NULL
      AND account_intent_id IS NOT NULL)),
  CONSTRAINT erasure_intents_deleted_check CHECK ((phase = 'DELETED') = (deleted_at IS NOT NULL))
);

CREATE UNIQUE INDEX erasure_intents_open_user_key
  ON engagement.erasure_intents (user_id) WHERE phase <> 'DELETED';
CREATE UNIQUE INDEX erasure_intents_account_intent_key
  ON engagement.erasure_intents (account_intent_id) WHERE account_intent_id IS NOT NULL;
CREATE INDEX erasure_intents_cleared_window_idx
  ON engagement.erasure_intents (erasable_from) WHERE phase = 'CLEARED';

CREATE FUNCTION engagement.erasure_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.account_intent_id IS NOT NULL
      AND NEW.account_intent_id IS DISTINCT FROM OLD.account_intent_id) THEN
    RAISE EXCEPTION 'engagement.erasure_intents identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_identity_fixed';
  END IF;
  IF OLD.phase = 'DELETED' THEN
    RAISE EXCEPTION 'engagement.erasure_intents rows are final once DELETED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_final';
  END IF;
  IF NOT (
    OLD.phase = NEW.phase
    OR (OLD.phase = 'REQUESTED' AND NEW.phase IN ('CLEARED', 'VETOED'))
    OR (OLD.phase = 'CLEARED' AND NEW.phase IN ('DELETED', 'VETOED'))
    OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED' AND NEW.generation > OLD.generation)
  ) THEN
    RAISE EXCEPTION 'engagement.erasure_intents phase move is not permitted'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_phase_move';
  END IF;
  IF NEW.generation < OLD.generation THEN
    RAISE EXCEPTION 'engagement.erasure_intents generation only grows'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_generation_order';
  END IF;
  -- review M-2: the window is written by the clearance alone and cleared by a re-open alone; the
  -- decision instant by a decision or a re-open alone
  IF NEW.erasable_from IS DISTINCT FROM OLD.erasable_from
    AND NOT ((OLD.phase = 'REQUESTED' AND NEW.phase = 'CLEARED')
             OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED')) THEN
    RAISE EXCEPTION 'engagement.erasure_intents erasable_from moves only on a clearance or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  IF NEW.decided_at IS DISTINCT FROM OLD.decided_at
    AND NOT ((OLD.phase = 'REQUESTED' AND NEW.phase IN ('CLEARED', 'VETOED'))
             OR (OLD.phase = 'CLEARED' AND NEW.phase = 'VETOED')
             OR (OLD.phase = 'VETOED' AND NEW.phase = 'REQUESTED')) THEN
    RAISE EXCEPTION 'engagement.erasure_intents decided_at moves only on a decision or a re-open'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  IF NEW.phase = 'REQUESTED' AND (NEW.erasable_from IS NOT NULL OR NEW.decided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'engagement.erasure_intents a REQUESTED intent carries no window and no decision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_fields_fixed';
  END IF;
  RETURN NEW;
END;
$$;

-- review M-1: a tombstone is born REQUESTED; nothing can be inserted already cleared or deleted
CREATE FUNCTION engagement.erasure_intents_insert_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.phase <> 'REQUESTED' OR NEW.erasable_from IS NOT NULL OR NEW.decided_at IS NOT NULL
    OR NEW.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'engagement.erasure_intents a new intent is REQUESTED with no window, decision or deletion'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'erasure_intents_insert_requested';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER erasure_intents_guard_insert
  BEFORE INSERT ON engagement.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION engagement.erasure_intents_insert_guard();
CREATE TRIGGER erasure_intents_guard_update
  BEFORE UPDATE ON engagement.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION engagement.erasure_intents_guard();
CREATE TRIGGER erasure_intents_no_delete
  BEFORE DELETE ON engagement.erasure_intents
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete();
CREATE TRIGGER erasure_intents_no_truncate
  BEFORE TRUNCATE ON engagement.erasure_intents
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.erasure_intents IS 'CONFIDENTIAL: ADR-0017 tombstones of a user''s account erasure as Engagement follows it; final once DELETED; never deleted.';
COMMENT ON COLUMN engagement.erasure_intents.user_id IS 'CONFIDENTIAL: the Customer & Identity user whose engagement records are to be erased; never logged.';
COMMENT ON COLUMN engagement.erasure_intents.account_intent_id IS 'INTERNAL: the Customer & Identity deletion intent this tombstone follows (a bare id); never logged.';

-- 3. Deletes admitted only on the erasure path ---------------------------------------------------

-- A row of the user may be deleted only while that user has a CLEARED intent past its window.
CREATE FUNCTION engagement.is_erasable_user(subject uuid) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM engagement.erasure_intents i
     WHERE i.user_id = subject
       AND ((i.phase = 'CLEARED' AND i.erasable_from <= now()) OR i.phase = 'DELETED')
  );
$$;

CREATE FUNCTION engagement.reject_delete_unless_erased() RETURNS trigger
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
  END IF;
  IF subject IS NULL OR NOT engagement.is_erasable_user(subject) THEN
    RAISE EXCEPTION '%.% rows are deleted only by account erasure: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER notifications_no_delete ON engagement.notifications;
CREATE TRIGGER notifications_no_delete
  BEFORE DELETE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

DROP TRIGGER delivery_attempts_no_delete ON engagement.delivery_attempts;
CREATE TRIGGER delivery_attempts_no_delete
  BEFORE DELETE ON engagement.delivery_attempts
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

DROP TRIGGER preference_projections_no_delete ON engagement.preference_projections;
CREATE TRIGGER preference_projections_no_delete
  BEFORE DELETE ON engagement.preference_projections
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

DROP TRIGGER reviews_no_delete ON engagement.reviews;
CREATE TRIGGER reviews_no_delete
  BEFORE DELETE ON engagement.reviews
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

COMMENT ON FUNCTION engagement.is_erasable_user(uuid) IS 'FIX-ENG-004 D-12: whether the user has a CLEARED erasure intent past its veto window, or a DELETED one (ADR-0017; review M-3).';
COMMENT ON FUNCTION engagement.erasure_intents_insert_guard() IS 'FIX-ENG-004 review M-1: a new erasure intent is REQUESTED with no window, decision or deletion instant.';
COMMENT ON FUNCTION engagement.reject_delete_unless_erased() IS 'FIX-ENG-004 D-12: a row is deleted only on the ADR-0017 erasure path (reuses the _no_delete constraint names).';
