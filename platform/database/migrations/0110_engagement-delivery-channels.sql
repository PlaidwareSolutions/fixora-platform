-- 0110_engagement-delivery-channels.sql (FIX-ENG-006; provisional number, renumbered by the lead at merge)
-- owner: engagement
--
-- The email spend guard of ADR-0020 (FIX-ENG-006 plan decision D-9). The evidence table records no
-- usage read of the provider's account, so Fixora counts its own sends: one row per send claimed
-- before a call to the email provider, keyed by the idempotency key the call carries (derived from
-- the delivery attempt), with the instant of the claim. A key is claimed once, so a repeated
-- hand-off of the same attempt is not counted twice. The claim takes a transaction advisory lock,
-- counts the claims of the current UTC day and month and inserts only while both counts stay within
-- the owner's configured limits (the limits are configuration, never a value here).
--
-- No personal data: no user id, address, notification id or provider reference, and no foreign key,
-- so an account erasure (ADR-0017) never lowers the count. Rows are never updated or deleted by
-- the application (append only); the retention class is deferred until OD-W7-14 names a period.
-- Expand only: one new table. Only SQL valid on PostgreSQL 16 and 18.

CREATE TABLE engagement.email_send_claims (
  idempotency_key text PRIMARY KEY CONSTRAINT email_send_claims_idempotency_key_check
    CHECK (char_length(idempotency_key) BETWEEN 1 AND 256 AND idempotency_key ~ '^[\x21-\x7e]+$'),
  claimed_at timestamptz NOT NULL CONSTRAINT email_send_claims_claimed_at_check
    CHECK (isfinite(claimed_at))
);

CREATE INDEX email_send_claims_claimed_at_idx ON engagement.email_send_claims (claimed_at);

CREATE TRIGGER email_send_claims_append_only
  BEFORE UPDATE OR DELETE ON engagement.email_send_claims
  FOR EACH ROW EXECUTE FUNCTION engagement.reject_append_only_change();

CREATE TRIGGER email_send_claims_no_truncate
  BEFORE TRUNCATE ON engagement.email_send_claims
  FOR EACH STATEMENT EXECUTE FUNCTION engagement.reject_append_only_change();

COMMENT ON TABLE engagement.email_send_claims IS 'INTERNAL: one row per email send claimed against the configured daily and monthly limits (ADR-0020 spend guard): the idempotency key and the claim instant only; append only.';
