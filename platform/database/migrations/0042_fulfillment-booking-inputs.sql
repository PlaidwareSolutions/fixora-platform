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
