-- 0155_platform-payment-payout-read-basis.sql (G-COM-005-9, way 1)
-- owner: platform
--
-- A staff member asks again about a stuck payout: its request ended without moving it, because the
-- provider's answers disagree or do not fit (docs/implementation/G-COM-005-9-read-stuck-plan.md).
-- Such a payout can have more than one provider reference: the call's own and those of reports. A
-- read of it asks about all of them, so the row must say which ones, how many reports were known,
-- how many of those did not say "failed", which payout the finding is about, and whether the provider
-- showed one of them as pending or paid. A confirmation is
-- refused once any of that has changed; a confirmed failure stops counting once a later report does
-- not say "failed".
-- Expand only: five nullable columns; no row is changed. A row without them is a read of 0150, of
-- the one reference the call holds. The table stays append only.
-- Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE platform.payment_payout_reads
  -- every reference has the format of 0067 and 0152, without "@": none can hold a sentence or an
  -- e-mail address. A CHECK cannot look at each element, so they are joined with a space, which no
  -- reference has, and counted again
  ADD COLUMN asked_references text[]
    CONSTRAINT payment_payout_reads_asked_references_check CHECK (
      array_to_string(asked_references, ' ') ~ '^[\x21-\x3f\x41-\x7e]{1,255}( [\x21-\x3f\x41-\x7e]{1,255})*$'
      AND cardinality(string_to_array(array_to_string(asked_references, ' '), ' '))
        = cardinality(asked_references)
    ),
  ADD COLUMN reports_seen integer,
  ADD COLUMN undeclined_reports_seen integer,
  ADD COLUMN provider_reference text
    CONSTRAINT payment_payout_reads_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$'),
  ADD COLUMN shown_not_failed boolean,
  ADD CONSTRAINT payment_payout_reads_basis_check CHECK (
    (asked_references IS NULL AND reports_seen IS NULL AND undeclined_reports_seen IS NULL
      AND provider_reference IS NULL AND shown_not_failed IS NULL)
    OR (
      asked_references IS NOT NULL
      AND cardinality(asked_references) > 0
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

COMMENT ON COLUMN platform.payment_payout_reads.asked_references IS 'CONFIDENTIAL: the provider''s opaque payout references this read asked about; never logged.';
COMMENT ON COLUMN platform.payment_payout_reads.reports_seen IS 'INTERNAL: how many provider reports about the request were recorded before the read.';
COMMENT ON COLUMN platform.payment_payout_reads.undeclined_reports_seen IS 'INTERNAL: how many of those reports did not say that the payout failed.';
COMMENT ON COLUMN platform.payment_payout_reads.provider_reference IS 'CONFIDENTIAL: the provider''s opaque reference of the payout the finding is about; never logged.';
COMMENT ON COLUMN platform.payment_payout_reads.shown_not_failed IS 'INTERNAL: whether the provider showed one of those payouts as pending or paid.';
COMMENT ON TABLE platform.payment_payout_reads IS 'CONFIDENTIAL: what the payment provider showed when a staff member asked about a payout it never reported on, or a stuck one (ADR-0019 PC-5, amendment 2026-12-24; G-COM-005-9): the call, the finding, its times and, for a stuck payout, the provider references asked about. No amount or person. Written only by @fixora/platform-payments; append only.';
