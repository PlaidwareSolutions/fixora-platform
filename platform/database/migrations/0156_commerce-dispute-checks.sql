-- 0156_commerce-dispute-checks.sql (FIX-COM-005; G-COM-005-5, G-COM-005-8)
-- owner: commerce
--
-- What the payment provider's own record showed when a staff member asked for every dispute of a
-- payment (docs/04-domains/07-commerce.md, amendment of 2026-12-24 "disputes that the reports cannot
-- settle"). Expand only: one new table; no row is changed. Only SQL valid on PostgreSQL 16 and 18.
--
-- One row per completed read; the row whose read STARTED last is the latest answer, so a slow older
-- read never replaces a newer one. `finding` is ALL_WON only when the list was read to its end, holds
-- exactly the disputes Fixora knows of for the payment, and every one is won; every other value says
-- why the payout stays refused. `started_at` is the database clock just before the provider was
-- asked: a report recorded at or after it is judged on its own. `known_reports` counts the reports
-- from before it that were known when the finding was made: one saved later, by a transaction that had
-- begun earlier, raises the count, and the finding no longer stands. No provider reference, amount or
-- reason is kept (the reason is on the audit row). Retention: the deferred class
-- commerce-dispute-check, blocked by OD-W6-14 like every commerce record.

CREATE TABLE commerce.dispute_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES commerce.payments (id),
  asked_by_user_id uuid NOT NULL,
  finding text NOT NULL CONSTRAINT dispute_checks_finding_check
    CHECK (finding IN ('ALL_WON', 'OPEN', 'LOST', 'OTHER', 'UNKNOWN_DISPUTE', 'MISSING_DISPUTE',
      'NOT_READ')),
  started_at timestamptz NOT NULL CONSTRAINT dispute_checks_started_at_check
    CHECK (isfinite(started_at)),
  known_reports integer NOT NULL CONSTRAINT dispute_checks_known_reports_check
    CHECK (known_reports >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX dispute_checks_latest_idx
  ON commerce.dispute_checks (payment_id, started_at DESC, id DESC);

CREATE TRIGGER dispute_checks_append_only
  BEFORE UPDATE OR DELETE ON commerce.dispute_checks
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER dispute_checks_no_truncate
  BEFORE TRUNCATE ON commerce.dispute_checks
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.dispute_checks IS 'CONFIDENTIAL: what the payment provider showed when a staff member asked for every dispute of a payment: the payment, the staff member''s internal id, a closed code and instants (append only).';
