-- 0081_commerce-consumed-facts.sql (FIX-COM-004)
-- owner: commerce
--
-- Part 1 of the Commerce events and consumers (FIX-COM-004 plan D-9 and D-10; Commerce specification
-- sections 6 invariant 5 and 10). Expand only: two new tables, nothing else touched, no row deleted.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. commerce.payout_claim_holds: Commerce's own record of the payout hold a claim places (the
--    OD-W6-16 placeholder: an open claim always holds payout). One row per claim, from Trust & Risk's
--    CLAIM_OPENED (placed) and CLAIM_CLOSED (released) events; held means placed and not released.
--    A close that arrives first (out of order, or a claim opened before the consumer existed) writes
--    a released row, so a later open of that claim holds nothing. Each of the two pairs is written
--    once; the claim, work order and request never change. References only, no cross-schema
--    foreign key (Trust & Risk and Service Execution own those rows).
-- 2. commerce.work_order_service_facts: the completion and sign-off facts of Service Execution's
--    WORK_COMPLETED and CUSTOMER_SIGNED_OFF events, append only, keyed by the subject the event
--    names (the technician completion, the customer sign-off). The inputs workCompletion and
--    customerSignoff of payout eligibility (FIX-COM-003 D-11), which FIX-COM-004 Part 2 evaluates.
--
-- Retention: two deferred classes (commerce-payout-claim-hold, commerce-work-order-service-fact),
-- blocked by OD-W6-14 like every commerce record; the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.payout_claim_holds (
  -- the Trust & Risk claim, by reference
  claim_id uuid PRIMARY KEY,
  work_order_id uuid NOT NULL,
  service_request_id uuid NOT NULL,
  -- the CLAIM_OPENED delivery that placed the hold and its occurred_at; null when the close came first
  placed_event_id uuid CONSTRAINT payout_claim_holds_placed_event_key UNIQUE,
  placed_at timestamptz,
  -- the CLAIM_CLOSED delivery that released it and its occurred_at
  released_event_id uuid CONSTRAINT payout_claim_holds_released_event_key UNIQUE,
  released_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT payout_claim_holds_version_check
    CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_claim_holds_placed_shape_check
    CHECK ((placed_event_id IS NULL) = (placed_at IS NULL)
      AND (placed_at IS NULL OR isfinite(placed_at))),
  CONSTRAINT payout_claim_holds_released_shape_check
    CHECK ((released_event_id IS NULL) = (released_at IS NULL)
      AND (released_at IS NULL OR isfinite(released_at))),
  -- a row is written by one of the two events, never by neither
  CONSTRAINT payout_claim_holds_written_check
    CHECK (placed_event_id IS NOT NULL OR released_event_id IS NOT NULL)
);

CREATE INDEX payout_claim_holds_work_order_idx ON commerce.payout_claim_holds (work_order_id);

-- The claim, its work order and request are fixed; the placement and the release are written once.
CREATE FUNCTION commerce.payout_claim_holds_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.claim_id IS DISTINCT FROM OLD.claim_id
    OR NEW.work_order_id IS DISTINCT FROM OLD.work_order_id
    OR NEW.service_request_id IS DISTINCT FROM OLD.service_request_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'commerce.payout_claim_holds the claim and its work order are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_claim_holds_identity_fixed';
  END IF;
  IF OLD.placed_event_id IS NOT NULL
    AND (NEW.placed_event_id IS DISTINCT FROM OLD.placed_event_id
      OR NEW.placed_at IS DISTINCT FROM OLD.placed_at) THEN
    RAISE EXCEPTION 'commerce.payout_claim_holds a placement is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_claim_holds_placed_fixed';
  END IF;
  IF OLD.released_event_id IS NOT NULL
    AND (NEW.released_event_id IS DISTINCT FROM OLD.released_event_id
      OR NEW.released_at IS DISTINCT FROM OLD.released_at) THEN
    RAISE EXCEPTION 'commerce.payout_claim_holds a release is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_claim_holds_released_fixed';
  END IF;
  IF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
    RAISE EXCEPTION 'commerce.payout_claim_holds every change raises the version by one'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_claim_holds_version_step';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payout_claim_holds_guard_update
  BEFORE UPDATE ON commerce.payout_claim_holds
  FOR EACH ROW EXECUTE FUNCTION commerce.payout_claim_holds_guard();

CREATE TRIGGER payout_claim_holds_no_delete
  BEFORE DELETE ON commerce.payout_claim_holds
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();

CREATE TRIGGER payout_claim_holds_no_truncate
  BEFORE TRUNCATE ON commerce.payout_claim_holds
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.payout_claim_holds IS 'CONFIDENTIAL: the payout hold an open Trust & Risk claim places on its work order (OD-W6-16 placeholder), from CLAIM_OPENED and CLAIM_CLOSED; references and instants only.';

CREATE TABLE commerce.work_order_service_facts (
  kind text NOT NULL CONSTRAINT work_order_service_facts_kind_check
    CHECK (kind IN ('WORK_COMPLETED', 'CUSTOMER_SIGNED_OFF')),
  -- the technician completion (WORK_COMPLETED) or the customer sign-off (CUSTOMER_SIGNED_OFF)
  subject_id uuid NOT NULL,
  work_order_id uuid NOT NULL,
  -- the delivery that recorded it
  event_id uuid NOT NULL CONSTRAINT work_order_service_facts_event_key UNIQUE,
  -- the event's own instant: completed_at or signed_off_at
  occurred_at timestamptz NOT NULL CONSTRAINT work_order_service_facts_occurred_at_check
    CHECK (isfinite(occurred_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_order_service_facts_pkey PRIMARY KEY (kind, subject_id)
);

CREATE INDEX work_order_service_facts_work_order_idx
  ON commerce.work_order_service_facts (work_order_id);

CREATE TRIGGER work_order_service_facts_append_only
  BEFORE UPDATE OR DELETE ON commerce.work_order_service_facts
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER work_order_service_facts_no_truncate
  BEFORE TRUNCATE ON commerce.work_order_service_facts
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.work_order_service_facts IS 'INTERNAL: completion and sign-off facts of Service Execution events, the inputs of payout eligibility; references and instants only, append only.';
