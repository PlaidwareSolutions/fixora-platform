-- 0041_fulfillment-foundation.sql (FIX-FUL-001)
-- owner: marketplace-fulfillment
--
-- The nine entities of Marketplace Fulfillment in the fulfillment schema (Marketplace Fulfillment
-- Domain Specification sections 3 to 6, 12, 13 and 18; Data Architecture sections 5 to 10, 15 and
-- 25; Architecture Constitution section 3; FIX-FUL-001 decisions D-1 to D-24). Written only by the
-- domain's repositories through the caller's Transaction. The aggregates are: the service request
-- with its match candidates, dispatch attempts and fulfillment decisions; the job offer; the
-- assignment; the appointment; and the two ephemeral projections, the technician operational
-- location and the ETA record. State is constrained text with the values of specification section
-- 5; every vocabulary is a named CHECK that a later expand migration widens. The legal moves
-- between states are FIX-FUL-003's: no state-machine trigger exists here.
--
-- Fail-closed shape. No column holds a fee, a price, a payment or an estimate (OD-W4-08: Commerce
-- is Wave 6). No column holds a ranking score or weight: a candidate row stores the eligibility
-- result it was admitted under (invariants 1 and 4), the offer and the assignment can name only a
-- technician already admitted as a candidate of that request by a composite foreign key, and the
-- optional rank is a position, never a credential, insurance, policy, trade, zone or availability
-- decision. Exactly one active assignment exists per service request (invariant 2) by a partial
-- unique index. No offer count, expiry length, retry count, appointment window size, lead time,
-- reschedule allowance, urgency, cancellation reason or no-show consequence is stored as a rule:
-- OD-W4-02 to OD-W4-04, OD-W4-10 and OD-W4-12 are open, so those come later as versioned policy
-- (ADR-0010), not as columns or defaults. The location table and its expiry column exist with
-- nothing writing to them (OD-W4-05), under one named retention class with no duration. Trade,
-- outcome, decision, reason and source codes are opaque (no list is seeded). User, property,
-- diagnostic case, service region, technician and override ids are bare identifiers of other
-- domains with no foreign key and no cross-schema name (Data Architecture section 10). The address
-- of a home stays in Home Intelligence (OD-W4-09): a request carries area-level fields only.
-- Classification (Data Architecture section 9) is in the comments. Every CHECK and unique
-- constraint is named so a test can tell which one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION fulfillment.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on the aggregate roots: history is kept (specification section 12:
-- no universal soft delete, but no silent loss either). The test harness drops the schema; it never
-- deletes rows.
CREATE FUNCTION fulfillment.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Service request (specification sections 3 and 5) -----------------------------------------------

