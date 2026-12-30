-- 0186_commerce-not-taken-read-holds.sql (FIX-COM-005 box 4; G-COM-005-15)
-- owner: commerce
--
-- The holds of a first request that the payment provider showed when a staff member asked about every hold of
-- the homeowner (`commerce.not_taken_reads`), gone or not. Such a hold may be named by nothing else, so a later
-- charge or dispute of it can be joined to its request only through this row.
-- Only the provider's opaque reference is kept. Append only, like the read itself.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.not_taken_read_holds (
  read_id uuid NOT NULL REFERENCES commerce.not_taken_reads (id),
  provider_reference text NOT NULL CONSTRAINT not_taken_read_holds_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (read_id, provider_reference)
);

-- a charge or a dispute names the hold only
CREATE INDEX not_taken_read_holds_reference_idx
  ON commerce.not_taken_read_holds (provider_reference);

CREATE TRIGGER not_taken_read_holds_append_only
  BEFORE UPDATE OR DELETE ON commerce.not_taken_read_holds
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER not_taken_read_holds_no_truncate
  BEFORE TRUNCATE ON commerce.not_taken_read_holds
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.not_taken_read_holds IS 'CONFIDENTIAL: the card holds of a request that the payment provider showed in a read of every hold, by reference only (append only).';
COMMENT ON COLUMN commerce.not_taken_read_holds.provider_reference IS 'CONFIDENTIAL: the provider''s opaque identifier of the hold; never logged.';
