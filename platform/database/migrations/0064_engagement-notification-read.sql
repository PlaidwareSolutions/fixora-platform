-- 0064_engagement-notification-read.sql (FIX-ENG-002)
-- owner: engagement
--
-- The read state of the in-app inbox (FIX-ENG-002 plan D-9; outline A-3; the FIX-ENG-001 D-6
-- hand-off "the inbox read state is the in-app channel behaviour (FIX-ENG-002): an expand migration
-- if it needs a column"). Expand only: one nullable column, its named constraints, one guard trigger
-- and one partial index. No row is touched, nothing is deleted, no state or arrow of the
-- Notification machine changes: being read is not a state of specification section 5. Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- read_at is when the recipient marked a delivered in-app notice read. It is written once, never
-- cleared or moved; only a DELIVERED notice can carry it (DELIVERED is terminal, so it stays so),
-- and never before the notice existed. The partial index serves the recipient's unread count.

ALTER TABLE engagement.notifications
  ADD COLUMN read_at timestamptz
    CONSTRAINT notifications_read_at_check CHECK (read_at IS NULL OR isfinite(read_at));

ALTER TABLE engagement.notifications
  ADD CONSTRAINT notifications_read_delivered_check
    CHECK (read_at IS NULL OR (state = 'DELIVERED' AND channel = 'IN_APP'));

ALTER TABLE engagement.notifications
  ADD CONSTRAINT notifications_read_order_check
    CHECK (read_at IS NULL OR read_at >= created_at);

-- a read mark, once written, is fixed
CREATE FUNCTION engagement.notifications_read_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at THEN
    RAISE EXCEPTION 'engagement.notifications read_at is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'notifications_read_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_read_guard_update
  BEFORE UPDATE ON engagement.notifications
  FOR EACH ROW EXECUTE FUNCTION engagement.notifications_read_guard();

CREATE INDEX notifications_unread_idx
  ON engagement.notifications (recipient_user_id)
  WHERE channel = 'IN_APP' AND state = 'DELIVERED' AND read_at IS NULL;

COMMENT ON COLUMN engagement.notifications.read_at IS 'CONFIDENTIAL: when the recipient marked the delivered in-app notice read; written once (FIX-ENG-002 D-9); never logged.';
COMMENT ON FUNCTION engagement.notifications_read_guard() IS 'FIX-ENG-002 D-9: a read mark is written once (notifications_read_fixed).';