CREATE TABLE fulfillment.service_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state text NOT NULL DEFAULT 'CREATED' CONSTRAINT service_requests_state_check
    CHECK (state IN (
      'CREATED', 'MATCHING', 'OFFERING', 'ASSIGNED', 'SCHEDULED', 'MANUAL_DISPATCH', 'CANCELLED',
      'UNFULFILLED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  requested_at timestamptz NOT NULL,
  -- Customer & Identity user who asked, Home Intelligence property, Diagnosis case: by reference
  requester_user_id uuid NOT NULL,
  property_id uuid NOT NULL,
  diagnostic_case_id uuid NOT NULL,
  -- the opaque trade code (OD-W4-12 decides which trades are bookable; no list is seeded)
  trade_code text NOT NULL CONSTRAINT service_requests_trade_code_check
    CHECK (trade_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- area level only (OD-W4-09): a Home Intelligence service region, a ZIP, or both
  service_region_id uuid,
  postal_code text CONSTRAINT service_requests_postal_code_check CHECK (postal_code ~ '^[0-9]{5}$'),
  version integer NOT NULL DEFAULT 1 CONSTRAINT service_requests_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_requests_place_check
    CHECK (service_region_id IS NOT NULL OR postal_code IS NOT NULL)
);

CREATE INDEX service_requests_state_changed_idx ON fulfillment.service_requests (state, state_changed_at);
CREATE INDEX service_requests_requester_idx ON fulfillment.service_requests (requester_user_id, requested_at);
CREATE INDEX service_requests_property_idx ON fulfillment.service_requests (property_id);
CREATE INDEX service_requests_diagnostic_case_idx ON fulfillment.service_requests (diagnostic_case_id);

-- What a request is about is fixed once it exists: the candidates, offers and decisions that follow
-- were made for it. Only the state, its time, the version and updated_at move.
CREATE FUNCTION fulfillment.service_requests_guard() RETURNS trigger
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
    OR NEW.postal_code IS DISTINCT FROM OLD.postal_code THEN
    RAISE EXCEPTION 'fulfillment.service_requests identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'service_requests_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER service_requests_guard_update
  BEFORE UPDATE ON fulfillment.service_requests
  FOR EACH ROW EXECUTE FUNCTION fulfillment.service_requests_guard();

CREATE TRIGGER service_requests_no_delete
  BEFORE DELETE ON fulfillment.service_requests
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_delete();

CREATE TRIGGER service_requests_no_truncate
  BEFORE TRUNCATE ON fulfillment.service_requests
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_delete();

COMMENT ON TABLE fulfillment.service_requests IS 'CONFIDENTIAL: a homeowner service request (area-level fields only; the address stays in Home Intelligence, OD-W4-09).';

-- Match candidate (invariants 1 and 4) -----------------------------------------------------------

-- One admission of one technician to one request, with the eligibility result it was admitted
-- under. The table cannot hold an ineligible technician: eligibility_result is ELIGIBLE, or
-- OVERRIDDEN with the reference of the audited policy override that admitted it (invariant 6).
-- An admission has an identity and a lifecycle, as an assignment does: it is current while
-- withdrawn_at is null, and withdrawn_at is written once (null to a value) and nothing else about
-- the row ever changes. A technician has at most one current admission per request; admitting the
-- technician again after a withdrawal is a new row with a new id. Whether an offer or an assignment
-- may proceed against a withdrawn admission is FIX-FUL-003's state logic.
CREATE TABLE fulfillment.match_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL REFERENCES fulfillment.service_requests (id),
  technician_id uuid NOT NULL,
  eligibility_result text NOT NULL CONSTRAINT match_candidates_eligibility_result_check
    CHECK (eligibility_result IN ('ELIGIBLE', 'OVERRIDDEN')),
  eligibility_evaluated_at timestamptz NOT NULL,
  -- Trust & Risk manual override, by reference
  override_id uuid,
  -- position among the eligible candidates, null while no ordering rule exists (OD-W4-03)
  rank integer CONSTRAINT match_candidates_rank_check CHECK (rank >= 1),
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT match_candidates_id_request_technician_key
    UNIQUE (id, service_request_id, technician_id),
  -- a withdrawal is finite and not before the admission it ends (as assignments_ended_check)
  CONSTRAINT match_candidates_withdrawn_check
    CHECK (withdrawn_at IS NULL OR (isfinite(withdrawn_at) AND withdrawn_at >= eligibility_evaluated_at)),
  CONSTRAINT match_candidates_override_check
    CHECK ((eligibility_result = 'OVERRIDDEN') = (override_id IS NOT NULL))
);

CREATE UNIQUE INDEX match_candidates_one_active_admission_key
  ON fulfillment.match_candidates (service_request_id, technician_id) WHERE withdrawn_at IS NULL;
CREATE INDEX match_candidates_technician_idx ON fulfillment.match_candidates (technician_id);

CREATE FUNCTION fulfillment.match_candidates_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'withdrawn_at') IS DISTINCT FROM (to_jsonb(OLD) - 'withdrawn_at') THEN
    RAISE EXCEPTION 'fulfillment.match_candidates admission columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'match_candidates_identity_fixed';
  END IF;
  IF OLD.withdrawn_at IS NOT NULL AND NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at THEN
    RAISE EXCEPTION 'fulfillment.match_candidates a withdrawn admission stays withdrawn'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'match_candidates_withdrawn_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER match_candidates_guard_update
  BEFORE UPDATE ON fulfillment.match_candidates
  FOR EACH ROW EXECUTE FUNCTION fulfillment.match_candidates_guard();

CREATE TRIGGER match_candidates_no_delete
  BEFORE DELETE ON fulfillment.match_candidates
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_delete();

CREATE TRIGGER match_candidates_no_truncate
  BEFORE TRUNCATE ON fulfillment.match_candidates
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_delete();

