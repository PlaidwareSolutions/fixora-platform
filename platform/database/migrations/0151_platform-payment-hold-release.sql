-- 0151_platform-payment-hold-release.sql (G-COM-004-1, step 2)
-- owner: platform
--
-- The provider-call record accepts the release of a card hold (ADR-0023 RH-4, RH-9; plan
-- docs/implementation/G-COM-004-1-plan.md). Expand only: no row is changed, and code that knows
-- neither the operation nor the column keeps running. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. The list of operations gains releaseAuthorization. Every row written under the old list is
--    valid under the new one.
-- 2. hold_already_ended, on a succeeded release only, so a replay after a crash still says it:
--    false when this call ended the hold, true when the hold had ended before it or expired by
--    itself, NULL when the provider did not say how it ended.
--
-- Live before any code that reads the new column.

ALTER TABLE platform.payment_provider_calls
  DROP CONSTRAINT payment_provider_calls_operation_check,
  ADD CONSTRAINT payment_provider_calls_operation_check
    CHECK (operation IN ('createCustomerReference', 'createPaymentEntry', 'authorize', 'adjustAuthorization', 'releaseAuthorization', 'capture', 'refund', 'onboardPayee', 'createPayout')),
  ADD COLUMN hold_already_ended boolean,
  ADD CONSTRAINT payment_provider_calls_hold_already_ended_check
    CHECK (hold_already_ended IS NULL OR (operation = 'releaseAuthorization' AND state = 'SUCCEEDED'));

COMMENT ON COLUMN platform.payment_provider_calls.hold_already_ended IS 'INTERNAL: on a succeeded release of a card hold, whether the hold had already ended before the call or expired by itself (ADR-0023 RH-9).';
