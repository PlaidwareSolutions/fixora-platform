-- 0068_home-service-history.sql (FIX-HOME-008; version reserved for this lane, renumbered at merge if a gap must close)
-- owner: home-intelligence
--
-- The completed-work learning projections of Home Intelligence (FIX-HOME-008 plan decisions D-1 to
-- D-7 and D-11): ServiceHistory and InstalledPartProjection, built from Service Execution's and
-- Marketplace Fulfillment's events (ADR-0011 R2). Non-authoritative: Service Execution remains the
-- authority for work-order truth (Home Intelligence specification section 6, invariant 6). Expand
-- only: five new tables. Only SQL valid on PostgreSQL 16 and 18.
--
-- Every table is insert-only and keyed by the id of the record it projects, so a duplicate delivery
-- inserts nothing and any delivery order yields the same rows (D-4): the property of a record is found
-- by join (entry -> request link) and a record's status (CURRENT or SUPERSEDED with its successor) is
-- derived on read from the supersession references, never stored. There is no foreign key from a
-- child to its entry, because children (findings, parts) are recorded before the work is completed.
--
-- Identifiers, closed codes, counts and instants only (D-2): no free text, no make, model or serial
-- number, no price, no address, no evidence. The request link keeps the requester's internal user id
-- from SERVICE_REQUESTED, so ListServiceHistory returns an entry only to the request's creator
-- (OD-W7-09 placeholder C, enforced in the query). Actor and requester ids are pseudonymous person
-- references; what happens to them on an account erasure is G-HOME-008-2 (until decided, rows are
-- kept and nothing is erased; deciding it needs a migration relaxing these triggers). On every row: the actor of the source
-- record (from the consumed envelope: the technician, or the staff user for an outcome), the source
-- record's own instant, the consumed event id and the recording consumer's system actor id
-- (recorded_by), and recorded_at. The tables are retained under deferred classes (D-12) and refuse
-- UPDATE, DELETE and TRUNCATE.

CREATE TABLE home.service_request_links (
  service_request_id uuid PRIMARY KEY,
  property_id uuid NOT NULL CONSTRAINT service_request_links_property_id_fkey REFERENCES home.properties (id),
  requester_user_id uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  actor_type text NOT NULL CONSTRAINT service_request_links_actor_type_check CHECK (actor_type IN ('user', 'system')),
  actor_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX service_request_links_property_id_idx ON home.service_request_links (property_id, requester_user_id);
COMMENT ON TABLE home.service_request_links IS
  'CONFIDENTIAL. The property of a Fulfillment service request, from SERVICE_REQUESTED (FIX-HOME-008 D-1): the property, the requester (OD-W7-09 placeholder C) and the request instant; ids only.';

CREATE TABLE home.service_history_entries (
  work_order_id uuid PRIMARY KEY,
  service_request_id uuid NOT NULL,
  technician_completion_id uuid NOT NULL,
  completed_at timestamptz NOT NULL,
  source_type text NOT NULL CONSTRAINT service_history_entries_source_type_check CHECK (source_type = 'TECHNICIAN_CONFIRMED'),
  actor_type text NOT NULL CONSTRAINT service_history_entries_actor_type_check CHECK (actor_type IN ('user', 'system')),
  actor_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX service_history_entries_request_idx ON home.service_history_entries (service_request_id);
COMMENT ON TABLE home.service_history_entries IS
  'CONFIDENTIAL. One completed work order of the house, from WORK_COMPLETED (FIX-HOME-008 D-2): ids and the completion instant only.';

CREATE TABLE home.service_history_findings (
  finding_id uuid PRIMARY KEY,
  work_order_id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  supersedes_finding_id uuid CONSTRAINT service_history_findings_supersedes_check CHECK (supersedes_finding_id IS DISTINCT FROM finding_id),
  source_type text NOT NULL CONSTRAINT service_history_findings_source_type_check CHECK (source_type = 'TECHNICIAN_CONFIRMED'),
  actor_type text NOT NULL CONSTRAINT service_history_findings_actor_type_check CHECK (actor_type IN ('user', 'system')),
  actor_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX service_history_findings_work_order_idx ON home.service_history_findings (work_order_id);
COMMENT ON TABLE home.service_history_findings IS
  'CONFIDENTIAL. A reference to a technician finding, from TECHNICIAN_FINDING_RECORDED (FIX-HOME-008 D-2): never its text.';

CREATE TABLE home.installed_part_projections (
  installed_part_id uuid PRIMARY KEY,
  work_order_id uuid NOT NULL,
  work_task_id uuid,
  quantity integer NOT NULL CONSTRAINT installed_part_projections_quantity_check CHECK (quantity >= 1),
  installed_at timestamptz NOT NULL,
  supersedes_installed_part_id uuid CONSTRAINT installed_part_projections_supersedes_check CHECK (supersedes_installed_part_id IS DISTINCT FROM installed_part_id),
  source_type text NOT NULL CONSTRAINT installed_part_projections_source_type_check CHECK (source_type = 'TECHNICIAN_CONFIRMED'),
  actor_type text NOT NULL CONSTRAINT installed_part_projections_actor_type_check CHECK (actor_type IN ('user', 'system')),
  actor_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX installed_part_projections_work_order_idx ON home.installed_part_projections (work_order_id);
COMMENT ON TABLE home.installed_part_projections IS
  'CONFIDENTIAL. A part installed in the house, from PART_INSTALLED (FIX-HOME-008 D-2): quantity and instants; no description, make, model or serial.';

CREATE TABLE home.service_history_outcomes (
  service_outcome_id uuid PRIMARY KEY,
  work_order_id uuid NOT NULL,
  outcome_code text NOT NULL CONSTRAINT service_history_outcomes_outcome_code_check CHECK (outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  recorded_at_source timestamptz NOT NULL,
  supersedes_outcome_id uuid CONSTRAINT service_history_outcomes_supersedes_check CHECK (supersedes_outcome_id IS DISTINCT FROM service_outcome_id),
  actor_type text NOT NULL CONSTRAINT service_history_outcomes_actor_type_check CHECK (actor_type IN ('user', 'system')),
  actor_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX service_history_outcomes_work_order_idx ON home.service_history_outcomes (work_order_id);
COMMENT ON TABLE home.service_history_outcomes IS
  'CONFIDENTIAL. A service outcome of a work order, from SERVICE_OUTCOME_RECORDED (FIX-HOME-008 D-2): the closed code and its instant; no summary.';

CREATE TRIGGER service_request_links_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.service_request_links
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER service_request_links_reject_truncate
  BEFORE TRUNCATE ON home.service_request_links
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER service_history_entries_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.service_history_entries
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER service_history_entries_reject_truncate
  BEFORE TRUNCATE ON home.service_history_entries
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER service_history_findings_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.service_history_findings
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER service_history_findings_reject_truncate
  BEFORE TRUNCATE ON home.service_history_findings
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER installed_part_projections_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.installed_part_projections
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER installed_part_projections_reject_truncate
  BEFORE TRUNCATE ON home.installed_part_projections
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER service_history_outcomes_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.service_history_outcomes
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER service_history_outcomes_reject_truncate
  BEFORE TRUNCATE ON home.service_history_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();
