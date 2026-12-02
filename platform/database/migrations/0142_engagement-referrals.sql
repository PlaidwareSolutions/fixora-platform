-- 0142_engagement-referrals.sql (FIX-ENG-008 Part A)
-- owner: engagement
--
-- Referrals as a share link (FIX-ENG-008 plan D-1 to D-4, D-10; OD-W9-09 option B, founder round 27:
-- a share link now; Fixora never messages the neighbour and never tells the referrer who joined; no
-- reward, amount, qualifying event or expiry is built).
--
-- `engagement.referrals`: one row per referrer (their one link), with the opaque reference a
-- neighbour's sign-up may carry. The guard accepts only the machine's moves
-- (CREATED -> SHARED, CREATED or SHARED -> ATTRIBUTED) and never changes the referrer or the
-- reference. QUALIFIED and EXPIRED of specification section 5 are not stored: nothing qualifies and
-- nothing expires until the owner names them.
--
-- `engagement.referral_attributions`: one row per referred person (first reference wins) and per
-- source event, append-only. Kept for the later reward decision and for erasure; no route reads it.
--
-- Neither table holds a name, an address, a contact detail or free text. Rows are deleted only on
-- the ADR-0017 erasure path (D-10). No founder value (a reward, a period) is written. Only SQL valid
-- on PostgreSQL 16 and 18.

CREATE TABLE engagement.referrals (
  id uuid PRIMARY KEY,
  -- Customer & Identity user who shares the link: by reference
  referrer_user_id uuid NOT NULL,
  -- 20 random bytes as base64url, issued once; a share reference, not a credential (D-2)
  reference text NOT NULL CONSTRAINT referrals_reference_check
    CHECK (reference ~ '^[A-Za-z0-9_-]{27}$'),
  -- OD-W9-09 option B: nothing qualifies and nothing expires, so only these three states
  state text NOT NULL DEFAULT 'CREATED' CONSTRAINT referrals_state_check
    CHECK (state IN ('CREATED', 'SHARED', 'ATTRIBUTED')),
  shared_at timestamptz CONSTRAINT referrals_shared_at_check
    CHECK (shared_at IS NULL OR (isfinite(shared_at) AND shared_at >= created_at)),
  attributed_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT referrals_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL CONSTRAINT referrals_created_at_check
    CHECK (isfinite(created_at)),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- D-1: one link per referrer
  CONSTRAINT referrals_referrer_key UNIQUE (referrer_user_id),
  CONSTRAINT referrals_reference_key UNIQUE (reference),
  -- a share is recorded exactly when SHARED was entered; an attribution exactly when ATTRIBUTED
  CONSTRAINT referrals_shared_check CHECK (state <> 'SHARED' OR shared_at IS NOT NULL),
  CONSTRAINT referrals_attributed_check
    CHECK ((state = 'ATTRIBUTED') = (attributed_at IS NOT NULL)
      AND (attributed_at IS NULL OR (isfinite(attributed_at) AND attributed_at >= created_at)))
);

-- Whose link it is and its reference are fixed; the state moves only as the machine allows; each
-- instant is written once.
CREATE FUNCTION engagement.referrals_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.referrer_user_id IS DISTINCT FROM OLD.referrer_user_id
    OR NEW.reference IS DISTINCT FROM OLD.reference
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.referrals identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referrals_identity_fixed';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
    AND NOT ((OLD.state = 'CREATED' AND NEW.state IN ('SHARED', 'ATTRIBUTED'))
      OR (OLD.state = 'SHARED' AND NEW.state = 'ATTRIBUTED')) THEN
    RAISE EXCEPTION 'engagement.referrals % -> % is not a move of the machine', OLD.state, NEW.state
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referrals_state_move';
  END IF;
  IF OLD.shared_at IS NOT NULL AND NEW.shared_at IS DISTINCT FROM OLD.shared_at THEN
    RAISE EXCEPTION 'engagement.referrals shared_at is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referrals_shared_fixed';
  END IF;
  IF OLD.shared_at IS NULL AND NEW.shared_at IS NOT NULL
    AND NOT (OLD.state = 'CREATED' AND NEW.state = 'SHARED') THEN
    RAISE EXCEPTION 'engagement.referrals shared_at is written with the move to SHARED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referrals_shared_fixed';
  END IF;
  IF OLD.attributed_at IS NOT NULL AND NEW.attributed_at IS DISTINCT FROM OLD.attributed_at THEN
    RAISE EXCEPTION 'engagement.referrals attributed_at is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referrals_attributed_fixed';
  END IF;
  IF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
    RAISE EXCEPTION 'engagement.referrals every change bumps the version by one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referrals_version_step';
  END IF;
  RETURN NEW;
END;
$$;

-- A referral starts CREATED at version 1 with neither instant: no row is born shared or attributed.
CREATE FUNCTION engagement.referrals_insert_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM 'CREATED' OR NEW.version IS DISTINCT FROM 1
    OR NEW.shared_at IS NOT NULL OR NEW.attributed_at IS NOT NULL THEN
    RAISE EXCEPTION 'engagement.referrals a referral starts CREATED at version 1'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referrals_insert_guard';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER referrals_guard_insert
  BEFORE INSERT ON engagement.referrals
  FOR EACH ROW EXECUTE FUNCTION engagement.referrals_insert_guard();

