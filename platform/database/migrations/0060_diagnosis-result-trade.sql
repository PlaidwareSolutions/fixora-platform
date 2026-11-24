-- 0060_diagnosis-result-trade.sql (FIX-DIAG-010; number allotted by the lead at merge)
-- owner: diagnosis-ai
--
-- The bookable trade a named reviewer gives a published result (FIX-DIAG-010 plan decisions D-1,
-- D-5 and D-10; founder round 20, D-2b lead-adopted; Diagnosis specification amendment A-52).
-- Expand only: one nullable column, one check and one guard trigger on an existing table. Only SQL
-- valid on PostgreSQL 16 and 18. No row is written or changed.
--
-- 1. diagnosis.recommendations.trade_code: the trade the reviewer named, an opaque code of Marketplace
--    Supply's trades (Diagnosis keeps no trade list; the command checks the code through its
--    TradeCatalog port before the insert). NULL means the result names no trade and offers no
--    booking: every existing row, and every result whose reviewer named none. Its source is the row's
--    human_review_id (the review names the reviewer) and its time is the row's recorded_at.
-- 2. recommendations_trade_source_check: only a HUMAN_REVIEWED row may carry a trade. An AI result
--    never names a bookable trade (plan D-10), whatever code writes it.
-- 3. recommendations_trade_code_fixed: the trade of a recorded result never changes. The
--    specification defines no correction of a published result, so an UPDATE that changes the trade
--    is refused (the repository has no update path; this is the guard behind it).

ALTER TABLE diagnosis.recommendations
  ADD COLUMN trade_code text CONSTRAINT recommendations_trade_code_check
    CHECK (trade_code ~ '^[A-Z][A-Z0-9_]{0,63}$');

ALTER TABLE diagnosis.recommendations
  ADD CONSTRAINT recommendations_trade_source_check
    CHECK (trade_code IS NULL OR source_type = 'HUMAN_REVIEWED');

CREATE FUNCTION diagnosis.recommendations_trade_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.trade_code IS DISTINCT FROM OLD.trade_code THEN
    RAISE EXCEPTION 'diagnosis.recommendations trade_code is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'recommendations_trade_code_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER recommendations_trade_guard_update
  BEFORE UPDATE ON diagnosis.recommendations
  FOR EACH ROW EXECUTE FUNCTION diagnosis.recommendations_trade_guard();
