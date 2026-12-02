-- 0147_commerce-dispute-outcome.sql (FIX-COM-002 Part 12; G-COM-004-7)
-- owner: commerce
--
-- The provider's outcome of a dispute (owner decision 2026-12-02, OD-W6-13 for now: staff handle
-- each dispute and no evidence is sent automatically; plan docs/implementation/FIX-COM-002-plan.md
-- P12-D1 to P12-D8). Only SQL valid on PostgreSQL 16 and 18. Expand only: one nullable column.
--
-- commerce.disputes.outcome: what the provider reported when it closed the dispute, written once
-- with the resolution: WON (the charge stands), LOST (the charge was returned to the cardholder)
-- or OTHER (any other closing the provider reports). NULL while the dispute is open. The existing
-- guard already fixes a resolved dispute, so the outcome cannot change after it is written.
-- No dispute row exists in any environment (no deployable composes a provider yet).

ALTER TABLE commerce.disputes
  ADD COLUMN outcome text CONSTRAINT disputes_outcome_check
    CHECK (outcome IN ('WON', 'LOST', 'OTHER'));

ALTER TABLE commerce.disputes
  ADD CONSTRAINT disputes_outcome_shape_check
    CHECK (outcome IS NULL OR status = 'RESOLVED');
