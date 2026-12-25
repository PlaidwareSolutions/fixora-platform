-- 0152_commerce-hold-release-report.sql (G-COM-004-1, step 2)
-- owner: commerce
--
-- Commerce's record of a verified payment webhook accepts a report that a card hold ended without a
-- charge (subject AUTHORIZATION_RELEASE; ADR-0023 RH-10). Expand only: every row written under the
-- old list is valid under the new one; no row is changed. Only SQL valid on PostgreSQL 16 and 18.
--
-- Live before the provider's endpoint is subscribed to the cancellation event: without it the
-- recorder's insert is refused and the provider retries the report.

ALTER TABLE commerce.provider_event_facts
  DROP CONSTRAINT provider_event_facts_subject_check,
  ADD CONSTRAINT provider_event_facts_subject_check
    CHECK (subject IN ('AUTHORIZATION', 'AUTHORIZATION_ADJUSTMENT', 'AUTHORIZATION_RELEASE', 'CAPTURE', 'REFUND',
      'DISPUTE', 'PAYOUT_RELEASE', 'PAYOUT_PAID'));
