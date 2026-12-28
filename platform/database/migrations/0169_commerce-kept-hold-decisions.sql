-- 0169_commerce-kept-hold-decisions.sql (FIX-COM-005 box 4; G-COM-004-1, G-COM-005-24)
-- owner: commerce
--
-- The ways out for a payment that no command could move (test money only). Only SQL valid on PostgreSQL
-- 16 and 18.
--
-- 1. commerce.kept_hold_decisions: what staff decided about the hold of a job that ended after work was
--    started and before it was completed. RELEASE frees the whole hold. CHARGE takes a part or all of it,
--    once, and needs a second person. One decision for a payment is open at a time.
--    commerce.kept_hold_charges: the amount of such a charge and the record of the job it rests on.
-- 2. commerce.provider_call_intents: kept_hold_decision_id names the decision a request carries out, and
--    withdrawn_at says that a request was taken back because the provider never did it. A release that was
--    taken back no longer stands in the way of another one, so provider_call_intents_release_key leaves it
--    out; a person may ask for a release now. Releases taken back before this migration are marked: their
--    request is closed and their payment is not waiting for a release and was not freed.
-- 3. commerce.platform_fees: the fee of a decided charge is taken from the amount really charged, which may
--    be less than the approved price. Every other fee is still held equal to that price.
-- 4. commerce.false_charge_reviews: who read at the provider that the hold of an ended payment is gone
--    although it was reported as charged, and which second person confirmed it.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.kept_hold_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  currency text NOT NULL CONSTRAINT kept_hold_charges_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- the hold it is taken on, the most that could be charged, and the amount
  payment_authorization_id uuid NOT NULL,
  scope_version_id uuid NOT NULL,
  hold_minor bigint NOT NULL CONSTRAINT kept_hold_charges_hold_minor_check
    CHECK (hold_minor BETWEEN 1 AND 9007199254740991),
  chargeable_minor bigint NOT NULL CONSTRAINT kept_hold_charges_chargeable_minor_check
    CHECK (chargeable_minor BETWEEN 1 AND 9007199254740991),
  amount_minor bigint NOT NULL CONSTRAINT kept_hold_charges_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  -- the record of the job it rests on, by reference (Service Execution, Fulfillment)
  evidence_kind text NOT NULL CONSTRAINT kept_hold_charges_evidence_kind_check
    CHECK (evidence_kind IN ('PHOTO', 'MATERIAL', 'VISIT')),
  evidence_id uuid NOT NULL,
  -- what the homeowner is told it is for
  charged_for text NOT NULL CONSTRAINT kept_hold_charges_charged_for_check
    CHECK (charged_for IN ('WORK', 'MATERIALS', 'WORK_AND_MATERIALS')),
  -- the audit record that holds the first person's own words, by reference (platform.audit_events)
  proposed_audit_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kept_hold_charges_currency_supported CHECK (currency IN ('USD')),
  CONSTRAINT kept_hold_charges_payment_fkey FOREIGN KEY (payment_id, currency)
    REFERENCES commerce.payments (id, currency),
  -- the hold and its amount are the recorded ones
  CONSTRAINT kept_hold_charges_hold_fkey
    FOREIGN KEY (payment_authorization_id, payment_id, currency, scope_version_id, hold_minor)
    REFERENCES commerce.payment_authorizations (id, payment_id, currency, scope_version_id,
      amount_minor),
  -- the targets of the decision's and the fee's keys
  CONSTRAINT kept_hold_charges_payment_key UNIQUE (id, payment_id),
  CONSTRAINT kept_hold_charges_amount_key UNIQUE (id, payment_id, currency,
    payment_authorization_id, scope_version_id, amount_minor),
  CONSTRAINT kept_hold_charges_chargeable_check CHECK (
    amount_minor <= chargeable_minor AND chargeable_minor <= hold_minor
  )
);

