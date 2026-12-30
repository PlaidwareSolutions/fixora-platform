-- owner: platform
-- G-COM-005-44 (ADR-0019 PC-5, note of 2026-12-30): a hold that the provider answered with "pending" can be asked
-- about, and the read keeps in which status that hold was seen. `MADE` is a value of its own on purpose: the finding
-- `SUCCEEDED` of a read about a hold says that the hold was CHARGED, so a hold that was made never carries it. For
-- a version that does not know this column such a read establishes nothing.
--
-- The provisional number 0193: the last commit of the branch, renamed at landing.

ALTER TABLE platform.payment_closed_call_reads
  ADD COLUMN hold_shown text CONSTRAINT payment_closed_call_reads_hold_shown_check
    CHECK (hold_shown IN ('MADE', 'CANCELED', 'UNFINISHED')),
  -- a hold that was made stands and is not charged; one that was not made took nothing
  ADD CONSTRAINT payment_closed_call_reads_hold_shown_shape_check
    CHECK (hold_shown IS NULL
      OR (hold_shown = 'MADE' AND finding = 'NOTHING' AND showed IS NOT DISTINCT FROM 'HELD')
      OR (hold_shown <> 'MADE' AND finding = 'DECLINED'));

-- only a read of a request for a hold says in which status that hold was seen
CREATE FUNCTION platform.payment_closed_call_reads_hold_request() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM platform.payment_provider_calls c
     WHERE c.operation_id = NEW.operation_id
       AND c.operation IN ('authorize', 'replaceAuthorization')
  ) THEN
    RAISE EXCEPTION 'only a request for a hold is read for its hold'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_closed_call_reads_hold_request';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_closed_call_reads_hold_request
  BEFORE INSERT ON platform.payment_closed_call_reads
  FOR EACH ROW WHEN (NEW.hold_shown IS NOT NULL)
  EXECUTE FUNCTION platform.payment_closed_call_reads_hold_request();

COMMENT ON COLUMN platform.payment_closed_call_reads.hold_shown IS 'CONFIDENTIAL: of a hold that the provider had answered with "pending", the status it was seen in: made and standing with exactly the asked amount, cancelled, or never completed; null for every other read.';
