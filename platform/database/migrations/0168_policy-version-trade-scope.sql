-- 0168_policy-version-trade-scope.sql (C-10)
-- owner: trust-risk
--
-- C-10 (founder direction 6 of 2026-12-28; ADR-0010 PE-2 as amended): a policy version may be
-- for one trade. The column exists since 0010 with a rule that it is always null; this drops that rule
-- and nothing else. The scope of a version stays immutable, and the exclusivity trigger of 0010 already
-- compares the trade. Every stored version keeps null: every trade. Whether a policy takes a trade is
-- decided by its declaration in the application, which refuses it by default.
--
-- Going back: an earlier release never writes the column, and reads a version for one trade as one for
-- every trade. So before an earlier release runs again, retire each version whose scope_trade_id is not
-- null. Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE risk.policy_versions DROP CONSTRAINT policy_versions_scope_trade_id_check;

COMMENT ON COLUMN risk.policy_versions.scope_trade_id IS 'INTERNAL: the one trade the version is for (Marketplace & Supply id); null for every trade';