CREATE TRIGGER kept_hold_charges_append_only
  BEFORE UPDATE OR DELETE ON commerce.kept_hold_charges
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER kept_hold_charges_no_truncate
  BEFORE TRUNCATE ON commerce.kept_hold_charges
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TABLE commerce.kept_hold_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES commerce.payments (id),
  outcome text NOT NULL CONSTRAINT kept_hold_decisions_outcome_check
    CHECK (outcome IN ('RELEASE', 'CHARGE')),
  -- PROPOSED: waits for the second person. DECIDED: carried out, or about to be. WITHDRAWN: a person took the
  -- proposal back. OVERTAKEN: the work was completed, or something else came first, before anything was sent.
  -- NOT_CHARGED: the provider took nothing
  status text NOT NULL CONSTRAINT kept_hold_decisions_status_check
    CHECK (status IN ('PROPOSED', 'DECIDED', 'WITHDRAWN', 'OVERTAKEN', 'NOT_CHARGED')),
  -- what is charged, under the decision's own id; none for a release
  kept_hold_charge_id uuid,
  proposed_by_user_id uuid NOT NULL,
  proposed_at timestamptz NOT NULL CONSTRAINT kept_hold_decisions_proposed_at_check
    CHECK (isfinite(proposed_at)),
  decided_by_user_id uuid,
  decided_at timestamptz,
  -- founder round 25 item 3: outside Production one person may do both steps
  one_person_allowed boolean NOT NULL DEFAULT false,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kept_hold_decisions_charge_fkey FOREIGN KEY (kept_hold_charge_id, payment_id)
    REFERENCES commerce.kept_hold_charges (id, payment_id),
  -- the target of the request's key
  CONSTRAINT kept_hold_decisions_payment_key UNIQUE (id, payment_id),
  CONSTRAINT kept_hold_decisions_shape_check CHECK (
    (outcome = 'CHARGE') = (kept_hold_charge_id IS NOT NULL)
    AND (kept_hold_charge_id IS NULL OR kept_hold_charge_id = id)
    AND (outcome = 'CHARGE' OR status IN ('DECIDED', 'OVERTAKEN'))
  ),
  CONSTRAINT kept_hold_decisions_decided_check CHECK (
    (decided_by_user_id IS NULL) = (decided_at IS NULL)
    AND (decided_at IS NULL OR isfinite(decided_at))
    AND (status NOT IN ('DECIDED', 'NOT_CHARGED') OR decided_at IS NOT NULL)
    AND (status NOT IN ('PROPOSED', 'WITHDRAWN') OR decided_at IS NULL)
  ),
  CONSTRAINT kept_hold_decisions_second_person_check CHECK (
    outcome = 'RELEASE' OR decided_by_user_id IS NULL OR one_person_allowed
    OR decided_by_user_id <> proposed_by_user_id
  ),
  CONSTRAINT kept_hold_decisions_ended_check CHECK (
    (ended_at IS NULL) = (status IN ('PROPOSED', 'DECIDED'))
    AND (ended_at IS NULL OR isfinite(ended_at))
  )
);

-- one decision for each payment, also with two staff at once
CREATE UNIQUE INDEX kept_hold_decisions_open_key ON commerce.kept_hold_decisions (payment_id)
  WHERE status IN ('PROPOSED', 'DECIDED');
CREATE INDEX kept_hold_decisions_payment_idx ON commerce.kept_hold_decisions (payment_id, proposed_at);

