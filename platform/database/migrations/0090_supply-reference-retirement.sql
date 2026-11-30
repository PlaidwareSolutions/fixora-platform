-- 0090_supply-reference-retirement.sql (FIX-SUP-007; reserved as 0104, a batch placeholder of 2026-11-29 the lead may shift at merge)
-- owner: marketplace-supply
--
-- The retire flag of trades and skills (FIX-SUP-007 plan decisions D-6 to D-8; OD-W8-23 option A,
-- adopted and reported in founder round 23: a retired code is hidden from new choices and refused for
-- new results, kept for history; no rename, no delete). Expand only: one nullable column on each of
-- two existing tables and one guard trigger per table. Only SQL valid on PostgreSQL 16 and 18. No row
-- is written or changed: every existing trade and skill stays active (NULL).
--
-- 1. supply.trades.retired_at, supply.skills.retired_at: NULL is active; the instant staff retired
--    the code otherwise. A skill whose trade is retired counts as retired by derivation (the
--    application reads both); the skill row itself is not stamped. Who retired it and why (a
--    pattern-checked reason code) are in the audit row of the RetireTrade or RetireSkill command.
-- 2. trades_reference_guard, skills_reference_guard (constraints trades_reference_fixed,
--    skills_reference_fixed): the code (and a skill's trade) never changes,
--    and retired_at, once set, never changes or clears (there is no un-retire). The only UPDATE the
--    repository issues sets retired_at on an active row.
-- 3. trades_no_delete, skills_no_delete and the two no_truncate statement triggers (function
--    supply.reference_reject_delete): a trade or a
--    skill is never deleted, whatever issues the statement; retirement is the only remedy.

ALTER TABLE supply.trades ADD COLUMN retired_at timestamptz;

ALTER TABLE supply.skills ADD COLUMN retired_at timestamptz;

CREATE FUNCTION supply.trades_reference_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR NEW.trade_code IS DISTINCT FROM OLD.trade_code THEN
    RAISE EXCEPTION 'supply.trades id, created_at and trade_code are fixed: a renamed trade is a new code'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'trades_reference_fixed';
  END IF;
  IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
    RAISE EXCEPTION 'supply.trades retired_at is fixed once set: a retired code stays retired'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'trades_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION supply.skills_reference_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR NEW.skill_code IS DISTINCT FROM OLD.skill_code OR NEW.trade_id IS DISTINCT FROM OLD.trade_id THEN
    RAISE EXCEPTION 'supply.skills id, created_at, skill_code and trade_id are fixed: a renamed skill is a new code'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'skills_reference_fixed';
  END IF;
  IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
    RAISE EXCEPTION 'supply.skills retired_at is fixed once set: a retired code stays retired'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'skills_reference_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trades_reference_guard_update
  BEFORE UPDATE ON supply.trades
  FOR EACH ROW EXECUTE FUNCTION supply.trades_reference_guard();

CREATE TRIGGER skills_reference_guard_update
  BEFORE UPDATE ON supply.skills
  FOR EACH ROW EXECUTE FUNCTION supply.skills_reference_guard();

CREATE FUNCTION supply.reference_reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: retire the code instead', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

CREATE TRIGGER trades_no_delete
  BEFORE DELETE ON supply.trades
  FOR EACH ROW EXECUTE FUNCTION supply.reference_reject_delete();

CREATE TRIGGER skills_no_delete
  BEFORE DELETE ON supply.skills
  FOR EACH ROW EXECUTE FUNCTION supply.reference_reject_delete();

CREATE TRIGGER trades_no_truncate
  BEFORE TRUNCATE ON supply.trades
  FOR EACH STATEMENT EXECUTE FUNCTION supply.reference_reject_delete();

CREATE TRIGGER skills_no_truncate
  BEFORE TRUNCATE ON supply.skills
  FOR EACH STATEMENT EXECUTE FUNCTION supply.reference_reject_delete();
