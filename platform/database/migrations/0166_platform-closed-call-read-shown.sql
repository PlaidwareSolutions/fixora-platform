-- 0166_platform-closed-call-read-shown.sql (G-COM-002-33)
-- owner: platform
--
-- What a read of the provider's record showed when it established nothing (finding NOTHING), and which
-- object of the provider it was about. Before, only the audit record said the first, and nothing said
-- the second, so a later "not paid" could not be compared with it. NONE: the provider showed nothing or
-- did not answer. NULL on a NOTHING row: kept before this file, not known. Expand only: two nullable
-- columns; no row is changed and the table stays append only. Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE platform.payment_closed_call_reads
  ADD COLUMN showed text CONSTRAINT payment_closed_call_reads_showed_check
    CHECK (showed IN ('NONE', 'PAID_OTHERWISE', 'PENDING', 'UNREADABLE')),
  -- the format of 0159
  ADD COLUMN showed_reference text CONSTRAINT payment_closed_call_reads_showed_reference_check
    CHECK (showed_reference ~ '^[\x21-\x3f\x41-\x7e]{1,255}$');

ALTER TABLE platform.payment_closed_call_reads
  ADD CONSTRAINT payment_closed_call_reads_showed_shape_check
    CHECK ((showed IS NULL OR finding = 'NOTHING')
      AND (showed_reference IS NULL
        OR (showed IS NOT NULL AND showed IN ('PAID_OTHERWISE', 'PENDING'))));

COMMENT ON COLUMN platform.payment_closed_call_reads.showed IS 'CONFIDENTIAL: what a read that established nothing showed; null for another finding, and when the row is older than this column.';
COMMENT ON COLUMN platform.payment_closed_call_reads.showed_reference IS 'CONFIDENTIAL: the provider reference of what was shown as paid otherwise or as pending; never logged.';
