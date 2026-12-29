-- 0180_commerce-payout-report-company.sql (G-COM-002-20, part 3; a provisional number until landing)
-- owner: commerce
--
-- Which company's provider account a payout report came from. A report can name neither a request of
-- Fixora nor a payout Fixora knows; the account is then all that says whose payout it is, and a new
-- payout request to that company waits until a person has looked. The recorder writes it once, from the
-- account the provider's signed event names. NULL: the account is not one Fixora holds, or the row is
-- older than this column; such a report stops nothing. It never applies a report.
--
-- Expand only: one nullable column and its index; no row is changed. The table stays append only. Only
-- SQL valid on PostgreSQL 16 and 18.

ALTER TABLE commerce.provider_event_facts
  ADD COLUMN payee_provider_reference_id uuid
    REFERENCES commerce.payee_provider_references (id);

ALTER TABLE commerce.provider_event_facts
  ADD CONSTRAINT provider_event_facts_payee_payout_check
    CHECK (payee_provider_reference_id IS NULL OR subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID'));

CREATE INDEX provider_event_facts_payee_idx
  ON commerce.provider_event_facts (payee_provider_reference_id)
  WHERE payee_provider_reference_id IS NOT NULL;

COMMENT ON COLUMN commerce.provider_event_facts.payee_provider_reference_id IS 'CONFIDENTIAL: the company whose provider account sent a payout report, when Fixora holds that account; it never applies a report; never logged.';
