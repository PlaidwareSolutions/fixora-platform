-- 0175_commerce-hold-replacement.sql (G-HO-013-H5-1)
-- owner: commerce
--
-- A new hold takes the place of an earlier one (ADR-0023 RH-11 to RH-15; Commerce specification, amendment of
-- 2026-12-29). Expand only: every row written under the old rules is valid under the new ones; no row is
-- changed. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. commerce.provider_call_intents accepts the request for a second hold (AdjustAuthorization by
--    replaceAuthorization), which names the hold it replaces, and the release of that replaced hold
--    (ReleaseReplacedHold). Nobody asks for the second one, so it names no person.
-- 2. other_method_entered: the homeowner entered another card for the new hold. No card reference is kept, so
--    such a request can never be built again from this record.
-- 3. provider_call_intents_replacement_key: one open request for a new hold for each payment, so two sends at
--    once can never both ask. provider_call_intents_replaced_hold_key: one release for each replaced hold.
-- 4. commerce.provider_event_facts accepts a report about a second hold (subject AUTHORIZATION_REPLACEMENT).
--
-- Live before any code that asks for a second hold.

ALTER TABLE commerce.provider_call_intents
  ADD COLUMN other_method_entered boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT provider_call_intents_command_check,
  ADD CONSTRAINT provider_call_intents_command_check CHECK (command IN (
    'AuthorizePayment', 'AdjustAuthorization', 'CapturePayment', 'RefundPayment', 'ReleaseAuthorization',
    'ReleaseReplacedHold'
  )),
  DROP CONSTRAINT provider_call_intents_provider_operation_check,
  ADD CONSTRAINT provider_call_intents_provider_operation_check CHECK (provider_operation IN (
    'authorize', 'adjustAuthorization', 'replaceAuthorization', 'capture', 'refund', 'releaseAuthorization'
  )),
  DROP CONSTRAINT provider_call_intents_shape_check,
  ADD CONSTRAINT provider_call_intents_shape_check CHECK (
    (command = 'AuthorizePayment' AND provider_operation = 'authorize'
      AND scope_version_id IS NOT NULL
      AND payment_authorization_id IS NULL AND refund_id IS NULL AND split_policy_name IS NULL)
    OR (command = 'AdjustAuthorization'
      AND provider_operation IN ('adjustAuthorization', 'replaceAuthorization')
      AND scope_version_id IS NOT NULL AND payment_authorization_id IS NOT NULL
      AND refund_id IS NULL AND split_policy_name IS NULL)
    OR (command = 'CapturePayment' AND provider_operation = 'capture'
      AND payment_authorization_id IS NOT NULL AND split_policy_name IS NOT NULL
      AND scope_version_id IS NULL AND refund_id IS NULL)
    OR (command = 'RefundPayment' AND provider_operation = 'refund'
      AND refund_id IS NOT NULL
      AND scope_version_id IS NULL AND payment_authorization_id IS NULL
      AND split_policy_name IS NULL)
    OR (command IN ('ReleaseAuthorization', 'ReleaseReplacedHold')
      AND provider_operation = 'releaseAuthorization'
      AND payment_authorization_id IS NOT NULL
      AND scope_version_id IS NULL AND refund_id IS NULL AND split_policy_name IS NULL)
  ),
  DROP CONSTRAINT provider_call_intents_asker_check,
  ADD CONSTRAINT provider_call_intents_asker_check CHECK (
    CASE command
      WHEN 'ReleaseAuthorization' THEN (asked_by_user_id IS NULL) = (kept_hold_decision_id IS NULL)
      WHEN 'ReleaseReplacedHold' THEN asked_by_user_id IS NULL
      ELSE asked_by_user_id IS NOT NULL END
  ),
  ADD CONSTRAINT provider_call_intents_other_method_check CHECK (
    NOT other_method_entered OR provider_operation = 'replaceAuthorization'
  );

CREATE UNIQUE INDEX provider_call_intents_replacement_key
  ON commerce.provider_call_intents (payment_id)
  WHERE provider_operation = 'replaceAuthorization' AND resolution IS NULL;

CREATE UNIQUE INDEX provider_call_intents_replaced_hold_key
  ON commerce.provider_call_intents (payment_authorization_id)
  WHERE command = 'ReleaseReplacedHold';

CREATE OR REPLACE FUNCTION commerce.provider_call_intents_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.command IS DISTINCT FROM OLD.command
    OR NEW.provider_operation IS DISTINCT FROM OLD.provider_operation
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.scope_version_id IS DISTINCT FROM OLD.scope_version_id
    OR NEW.payment_authorization_id IS DISTINCT FROM OLD.payment_authorization_id
    OR NEW.refund_id IS DISTINCT FROM OLD.refund_id
    OR NEW.split_policy_name IS DISTINCT FROM OLD.split_policy_name
    OR NEW.split_policy_version IS DISTINCT FROM OLD.split_policy_version
    OR NEW.split_rate_bps IS DISTINCT FROM OLD.split_rate_bps
    OR NEW.kept_hold_decision_id IS DISTINCT FROM OLD.kept_hold_decision_id
    OR NEW.asked_by_user_id IS DISTINCT FROM OLD.asked_by_user_id
    OR NEW.other_method_entered IS DISTINCT FROM OLD.other_method_entered
    OR NEW.asked_at IS DISTINCT FROM OLD.asked_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.provider_call_intents what was asked is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'provider_call_intents_ask_fixed';
  END IF;
  IF OLD.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'commerce.provider_call_intents a request taken back stays so'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'provider_call_intents_withdrawn_fixed';
  END IF;
  -- a closed request takes one more mark: that it was taken back
  IF OLD.resolution IS NOT NULL
    AND (NEW.withdrawn_at IS NULL
      OR NEW.resolution IS DISTINCT FROM OLD.resolution
      OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at
      OR NEW.reconciliation_item_id IS DISTINCT FROM OLD.reconciliation_item_id) THEN
    RAISE EXCEPTION 'commerce.provider_call_intents a resolution is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'provider_call_intents_resolved_fixed';
  END IF;
  IF OLD.reconciliation_item_id IS NOT NULL
    AND NEW.reconciliation_item_id IS DISTINCT FROM OLD.reconciliation_item_id THEN
    RAISE EXCEPTION 'commerce.provider_call_intents the reconciliation item is linked once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'provider_call_intents_item_fixed';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE commerce.provider_event_facts
  DROP CONSTRAINT provider_event_facts_subject_check,
  ADD CONSTRAINT provider_event_facts_subject_check
    CHECK (subject IN ('AUTHORIZATION', 'AUTHORIZATION_ADJUSTMENT', 'AUTHORIZATION_REPLACEMENT', 'AUTHORIZATION_RELEASE',
      'CAPTURE', 'REFUND', 'DISPUTE', 'PAYOUT_RELEASE', 'PAYOUT_PAID'));