CREATE TRIGGER referrals_guard_update
  BEFORE UPDATE ON engagement.referrals
  FOR EACH ROW EXECUTE FUNCTION engagement.referrals_guard();

CREATE TABLE engagement.referral_attributions (
  id uuid PRIMARY KEY,
  referral_id uuid NOT NULL CONSTRAINT referral_attributions_referral_fkey
    REFERENCES engagement.referrals (id),
  -- Customer & Identity user who signed up through the link: by reference
  referred_user_id uuid NOT NULL,
  -- the USER_REGISTERED event the attribution follows: a replay records nothing
  source_event_id uuid NOT NULL,
  attributed_at timestamptz NOT NULL CONSTRAINT referral_attributions_attributed_at_check
    CHECK (isfinite(attributed_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- D-4: one attribution per referred person, first reference wins
  CONSTRAINT referral_attributions_referred_key UNIQUE (referred_user_id),
  CONSTRAINT referral_attributions_source_event_key UNIQUE (source_event_id)
);

CREATE INDEX referral_attributions_referral_idx
  ON engagement.referral_attributions (referral_id);

CREATE TRIGGER referral_attributions_append_only
  BEFORE UPDATE ON engagement.referral_attributions
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_append_only_change();

-- the ADR-0017 erasure path only (D-10): a referral goes with its referrer; an attribution row goes
-- with the referred person or with the referral's referrer
CREATE OR REPLACE FUNCTION engagement.reject_delete_unless_erased() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  subject uuid;
  other uuid;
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
  ELSIF TG_TABLE_NAME = 'marketing_opt_out_requests' THEN
    subject := OLD.user_id;
  ELSIF TG_TABLE_NAME = 'referrals' THEN
    subject := OLD.referrer_user_id;
  ELSIF TG_TABLE_NAME = 'referral_attributions' THEN
    subject := OLD.referred_user_id;
    SELECT r.referrer_user_id INTO other
      FROM engagement.referrals r WHERE r.id = OLD.referral_id;
  END IF;
  IF (subject IS NULL OR NOT engagement.is_erasable_user(subject))
    AND (other IS NULL OR NOT engagement.is_erasable_user(other)) THEN
    RAISE EXCEPTION '%.% rows are deleted only by account erasure: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER referrals_no_delete
  BEFORE DELETE ON engagement.referrals
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

CREATE TRIGGER referrals_no_truncate
  BEFORE TRUNCATE ON engagement.referrals
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

CREATE TRIGGER referral_attributions_no_delete
  BEFORE DELETE ON engagement.referral_attributions
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

CREATE TRIGGER referral_attributions_no_truncate
  BEFORE TRUNCATE ON engagement.referral_attributions
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.referrals IS 'CONFIDENTIAL: a homeowner''s one referral share link and its state (FIX-ENG-008; OD-W9-09 option B: no reward, no expiry); deleted only by account erasure.';
COMMENT ON COLUMN engagement.referrals.referrer_user_id IS 'CONFIDENTIAL: the Customer & Identity user who shares the link; never logged.';
COMMENT ON COLUMN engagement.referrals.reference IS 'CONFIDENTIAL: the opaque share reference a sign-up may carry; not a credential; never logged.';
-- engagement.referrals.shared_at: INTERNAL: when the referrer's client reported the share, written once (FIX-ENG-008 D-3).
-- engagement.referrals.attributed_at: INTERNAL: when the first sign-up was attributed, written once; never returned to the referrer (FIX-ENG-008 D-5).
COMMENT ON TABLE engagement.referral_attributions IS 'CONFIDENTIAL: one sign-up attributed to a referral, append-only (FIX-ENG-008 D-4); read by no route; deleted only by account erasure of either person.';
COMMENT ON COLUMN engagement.referral_attributions.referred_user_id IS 'CONFIDENTIAL: the Customer & Identity user who signed up through a link; never logged, never shown to the referrer.';
-- engagement.referral_attributions.source_event_id: INTERNAL: the registration event the attribution follows (idempotency).
COMMENT ON FUNCTION engagement.reject_delete_unless_erased() IS 'FIX-ENG-004 D-12, FIX-ENG-007 D-14, FIX-ENG-008 D-10: a row of notifications, delivery_attempts, preference_projections, reviews, promotional_sends, marketing_opt_out_requests, referrals or referral_attributions is deleted only on the ADR-0017 erasure path (reuses the _no_delete constraint names).';
COMMENT ON FUNCTION engagement.referrals_guard() IS 'FIX-ENG-008 D-3: identity and reference fixed; only the machine''s moves; each instant written once; every change bumps the version.';
COMMENT ON FUNCTION engagement.referrals_insert_guard() IS 'FIX-ENG-008 D-3: a referral starts CREATED at version 1 with neither instant.';
