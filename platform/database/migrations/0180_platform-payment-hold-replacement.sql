-- 0180_platform-payment-hold-replacement.sql (G-HO-013-H5-1)
-- owner: platform
--
-- The provider-call record accepts a second hold that takes the place of an earlier one (ADR-0023
-- RH-11; ADR-0021, amendment of 2026-12-29). Expand only: no row is changed, and code that does not
-- know the operation keeps running. Only SQL valid on PostgreSQL 16 and 18.

ALTER TABLE platform.payment_provider_calls
  DROP CONSTRAINT payment_provider_calls_operation_check,
  ADD CONSTRAINT payment_provider_calls_operation_check
    CHECK (operation IN ('createCustomerReference', 'createPaymentEntry', 'authorize', 'adjustAuthorization', 'replaceAuthorization', 'releaseAuthorization', 'capture', 'refund', 'onboardPayee', 'createPayout'));