CREATE FUNCTION commerce.kept_hold_decisions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['status', 'decided_by_user_id', 'decided_at', 'one_person_allowed',
        'ended_at', 'updated_at'])
    IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'decided_by_user_id', 'decided_at', 'one_person_allowed',
        'ended_at', 'updated_at']) THEN
    RAISE EXCEPTION 'commerce.kept_hold_decisions what was decided is fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'kept_hold_decisions_fixed';
  END IF;
  IF NOT ((OLD.status = 'PROPOSED' AND NEW.status IN ('DECIDED', 'WITHDRAWN', 'OVERTAKEN'))
    OR (OLD.status = 'DECIDED' AND NEW.status IN ('OVERTAKEN', 'NOT_CHARGED'))) THEN
    RAISE EXCEPTION 'commerce.kept_hold_decisions a decision that ended stays ended'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'kept_hold_decisions_move';
  END IF;
  IF OLD.decided_at IS NOT NULL AND (NEW.decided_by_user_id IS DISTINCT FROM OLD.decided_by_user_id
    OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
    OR NEW.one_person_allowed IS DISTINCT FROM OLD.one_person_allowed) THEN
    RAISE EXCEPTION 'commerce.kept_hold_decisions who decided is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'kept_hold_decisions_decided_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER kept_hold_decisions_guard_update
  BEFORE UPDATE ON commerce.kept_hold_decisions
  FOR EACH ROW EXECUTE FUNCTION commerce.kept_hold_decisions_guard();
CREATE TRIGGER kept_hold_decisions_no_delete
  BEFORE DELETE ON commerce.kept_hold_decisions
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();
CREATE TRIGGER kept_hold_decisions_no_truncate
  BEFORE TRUNCATE ON commerce.kept_hold_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.kept_hold_charges IS 'CONFIDENTIAL: the amount staff decided to charge of a kept card hold, its limit, and the record of the job that shows the work.';
COMMENT ON TABLE commerce.kept_hold_decisions IS 'CONFIDENTIAL: what staff decided about the card hold of a job that ended after work was started and before it was completed.';
COMMENT ON COLUMN commerce.kept_hold_decisions.proposed_by_user_id IS 'CONFIDENTIAL: the staff member who decided or proposed; never logged.';
COMMENT ON COLUMN commerce.kept_hold_decisions.decided_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed; never logged.';

-- 2. the requests ----------------------------------------------------------------------------------

ALTER TABLE commerce.provider_call_intents
  ADD COLUMN kept_hold_decision_id uuid,
  ADD COLUMN withdrawn_at timestamptz,
  DROP CONSTRAINT provider_call_intents_asker_check,
  ADD CONSTRAINT provider_call_intents_asker_check CHECK (
    CASE WHEN command = 'ReleaseAuthorization'
      THEN (asked_by_user_id IS NULL) = (kept_hold_decision_id IS NULL)
      ELSE asked_by_user_id IS NOT NULL END
  ),
  ADD CONSTRAINT provider_call_intents_decision_check CHECK (
    kept_hold_decision_id IS NULL OR command IN ('ReleaseAuthorization', 'CapturePayment')
  ),
  ADD CONSTRAINT provider_call_intents_decision_fkey
    FOREIGN KEY (kept_hold_decision_id, payment_id)
    REFERENCES commerce.kept_hold_decisions (id, payment_id),
  ADD CONSTRAINT provider_call_intents_withdrawn_check CHECK (
    withdrawn_at IS NULL
    OR (resolution IS NOT DISTINCT FROM 'RECONCILIATION' AND isfinite(withdrawn_at)
      AND (command = 'ReleaseAuthorization'
        OR (command = 'CapturePayment' AND kept_hold_decision_id IS NOT NULL)))
  );

-- one request for a decision, for all time
CREATE UNIQUE INDEX provider_call_intents_decision_key
  ON commerce.provider_call_intents (kept_hold_decision_id)
  WHERE kept_hold_decision_id IS NOT NULL;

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

UPDATE commerce.provider_call_intents i SET withdrawn_at = i.resolved_at
  FROM commerce.payments p
 WHERE p.id = i.payment_id AND i.command = 'ReleaseAuthorization'
   AND i.resolution = 'RECONCILIATION' AND p.state NOT IN ('VOID_PENDING', 'VOIDED');

DROP INDEX commerce.provider_call_intents_release_key;
CREATE UNIQUE INDEX provider_call_intents_release_key
  ON commerce.provider_call_intents (payment_id)
  WHERE command = 'ReleaseAuthorization' AND withdrawn_at IS NULL;

-- 3. the fee ---------------------------------------------------------------------------------------

