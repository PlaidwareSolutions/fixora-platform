-- 0159_commerce-hold-release-states.sql (G-COM-004-1, step 3, first part)
-- owner: commerce
--
-- The hold of an ended job is freed (ADR-0023). Expand only: every row written under the old rules is
-- valid under the new ones; no row is changed. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. commerce.payments accepts two more states: VOID_PENDING (the release was asked for) and VOIDED (the
--    whole hold is gone). payments_live_work_order_key is unchanged: both keep the work order taken.
-- 2. commerce.provider_call_intents accepts the release. It names the hold and nothing else. No person asks
--    for it, so asked_by_user_id is null for it, and for it only.
-- 3. provider_call_intents_release_key: at most one release for a payment, for all time. The provider-call
--    record stops a repeat of one operation id only, so two ids for one hold must never both be recorded.

ALTER TABLE commerce.payments
  DROP CONSTRAINT payments_state_check,
  ADD CONSTRAINT payments_state_check CHECK (state IN (
    'CREATED', 'AUTHORIZATION_PENDING', 'AUTHORIZED', 'CAPTURE_PENDING', 'CAPTURED',
    'AUTH_FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED', 'VOID_PENDING', 'VOIDED'
  ));

ALTER TABLE commerce.provider_call_intents
  DROP CONSTRAINT provider_call_intents_command_check,
  ADD CONSTRAINT provider_call_intents_command_check CHECK (command IN (
    'AuthorizePayment', 'AdjustAuthorization', 'CapturePayment', 'RefundPayment', 'ReleaseAuthorization'
  )),
  DROP CONSTRAINT provider_call_intents_provider_operation_check,
  ADD CONSTRAINT provider_call_intents_provider_operation_check CHECK (provider_operation IN (
    'authorize', 'adjustAuthorization', 'capture', 'refund', 'releaseAuthorization'
  )),
  DROP CONSTRAINT provider_call_intents_shape_check,
  ADD CONSTRAINT provider_call_intents_shape_check CHECK (
    (command = 'AuthorizePayment' AND provider_operation = 'authorize'
      AND scope_version_id IS NOT NULL
      AND payment_authorization_id IS NULL AND refund_id IS NULL AND split_policy_name IS NULL)
    OR (command = 'AdjustAuthorization' AND provider_operation = 'adjustAuthorization'
      AND scope_version_id IS NOT NULL AND payment_authorization_id IS NOT NULL
      AND refund_id IS NULL AND split_policy_name IS NULL)
    OR (command = 'CapturePayment' AND provider_operation = 'capture'
      AND payment_authorization_id IS NOT NULL AND split_policy_name IS NOT NULL
      AND scope_version_id IS NULL AND refund_id IS NULL)
    OR (command = 'RefundPayment' AND provider_operation = 'refund'
      AND refund_id IS NOT NULL
      AND scope_version_id IS NULL AND payment_authorization_id IS NULL
      AND split_policy_name IS NULL)
    OR (command = 'ReleaseAuthorization' AND provider_operation = 'releaseAuthorization'
      AND payment_authorization_id IS NOT NULL
      AND scope_version_id IS NULL AND refund_id IS NULL AND split_policy_name IS NULL)
  ),
  ALTER COLUMN asked_by_user_id DROP NOT NULL,
  ADD CONSTRAINT provider_call_intents_asker_check
    CHECK ((asked_by_user_id IS NULL) = (command = 'ReleaseAuthorization'));

CREATE UNIQUE INDEX provider_call_intents_release_key
  ON commerce.provider_call_intents (payment_id)
  WHERE command = 'ReleaseAuthorization';
