-- 0159_commerce-payout-named-request.sql (G-COM-002-20, part 2)
-- owner: commerce
--
-- What a payout report's own data says about Fixora's request (ADR-0021 SC-5, amendment 2026-12-25):
-- Stripe repeats the operation id that Fixora wrote on the payout. Kept apart from
-- echoed_operation_id, by which the provider sweep joins a report and applies it: this id can be
-- edited at the provider, so it stops a retry and names the request to a person, and never applies a
-- report. UNCLEAR: it is not an operation id, it disagrees with the key or with the recorded call, or
-- it names a request of another company; such a report is not joined. Expand only: one nullable column;
-- no row is changed. A row written before it keeps NULL. The table stays append only. Only SQL valid
-- on PostgreSQL 16 and 18.

ALTER TABLE commerce.provider_event_facts
  ADD COLUMN named_request text CONSTRAINT provider_event_facts_named_request_check
    CHECK (named_request ~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|UNCLEAR)$');

ALTER TABLE commerce.provider_event_facts
  ADD CONSTRAINT provider_event_facts_named_request_payout_check
    CHECK (named_request IS NULL OR subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID'));

COMMENT ON COLUMN commerce.provider_event_facts.named_request IS 'CONFIDENTIAL: the Fixora operation id a payout report''s own metadata names, or UNCLEAR; it never applies a report; never logged.';
