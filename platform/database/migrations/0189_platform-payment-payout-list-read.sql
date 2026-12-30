-- 0189_platform-payment-payout-list-read.sql (G-COM-005-19)
-- owner: platform
--
-- A staff member asks the provider about a payout request that was sent more often than payouts are named
-- for it, or for which nobody named one. The read then looks at the account's whole payout list instead of
-- the named payouts only. The row must say so, and how often the request had been sent at that moment: a
-- finding counts only until the request is sent once more.
-- Such a read may find no payout of the request at all. Its list of payouts is then empty, and it found
-- NOTHING; a read of named payouts still needs at least one.
-- The list can also show payouts that name no request, which somebody may have made by hand. The read keeps how
-- many of them did not fail, so the person who confirms is told.
-- Expand only: two nullable columns, and two checks replaced by wider ones. Every row written under the old
-- checks is valid under the new ones; no row is changed. The table stays append only.
-- Live before any code that writes the new columns.
-- Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE platform.payment_payout_reads
  ADD COLUMN attempts_listed integer
    CONSTRAINT payment_payout_reads_attempts_listed_check CHECK (attempts_listed > 0),
  ADD COLUMN unnamed_payouts integer
    CONSTRAINT payment_payout_reads_unnamed_payouts_check CHECK (unnamed_payouts >= 0),
  ADD CONSTRAINT payment_payout_reads_unnamed_listed_check CHECK (
    (unnamed_payouts IS NULL OR attempts_listed IS NOT NULL)
    AND (attempts_listed IS NULL OR finding = 'NOTHING' OR unnamed_payouts IS NOT NULL)
  ),
  DROP CONSTRAINT payment_payout_reads_asked_references_check,
  ADD CONSTRAINT payment_payout_reads_asked_references_check CHECK (
    cardinality(asked_references) = 0
    OR (
      array_to_string(asked_references, ' ') ~ '^[\x21-\x3f\x41-\x7e]{1,255}( [\x21-\x3f\x41-\x7e]{1,255})*$'
      AND cardinality(string_to_array(array_to_string(asked_references, ' '), ' '))
        = cardinality(asked_references)
    )
  ),
  DROP CONSTRAINT payment_payout_reads_basis_check,
  ADD CONSTRAINT payment_payout_reads_basis_check CHECK (
    (asked_references IS NULL AND reports_seen IS NULL AND undeclined_reports_seen IS NULL
      AND provider_reference IS NULL AND shown_not_failed IS NULL AND attempts_listed IS NULL)
    OR (
      asked_references IS NOT NULL
      AND (cardinality(asked_references) > 0
        OR (attempts_listed IS NOT NULL AND finding = 'NOTHING'))
      AND array_position(asked_references, NULL) IS NULL
      AND reports_seen IS NOT NULL
      AND undeclined_reports_seen IS NOT NULL
      AND undeclined_reports_seen BETWEEN 0 AND reports_seen
      AND shown_not_failed IS NOT NULL
      AND (finding = 'NOTHING' OR shown_not_failed = (finding = 'PAID'))
      AND (finding = 'NOTHING') = (provider_reference IS NULL)
      AND (provider_reference IS NULL OR provider_reference = ANY (asked_references))
    )
  );

COMMENT ON COLUMN platform.payment_payout_reads.attempts_listed IS 'INTERNAL: how often the request had been sent when a read looked at the whole payout list of the account; NULL for a read of the named payouts only.';
COMMENT ON COLUMN platform.payment_payout_reads.unnamed_payouts IS 'INTERNAL: how many payouts of that list name no request of Fixora and did not fail; NULL when the whole list was not read to its end.';