COMMENT ON TABLE fulfillment.match_candidates IS 'INTERNAL: an admission of a technician to a request under a stored eligibility result; current while withdrawn_at is null. Ranking never overrides a block.';

-- Job offer (specification section 5; invariant 3) -----------------------------------------------

CREATE TABLE fulfillment.job_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the admission this offer is bound to; request and technician repeat it and are held equal to it
  match_candidate_id uuid NOT NULL,
  service_request_id uuid NOT NULL,
  technician_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'CREATED' CONSTRAINT job_offers_state_check
    CHECK (state IN ('CREATED', 'OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  -- no default and no length: the expiry comes from the versioned matching policy (OD-W4-02)
  offered_at timestamptz,
  expires_at timestamptz,
  responded_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT job_offers_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_offers_id_request_technician_key UNIQUE (id, service_request_id, technician_id),
  CONSTRAINT job_offers_id_candidate_key UNIQUE (id, match_candidate_id),
  -- an offer is bound to an admission of THIS technician to THIS request (invariant 1)
  CONSTRAINT job_offers_candidate_fkey FOREIGN KEY (match_candidate_id, service_request_id, technician_id)
    REFERENCES fulfillment.match_candidates (id, service_request_id, technician_id),
  CONSTRAINT job_offers_offered_check
    CHECK ((offered_at IS NULL) = (expires_at IS NULL)
      AND (state NOT IN ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED') OR offered_at IS NOT NULL)),
  CONSTRAINT job_offers_expiry_order_check CHECK (expires_at IS NULL OR expires_at > offered_at),
  CONSTRAINT job_offers_responded_check
    CHECK ((state IN ('ACCEPTED', 'DECLINED')) = (responded_at IS NOT NULL))
);

-- one open offer per technician per request; how many open offers a request may have at once is
-- OD-W4-02 and is not constrained here
CREATE UNIQUE INDEX job_offers_one_open_per_technician_key
  ON fulfillment.job_offers (service_request_id, technician_id) WHERE state IN ('CREATED', 'OFFERED');
CREATE INDEX job_offers_technician_state_idx ON fulfillment.job_offers (technician_id, state, expires_at);
CREATE INDEX job_offers_open_expiry_idx ON fulfillment.job_offers (expires_at) WHERE state = 'OFFERED';

CREATE FUNCTION fulfillment.job_offers_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.match_candidate_id IS DISTINCT FROM OLD.match_candidate_id
    OR NEW.service_request_id IS DISTINCT FROM OLD.service_request_id
    OR NEW.technician_id IS DISTINCT FROM OLD.technician_id THEN
    RAISE EXCEPTION 'fulfillment.job_offers identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'job_offers_identity_fixed';
  END IF;
  IF (OLD.offered_at IS NOT NULL AND NEW.offered_at IS DISTINCT FROM OLD.offered_at)
    OR (OLD.expires_at IS NOT NULL AND NEW.expires_at IS DISTINCT FROM OLD.expires_at) THEN
    RAISE EXCEPTION 'fulfillment.job_offers offer and expiry times are fixed once set'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'job_offers_times_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER job_offers_guard_update
  BEFORE UPDATE ON fulfillment.job_offers
  FOR EACH ROW EXECUTE FUNCTION fulfillment.job_offers_guard();

CREATE TRIGGER job_offers_no_delete
  BEFORE DELETE ON fulfillment.job_offers
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_delete();

CREATE TRIGGER job_offers_no_truncate
  BEFORE TRUNCATE ON fulfillment.job_offers
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_delete();

COMMENT ON TABLE fulfillment.job_offers IS 'INTERNAL: an offer of one request to one admitted technician, bound to that admission.';

-- Assignment (invariant 2) -----------------------------------------------------------------------

-- Active means not ended. No end reason is stored: nothing defines what ends an assignment
-- (FIX-FUL-003), and a column whose meaning no source defines is omitted.
CREATE TABLE fulfillment.assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_candidate_id uuid NOT NULL,
  service_request_id uuid NOT NULL,
  technician_id uuid NOT NULL,
  -- null for a manual dispatch that made no offer (invariant 6)
  job_offer_id uuid,
  assigned_at timestamptz NOT NULL,
  ended_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT assignments_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assignments_id_request_key UNIQUE (id, service_request_id),
  -- only a technician admitted to THIS request can be assigned, under that admission (invariants 1 and 4)
  CONSTRAINT assignments_candidate_fkey FOREIGN KEY (match_candidate_id, service_request_id, technician_id)
    REFERENCES fulfillment.match_candidates (id, service_request_id, technician_id),
  CONSTRAINT assignments_offer_fkey FOREIGN KEY (job_offer_id, service_request_id, technician_id)
    REFERENCES fulfillment.job_offers (id, service_request_id, technician_id),
  -- an assignment that rests on an offer rests on an offer made under the same admission
  CONSTRAINT assignments_offer_candidate_fkey FOREIGN KEY (job_offer_id, match_candidate_id)
    REFERENCES fulfillment.job_offers (id, match_candidate_id),
  -- an offer yields at most one assignment: a retried acceptance cannot add a second (invariant 3)
  CONSTRAINT assignments_job_offer_key UNIQUE (job_offer_id),
  CONSTRAINT assignments_ended_check CHECK (ended_at IS NULL OR ended_at >= assigned_at)
);

-- Exactly one active assignment per service request. Every request is exclusive: no source defines
-- a non-exclusive one, so no column says otherwise. A later expand migration adds one.
CREATE UNIQUE INDEX assignments_one_active_per_request_key
  ON fulfillment.assignments (service_request_id) WHERE ended_at IS NULL;
CREATE INDEX assignments_technician_active_idx
  ON fulfillment.assignments (technician_id) WHERE ended_at IS NULL;

CREATE FUNCTION fulfillment.assignments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.match_candidate_id IS DISTINCT FROM OLD.match_candidate_id
    OR NEW.service_request_id IS DISTINCT FROM OLD.service_request_id
    OR NEW.technician_id IS DISTINCT FROM OLD.technician_id
    OR NEW.job_offer_id IS DISTINCT FROM OLD.job_offer_id
    OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at THEN
    RAISE EXCEPTION 'fulfillment.assignments identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'assignments_identity_fixed';
  END IF;
  IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
    RAISE EXCEPTION 'fulfillment.assignments an ended assignment stays ended'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'assignments_ended_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER assignments_guard_update
  BEFORE UPDATE ON fulfillment.assignments
  FOR EACH ROW EXECUTE FUNCTION fulfillment.assignments_guard();

CREATE TRIGGER assignments_no_delete
  BEFORE DELETE ON fulfillment.assignments
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_delete();

CREATE TRIGGER assignments_no_truncate
  BEFORE TRUNCATE ON fulfillment.assignments
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_delete();

COMMENT ON TABLE fulfillment.assignments IS 'INTERNAL: the technician assigned to a request; one active row per request.';

-- Appointment (specification section 5) ----------------------------------------------------------

-- The window is a start and an end: an exact time is a window with equal ends. Whether an
-- appointment is an exact time or a window, its lead time, overlap rule and reschedule allowance
-- are OD-W4-04 and are not stored. How a rescheduled appointment is represented (the same row or a
-- new one) is FIX-FUL-003's: nothing here constrains the number of appointments of an assignment.
CREATE TABLE fulfillment.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'UNSCHEDULED' CONSTRAINT appointments_state_check
    CHECK (state IN (
      'UNSCHEDULED', 'SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED', 'RESCHEDULED', 'CANCELLED',
      'NO_SHOW'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  window_starts_at timestamptz,
  window_ends_at timestamptz,
  en_route_at timestamptz,
  arrived_at timestamptz,
  cancelled_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT appointments_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointments_id_request_key UNIQUE (id, service_request_id),
  CONSTRAINT appointments_assignment_fkey FOREIGN KEY (assignment_id, service_request_id)
    REFERENCES fulfillment.assignments (id, service_request_id),
  CONSTRAINT appointments_window_pair_check
    CHECK ((window_starts_at IS NULL) = (window_ends_at IS NULL)),
  CONSTRAINT appointments_window_order_check CHECK (window_ends_at >= window_starts_at),
  CONSTRAINT appointments_scheduled_window_check
    CHECK (state = 'UNSCHEDULED' OR window_starts_at IS NOT NULL),
  CONSTRAINT appointments_en_route_check CHECK (state <> 'EN_ROUTE' OR en_route_at IS NOT NULL),
  CONSTRAINT appointments_arrived_check CHECK (state <> 'ARRIVED' OR arrived_at IS NOT NULL),
  CONSTRAINT appointments_cancelled_check CHECK ((state = 'CANCELLED') = (cancelled_at IS NOT NULL))
);

CREATE INDEX appointments_request_idx ON fulfillment.appointments (service_request_id);
CREATE INDEX appointments_assignment_idx ON fulfillment.appointments (assignment_id);
CREATE INDEX appointments_state_window_idx ON fulfillment.appointments (state, window_starts_at);

CREATE FUNCTION fulfillment.appointments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.service_request_id IS DISTINCT FROM OLD.service_request_id
    OR NEW.assignment_id IS DISTINCT FROM OLD.assignment_id THEN
    RAISE EXCEPTION 'fulfillment.appointments identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'appointments_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER appointments_guard_update
  BEFORE UPDATE ON fulfillment.appointments
  FOR EACH ROW EXECUTE FUNCTION fulfillment.appointments_guard();

CREATE TRIGGER appointments_no_delete
  BEFORE DELETE ON fulfillment.appointments
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_delete();

CREATE TRIGGER appointments_no_truncate
  BEFORE TRUNCATE ON fulfillment.appointments
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_delete();

COMMENT ON TABLE fulfillment.appointments IS 'CONFIDENTIAL: when the assigned technician is expected at the customer.';

-- Dispatch attempt (append only) -----------------------------------------------------------------

-- One automated or manual try at dispatching a request. The outcome is an opaque code: no list is
-- defined. A manual attempt names the person who made it (invariant 6, audited by the command).
CREATE TABLE fulfillment.dispatch_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL REFERENCES fulfillment.service_requests (id),
  attempt_number integer NOT NULL CONSTRAINT dispatch_attempts_number_check CHECK (attempt_number >= 1),
  mode text NOT NULL CONSTRAINT dispatch_attempts_mode_check CHECK (mode IN ('AUTOMATED', 'MANUAL')),
  outcome_code text NOT NULL CONSTRAINT dispatch_attempts_outcome_code_check
    CHECK (outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  actor_user_id uuid,
  attempted_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dispatch_attempts_request_number_key UNIQUE (service_request_id, attempt_number),
  CONSTRAINT dispatch_attempts_actor_check CHECK ((mode = 'MANUAL') = (actor_user_id IS NOT NULL))
);

CREATE INDEX dispatch_attempts_attempted_idx ON fulfillment.dispatch_attempts (attempted_at);

CREATE TRIGGER dispatch_attempts_append_only
  BEFORE UPDATE OR DELETE ON fulfillment.dispatch_attempts
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_append_only_change();

CREATE TRIGGER dispatch_attempts_no_truncate
  BEFORE TRUNCATE ON fulfillment.dispatch_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_append_only_change();

COMMENT ON TABLE fulfillment.dispatch_attempts IS 'INTERNAL: one dispatch attempt of a request; append only.';

-- Fulfillment decision (specification section 14; Data Architecture section 7) -------------------

-- The record of a policy decision: policy name and version, subject, decision, reason codes, time.
-- A decision made with no active policy (OD-W4-02) has neither name nor version. Append only. The
-- decision and reason codes are opaque: no list is defined.
CREATE TABLE fulfillment.fulfillment_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL REFERENCES fulfillment.service_requests (id),
  technician_id uuid,
  policy_name text CONSTRAINT fulfillment_decisions_policy_name_check
    CHECK (policy_name IS NULL OR length(policy_name) BETWEEN 1 AND 128),
  policy_version integer CONSTRAINT fulfillment_decisions_policy_version_check
    CHECK (policy_version IS NULL OR policy_version >= 1),
  decision_code text NOT NULL CONSTRAINT fulfillment_decisions_decision_code_check
    CHECK (decision_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  reason_codes text[] NOT NULL DEFAULT '{}' CONSTRAINT fulfillment_decisions_reason_codes_check
    -- every element is a code: a NULL becomes '<NULL>', an empty or comma-bearing element fails the
    -- pattern, and the separator is a control character no code can hold
    CHECK (cardinality(reason_codes) = 0 OR
      array_to_string(reason_codes, chr(31), '<NULL>') ~ '^[A-Z][A-Z0-9_]{0,63}(\x1f[A-Z][A-Z0-9_]{0,63})*$'),
  evaluated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fulfillment_decisions_policy_pair_check
    CHECK ((policy_name IS NULL) = (policy_version IS NULL))
);

CREATE INDEX fulfillment_decisions_request_idx
  ON fulfillment.fulfillment_decisions (service_request_id, evaluated_at);

CREATE TRIGGER fulfillment_decisions_append_only
  BEFORE UPDATE OR DELETE ON fulfillment.fulfillment_decisions
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_append_only_change();

CREATE TRIGGER fulfillment_decisions_no_truncate
  BEFORE TRUNCATE ON fulfillment.fulfillment_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION fulfillment.reject_append_only_change();

COMMENT ON TABLE fulfillment.fulfillment_decisions IS 'INTERNAL: a versioned policy decision of a request; append only.';

-- Technician operational location (invariant 5; OD-W4-05) ----------------------------------------

-- Ephemeral projection data, never identity truth: a technician id, a point and a time, with an
-- expiry. Nothing writes it until OD-W4-05 is decided (UpdateOperationalLocation refuses). The one
-- retention class is a named placeholder with no duration. One current row per technician.
CREATE TABLE fulfillment.technician_operational_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL,
  latitude double precision NOT NULL CONSTRAINT technician_operational_locations_latitude_check
    CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CONSTRAINT technician_operational_locations_longitude_check
    CHECK (longitude BETWEEN -180 AND 180),
  observed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  retention_class text NOT NULL DEFAULT 'FULFILLMENT_LOCATION_RETENTION_UNDECIDED'
    CONSTRAINT technician_operational_locations_retention_class_check
    CHECK (retention_class IN ('FULFILLMENT_LOCATION_RETENTION_UNDECIDED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT technician_operational_locations_technician_key UNIQUE (technician_id),
  CONSTRAINT technician_operational_locations_expiry_check CHECK (expires_at > observed_at),
  -- an ephemeral row must expire: 'infinity' would keep a position forever
  CONSTRAINT technician_operational_locations_finite_check
    CHECK (isfinite(observed_at) AND isfinite(expires_at))
);

CREATE INDEX technician_operational_locations_expires_idx
  ON fulfillment.technician_operational_locations (expires_at);

COMMENT ON TABLE fulfillment.technician_operational_locations IS 'RESTRICTED: a technician position (specification section 18). Ephemeral projection; never logged, never identity truth.';

-- ETA record (OD-W4-06) --------------------------------------------------------------------------

-- A computed or entered expected arrival of an appointment. The source is an opaque code: where an
-- ETA comes from is OD-W4-06, so no list exists and nothing writes this table yet. Updates are
-- refused: a recalculation adds a row, and the latest computed_at is current.
CREATE TABLE fulfillment.eta_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  expected_arrival_at timestamptz NOT NULL,
  source_code text NOT NULL CONSTRAINT eta_records_source_code_check
    CHECK (source_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  computed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eta_records_appointment_fkey FOREIGN KEY (appointment_id, service_request_id)
    REFERENCES fulfillment.appointments (id, service_request_id)
);

CREATE INDEX eta_records_appointment_idx ON fulfillment.eta_records (appointment_id, computed_at DESC);

CREATE TRIGGER eta_records_no_update
  BEFORE UPDATE ON fulfillment.eta_records
  FOR EACH ROW EXECUTE FUNCTION fulfillment.reject_append_only_change();

COMMENT ON TABLE fulfillment.eta_records IS 'CONFIDENTIAL: an expected arrival time of an appointment.';

-- Idempotency key (D-17): retained 30 days by FD-14 statement 8, registered by FIX-FUL-004 -------

CREATE TABLE fulfillment.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN ('ServiceRequest', 'JobOffer', 'Assignment', 'Appointment')),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON fulfillment.aggregate_operations (recorded_at);

COMMENT ON TABLE fulfillment.aggregate_operations IS 'INTERNAL: stored idempotency keys of the Fulfillment commands (aggregate, operation id, command name); expire 30 days after recorded_at (FD-14 statement 8).';
