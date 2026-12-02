-- 0138_engagement-marketing-opt-out.sql (FIX-ENG-007 Part B)
-- owner: engagement
--
-- The marketing unsubscribe link (FIX-ENG-007 plan decisions D-10, D-11, D-14). A valid link creates
-- MARKETING suppressions (migration 0135) and one opt-out request in the same transaction; the job
-- `engagement.marketing-opt-out-forward` then asks Customer & Identity to switch the `marketing`
-- preference off and marks the request forwarded. Engagement never writes `identity`.
--
-- `engagement.marketing_opt_out_requests`: one row per person (a second valid link changes nothing),
-- written once: `forwarded_at` and `stale_flagged_at` are each set once and never changed. A row is
-- deleted only on the ADR-0017 erasure path (D-14). The row names the person by reference only: no
-- address, no token, no notice, no campaign.
--
-- No row is touched; no founder value (token lifetime, wording, a contact rule) is written. Only SQL
-- valid on PostgreSQL 16 and 18.

CREATE TABLE engagement.marketing_opt_out_requests (
  id uuid PRIMARY KEY,
  -- Customer & Identity user: by reference, never an address
  user_id uuid NOT NULL,
  requested_at timestamptz NOT NULL CONSTRAINT marketing_opt_out_requests_requested_at_check
    CHECK (isfinite(requested_at)),
  -- when Customer & Identity recorded the opt-out (RecordMarketingOptOut answered)
  forwarded_at timestamptz CONSTRAINT marketing_opt_out_requests_forwarded_at_check
    CHECK (forwarded_at IS NULL OR isfinite(forwarded_at)),
  -- when an unforwarded request was surfaced for a person, once
  stale_flagged_at timestamptz CONSTRAINT marketing_opt_out_requests_stale_flagged_at_check
    CHECK (stale_flagged_at IS NULL OR isfinite(stale_flagged_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT marketing_opt_out_requests_user_key UNIQUE (user_id)
);

CREATE INDEX marketing_opt_out_requests_pending_idx
  ON engagement.marketing_opt_out_requests (requested_at, id) WHERE forwarded_at IS NULL;

-- Identity is fixed; each mark is written once (D-11).
CREATE FUNCTION engagement.marketing_opt_out_requests_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'engagement.marketing_opt_out_requests identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'marketing_opt_out_requests_identity_fixed';
  END IF;
  IF OLD.forwarded_at IS NOT NULL AND NEW.forwarded_at IS DISTINCT FROM OLD.forwarded_at THEN
    RAISE EXCEPTION 'engagement.marketing_opt_out_requests forwarded_at is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'marketing_opt_out_requests_forwarded_fixed';
  END IF;
  IF OLD.stale_flagged_at IS NOT NULL
    AND NEW.stale_flagged_at IS DISTINCT FROM OLD.stale_flagged_at THEN
    RAISE EXCEPTION 'engagement.marketing_opt_out_requests stale_flagged_at is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'marketing_opt_out_requests_stale_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER marketing_opt_out_requests_guard_update
  BEFORE UPDATE ON engagement.marketing_opt_out_requests
  FOR EACH ROW EXECUTE FUNCTION engagement.marketing_opt_out_requests_guard();

-- the ADR-0017 erasure path only (D-14): the person's opt-out request goes with their notices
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
  ELSIF TG_TABLE_NAME = 'marketing_opt_out_requests' THEN
    subject := OLD.user_id;
  END IF;
  IF subject IS NULL OR NOT engagement.is_erasable_user(subject) THEN
    RAISE EXCEPTION '%.% rows are deleted only by account erasure: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER marketing_opt_out_requests_no_delete
  BEFORE DELETE ON engagement.marketing_opt_out_requests
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_delete_unless_erased();

CREATE TRIGGER marketing_opt_out_requests_no_truncate
  BEFORE TRUNCATE ON engagement.marketing_opt_out_requests
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_delete();

COMMENT ON TABLE engagement.marketing_opt_out_requests IS 'CONFIDENTIAL: one marketing opt-out a person made through an unsubscribe link, forwarded once to Customer & Identity (FIX-ENG-007 D-10, D-11); deleted only by account erasure.';
COMMENT ON COLUMN engagement.marketing_opt_out_requests.user_id IS 'CONFIDENTIAL: the Customer & Identity user who unsubscribed; never logged.';
-- engagement.marketing_opt_out_requests.forwarded_at: INTERNAL: when Customer & Identity recorded the opt-out, written once (FIX-ENG-007 D-11).
-- engagement.marketing_opt_out_requests.stale_flagged_at: INTERNAL: when an unforwarded request was surfaced for a person, written once.
COMMENT ON FUNCTION engagement.reject_delete_unless_erased() IS 'FIX-ENG-004 D-12, FIX-ENG-007 D-14: a row of notifications, delivery_attempts, preference_projections, reviews, promotional_sends or marketing_opt_out_requests is deleted only on the ADR-0017 erasure path (reuses the _no_delete constraint names).';
COMMENT ON FUNCTION engagement.marketing_opt_out_requests_guard() IS 'FIX-ENG-007 D-11: identity fixed; forwarded_at and stale_flagged_at each written once.';