ALTER TABLE commerce.platform_fees
  ADD COLUMN kept_hold_charge_id uuid,
  -- the hold whose amount is the approved price the fee is taken from: every one but that of a decided charge
  ADD COLUMN approved_price_authorization_id uuid GENERATED ALWAYS AS
    (CASE WHEN kept_hold_charge_id IS NULL THEN payment_authorization_id END) STORED,
  DROP CONSTRAINT platform_fees_approved_price_fkey,
  ADD CONSTRAINT platform_fees_approved_price_fkey
    FOREIGN KEY (approved_price_authorization_id, payment_id, currency, scope_version_id,
      basis_minor)
    REFERENCES commerce.payment_authorizations (id, payment_id, currency, scope_version_id,
      amount_minor),
  -- unchanged; made again only so that a wrong price is still answered by the key of the price: keys are
  -- checked in the order they were made
  DROP CONSTRAINT platform_fees_capture_fkey,
  ADD CONSTRAINT platform_fees_capture_fkey
    FOREIGN KEY (payment_capture_id, payment_id, currency, basis_minor)
    REFERENCES commerce.payment_captures (id, payment_id, currency, amount_minor),
  -- a decided charge: exactly the amount, the hold and the scope version that were decided
  ADD CONSTRAINT platform_fees_kept_hold_charge_fkey
    FOREIGN KEY (kept_hold_charge_id, payment_id, currency, payment_authorization_id,
      scope_version_id, basis_minor)
    REFERENCES commerce.kept_hold_charges (id, payment_id, currency, payment_authorization_id,
      scope_version_id, amount_minor);

-- 4. a false report of a charge --------------------------------------------------------------------

CREATE TABLE commerce.false_charge_reviews (
  -- the kept read at the provider, by reference (platform.payment_closed_call_reads)
  provider_read_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES commerce.payments (id),
  operation_id uuid NOT NULL REFERENCES commerce.provider_call_intents (operation_id),
  -- when the read began, on the database's clock: reports from before it no longer count once confirmed
  read_at timestamptz NOT NULL CONSTRAINT false_charge_reviews_read_at_check
    CHECK (isfinite(read_at)),
  read_by_user_id uuid NOT NULL,
  confirmed_by_user_id uuid,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT false_charge_reviews_confirmed_check CHECK (
    (confirmed_by_user_id IS NULL) = (confirmed_at IS NULL)
    AND (confirmed_at IS NULL OR isfinite(confirmed_at))
  ),
  CONSTRAINT false_charge_reviews_second_person_check CHECK (confirmed_by_user_id <> read_by_user_id)
);

CREATE INDEX false_charge_reviews_payment_idx
  ON commerce.false_charge_reviews (payment_id, read_at);

CREATE FUNCTION commerce.false_charge_reviews_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.confirmed_at IS NOT NULL
    OR (to_jsonb(NEW) - ARRAY['confirmed_by_user_id', 'confirmed_at'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['confirmed_by_user_id', 'confirmed_at']) THEN
    RAISE EXCEPTION 'commerce.false_charge_reviews is confirmed once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'false_charge_reviews_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER false_charge_reviews_guard_update
  BEFORE UPDATE ON commerce.false_charge_reviews
  FOR EACH ROW EXECUTE FUNCTION commerce.false_charge_reviews_guard();
CREATE TRIGGER false_charge_reviews_no_delete
  BEFORE DELETE ON commerce.false_charge_reviews
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();
CREATE TRIGGER false_charge_reviews_no_truncate
  BEFORE TRUNCATE ON commerce.false_charge_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.false_charge_reviews IS 'CONFIDENTIAL: who read at the provider that the hold of an ended payment is gone although it was reported as charged, and who confirmed it.';
COMMENT ON COLUMN commerce.false_charge_reviews.read_by_user_id IS 'CONFIDENTIAL: the staff member who asked for the read; never logged.';
COMMENT ON COLUMN commerce.false_charge_reviews.confirmed_by_user_id IS 'CONFIDENTIAL: the second staff member; never logged.';
