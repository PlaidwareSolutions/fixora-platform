-- 0042_fulfillment-booking-inputs.sql (FIX-FUL-002 Part A)
-- owner: marketplace-fulfillment
--
-- The homeowner's availability windows of a service request (founder round 12, OD-W4-04 A: the
-- homeowner states when they are available and the technician picks the arrival window inside one
-- of them), and the read the least-recently-offered rotation needs (OD-W4-03 A). Expand only: one
-- new table and one new index; nothing is altered or dropped. A window is written once, with the
-- request, and never changed: UPDATE, DELETE and TRUNCATE are refused by the FIX-FUL-001 guard.
-- No length, lead time or horizon is stored or defaulted here: those are the versioned scheduling
-- policy's (ADR-0010), checked by the command. Only SQL valid on PostgreSQL 16 and 18.

CREATE TABLE fulfillment.request_availability_windows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL REFERENCES fulfillment.service_requests (id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT request_availability_windows_ordered_check CHECK (ends_at > starts_at)
);

CREATE INDEX request_availability_windows_request_idx
  ON fulfillment.request_availability_windows (service_request_id, starts_at);

CREATE TRIGGER request_availability_windows_append_only
  BEFORE UPDATE OR DELETE ON fulfillment.request_availability_windows
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_append_only_change();

CREATE TRIGGER request_availability_windows_no_truncate
  BEFORE TRUNCATE ON fulfillment.request_availability_windows
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_append_only_change();

COMMENT ON TABLE fulfillment.request_availability_windows IS 'CONFIDENTIAL: a window in which the homeowner is available for a request; append only.';

-- "Least recently offered" per technician (OD-W3 rotation tie-break): the latest offered_at.
CREATE INDEX job_offers_technician_offered_idx
  ON fulfillment.job_offers (technician_id, offered_at DESC)
  WHERE offered_at IS NOT NULL;

-- The policy subject path (ADR-0010 PE-3) the booking was evaluated under, stored with the request so
-- that EVERY later evaluation (matching, offers, escalation) resolves the same policy versions as the
-- booking did: it is fixed at creation, never re-derived from a property's current geography and never
-- widened to the Global scope. Nullable so the migration is expand-only; a request with no stored scope
-- fails closed into manual dispatch. Geography ids only (no address, name or coordinate).
ALTER TABLE fulfillment.service_requests
  ADD COLUMN geography_scope jsonb
  CONSTRAINT service_requests_geography_scope_check
    CHECK (geography_scope IS NULL OR jsonb_typeof(geography_scope) = 'object');

CREATE OR REPLACE FUNCTION fulfillment.service_requests_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.requester_user_id IS DISTINCT FROM OLD.requester_user_id
    OR NEW.property_id IS DISTINCT FROM OLD.property_id
    OR NEW.diagnostic_case_id IS DISTINCT FROM OLD.diagnostic_case_id
    OR NEW.trade_code IS DISTINCT FROM OLD.trade_code
    OR NEW.service_region_id IS DISTINCT FROM OLD.service_region_id
    OR NEW.postal_code IS DISTINCT FROM OLD.postal_code
    OR NEW.geography_scope IS DISTINCT FROM OLD.geography_scope THEN
    RAISE EXCEPTION 'fulfillment.service_requests identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'service_requests_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;
