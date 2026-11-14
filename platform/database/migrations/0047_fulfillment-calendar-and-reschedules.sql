-- 0046_fulfillment-calendar-and-reschedules.sql (FIX-FUL-002 Part B; number provisional, renumbered at merge)
-- owner: marketplace-fulfillment
--
-- The two things the appointment commands need that the 0041 foundation left out (FIX-FUL-002 plan
-- sections 1 and 11; founder round 12, OD-W4-04 A): a mechanical guard for "no overlapping
-- appointments for one technician", and a record of which side rescheduled, so "each side may
-- reschedule twice" can be counted. Expand only: one column, one constraint, one table; nothing is
-- dropped or rewritten. Only SQL valid on PostgreSQL 16 and 18. btree_gist is a trusted extension
-- from PostgreSQL 13 (CREATE EXTENSION IF NOT EXISTS needs no superuser), proven on PG16, PG18 and
-- the CI postgres:16 image.
--
-- No length, lead time or reschedule allowance is stored here: those are versioned policy values
-- (ADR-0010) the command checks. The overlap rule is the one thing the schema fixes, because the
-- founder decided it (no overlap) and a policy parameter must never be able to weaken a guard.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1. The technician of an appointment: its assignment's technician, kept equal by a composite
--    foreign key and immutable after insert (the exclusion constraint below keys on it, and an
--    appointment is reached through the assignment, which would otherwise need a join in a constraint).
ALTER TABLE fulfillment.assignments
  ADD CONSTRAINT assignments_id_technician_key UNIQUE (id, technician_id);

ALTER TABLE fulfillment.appointments ADD COLUMN technician_id uuid;

UPDATE fulfillment.appointments ap
SET technician_id = a.technician_id
FROM fulfillment.assignments a
WHERE a.id = ap.assignment_id AND ap.technician_id IS NULL;

ALTER TABLE fulfillment.appointments ALTER COLUMN technician_id SET NOT NULL;

ALTER TABLE fulfillment.appointments
  ADD CONSTRAINT appointments_technician_fkey FOREIGN KEY (assignment_id, technician_id)
    REFERENCES fulfillment.assignments (id, technician_id);

CREATE INDEX appointments_technician_idx ON fulfillment.appointments (technician_id, window_starts_at);

CREATE OR REPLACE FUNCTION fulfillment.appointments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.service_request_id IS DISTINCT FROM OLD.service_request_id
    OR NEW.assignment_id IS DISTINCT FROM OLD.assignment_id
    OR NEW.technician_id IS DISTINCT FROM OLD.technician_id THEN
    RAISE EXCEPTION 'fulfillment.appointments identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointments_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

-- 2. No two live appointments of one technician overlap, whatever request they belong to (OD-W4-04 A).
--    Live means scheduled, confirmed, en route or arrived; a retired, cancelled or no-show appointment
--    frees its time. The range is half open: windows that touch at an instant do not overlap.
ALTER TABLE fulfillment.appointments
  ADD CONSTRAINT appointments_technician_no_overlap EXCLUDE USING gist (
    technician_id WITH =,
    tstzrange(window_starts_at, window_ends_at, '[)') WITH &&
  ) WHERE (
    state IN ('SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED') AND window_starts_at IS NOT NULL
  );

-- 3. Who rescheduled (append only). The side is a closed vocabulary pinned by a test, not a founder list.
CREATE TABLE fulfillment.appointment_reschedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL REFERENCES fulfillment.service_requests (id),
  superseded_appointment_id uuid NOT NULL,
  replacement_appointment_id uuid NOT NULL,
  side text NOT NULL CONSTRAINT appointment_reschedules_side_check
    CHECK (side IN ('HOMEOWNER', 'TECHNICIAN', 'OPERATIONS')),
  actor_user_id uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_reschedules_superseded_fkey FOREIGN KEY (superseded_appointment_id, service_request_id)
    REFERENCES fulfillment.appointments (id, service_request_id),
  CONSTRAINT appointment_reschedules_replacement_fkey FOREIGN KEY (replacement_appointment_id, service_request_id)
    REFERENCES fulfillment.appointments (id, service_request_id),
  CONSTRAINT appointment_reschedules_superseded_key UNIQUE (superseded_appointment_id),
  CONSTRAINT appointment_reschedules_distinct_check CHECK (superseded_appointment_id <> replacement_appointment_id)
);

CREATE INDEX appointment_reschedules_request_side_idx
  ON fulfillment.appointment_reschedules (service_request_id, side);

CREATE TRIGGER appointment_reschedules_append_only
  BEFORE UPDATE OR DELETE ON fulfillment.appointment_reschedules
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_append_only_change();

CREATE TRIGGER appointment_reschedules_no_truncate
  BEFORE TRUNCATE ON fulfillment.appointment_reschedules
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_append_only_change();

COMMENT ON TABLE fulfillment.appointment_reschedules IS 'CONFIDENTIAL: which side retired an appointment for a replacement; counted per request and side; append only.';
