-- 0033_supply-events-eligibility.sql (FIX-SUP-004)
-- owner: marketplace-supply
--
-- The two tables behind the Supply consumers and the EligibilityRecalculation job (FIX-SUP-004
-- decisions D-8, D-9, D-14). Expand only: two tables, their indexes, one trigger on the existing
-- guard function, comments. No column holds a licence number, a policy number, a name or free text:
-- the rows hold ids, closed values, codes and instants. Eligibility itself is never stored as the
-- source of truth (invariants 1 and 3): it is computed from current authoritative inputs on every
-- read, so neither table can make anyone eligible. user ids and event ids are bare identifiers with
-- no foreign key to another domain. Only SQL valid on PostgreSQL 16 and 18.

-- A request to recalculate eligibility: one row per consumed event, so a second delivery of the same
-- event adds nothing (the unique key is the event id; the consumer's marker is the first guard).
CREATE TABLE supply.eligibility_recalculation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reason text NOT NULL CONSTRAINT eligibility_recalculation_requests_reason_check
    CHECK (reason IN ('POLICY_VERSION_ACTIVATED', 'ELIGIBILITY_BLOCK_CREATED', 'ELIGIBILITY_BLOCK_CLEARED')),
  trigger_event_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CONSTRAINT eligibility_recalculation_requests_status_check
    CHECK (status IN ('PENDING', 'DONE')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  CONSTRAINT eligibility_recalculation_requests_event_key UNIQUE (trigger_event_id),
  CONSTRAINT eligibility_recalculation_requests_processed_check
    CHECK ((status = 'DONE') = (processed_at IS NOT NULL))
);

CREATE INDEX eligibility_recalculation_requests_pending_idx
  ON supply.eligibility_recalculation_requests (requested_at) WHERE status = 'PENDING';

-- The record of one eligibility evaluation that differs from the previous one (specification section
-- 14: policy name and version, subject, decision, reason codes, time). Append only.
CREATE TABLE supply.eligibility_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  eligible boolean NOT NULL,
  reason_codes text[] NOT NULL DEFAULT '{}'
    CONSTRAINT eligibility_decisions_reason_codes_check
    CHECK (reason_codes <@ ARRAY[
      'NO_ACTIVE_REQUIREMENTS', 'TECHNICIAN_NOT_ACTIVE', 'CREDENTIAL_NOT_CURRENT', 'SKILL_MISSING',
      'ELIGIBILITY_BLOCKED', 'BLOCK_STATE_UNKNOWN', 'OUTSIDE_SERVICE_AREA', 'SERVICE_AREA_UNKNOWN'
    ]::text[]),
  policy_name text CONSTRAINT eligibility_decisions_policy_name_check
    CHECK (policy_name IS NULL OR length(policy_name) BETWEEN 1 AND 128),
  policy_version integer CONSTRAINT eligibility_decisions_policy_version_check
    CHECK (policy_version IS NULL OR policy_version >= 1),
  evaluated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eligibility_decisions_eligible_check CHECK (NOT eligible OR cardinality(reason_codes) = 0),
  CONSTRAINT eligibility_decisions_policy_pair_check CHECK ((policy_name IS NULL) = (policy_version IS NULL))
);

CREATE INDEX eligibility_decisions_technician_idx
  ON supply.eligibility_decisions (technician_id, evaluated_at DESC, created_at DESC);

CREATE TRIGGER eligibility_decisions_no_update
  BEFORE UPDATE ON supply.eligibility_decisions
  FOR EACH ROW EXECUTE FUNCTION supply.reject_update();

COMMENT ON TABLE supply.eligibility_recalculation_requests IS 'INTERNAL: one pending or done request to recalculate eligibility, one per consumed event (POLICY_VERSION_ACTIVATED, ELIGIBILITY_BLOCK_CREATED, ELIGIBILITY_BLOCK_CLEARED). A trigger only: it never decides eligibility.';
COMMENT ON COLUMN supply.eligibility_recalculation_requests.trigger_event_id IS 'INTERNAL: the envelope event_id of the consumed event; unique, so redelivery adds nothing.';
COMMENT ON TABLE supply.eligibility_decisions IS 'CONFIDENTIAL: the record of an eligibility evaluation that differs from the previous one (decision, closed reason codes, policy name and version, time). Append only; never the source of truth for eligibility.';
