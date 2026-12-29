-- 0173_commerce-not-taken-reads.sql (FIX-COM-005 box 2; G-COM-002-16)
-- owner: commerce
--
-- The way out for a request to the payment provider whose outcome nobody knows and that never arrived: a
-- first hold, a raise, a charge or a refund. One staff member asks the provider (`not_taken_reads`: whether
-- its own record shows that nothing was taken). Another one confirms exactly that read
-- (`not_taken_confirmations`), and only then does the request stand in nothing's way any more. The database
-- holds both rules itself: two different people, and only a read that found nothing.
-- Append only: a later read never changes an earlier one, and a confirmation is made once.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.not_taken_reads (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES commerce.payments (id),
  operation_id uuid NOT NULL REFERENCES commerce.provider_call_intents (operation_id),
  read_by_user_id uuid NOT NULL,
  -- true: the provider's own record shows that this request never arrived
  nothing_taken boolean NOT NULL,
  -- true, for a raise only: the provider shows its hold as gone, and never charged
  hold_gone boolean NOT NULL DEFAULT false CONSTRAINT not_taken_reads_hold_gone_check
    CHECK (nothing_taken OR NOT hold_gone),
  -- the database's clock, before the provider was asked
  started_at timestamptz NOT NULL CONSTRAINT not_taken_reads_started_at_check
    CHECK (isfinite(started_at)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- what a confirmation names
  CONSTRAINT not_taken_reads_named_key UNIQUE (id, operation_id, read_by_user_id, nothing_taken)
);

CREATE INDEX not_taken_reads_latest_idx
  ON commerce.not_taken_reads (operation_id, started_at DESC, id DESC);

CREATE TRIGGER not_taken_reads_append_only
  BEFORE UPDATE OR DELETE ON commerce.not_taken_reads
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER not_taken_reads_no_truncate
  BEFORE TRUNCATE ON commerce.not_taken_reads
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TABLE commerce.not_taken_confirmations (
  operation_id uuid PRIMARY KEY,
  read_id uuid NOT NULL,
  read_by_user_id uuid NOT NULL,
  nothing_taken boolean NOT NULL CONSTRAINT not_taken_confirmations_nothing_check
    CHECK (nothing_taken),
  confirmed_by_user_id uuid NOT NULL CONSTRAINT not_taken_confirmations_two_people_check
    CHECK (confirmed_by_user_id <> read_by_user_id),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT not_taken_confirmations_read_fkey
    FOREIGN KEY (read_id, operation_id, read_by_user_id, nothing_taken)
    REFERENCES commerce.not_taken_reads (id, operation_id, read_by_user_id, nothing_taken)
);

CREATE TRIGGER not_taken_confirmations_append_only
  BEFORE UPDATE OR DELETE ON commerce.not_taken_confirmations
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER not_taken_confirmations_no_truncate
  BEFORE TRUNCATE ON commerce.not_taken_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.not_taken_reads IS 'CONFIDENTIAL: what the payment provider showed when a staff member asked whether a request with an unknown outcome ever arrived, who asked and when (append only).';
COMMENT ON COLUMN commerce.not_taken_reads.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the read; never logged.';
COMMENT ON TABLE commerce.not_taken_confirmations IS 'CONFIDENTIAL: the second staff member who confirmed that a request never arrived at the payment provider, and by which read (append only).';
COMMENT ON COLUMN commerce.not_taken_confirmations.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the read; never logged.';
COMMENT ON COLUMN commerce.not_taken_confirmations.confirmed_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed it; never logged.';
