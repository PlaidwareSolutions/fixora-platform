-- 0080_home-warranty-maintenance.sql (FIX-HOME-009; provisional number, renumbered by the lead at merge)
-- owner: home-intelligence
--
-- The homeowner's own warranty entries and maintenance records (FIX-HOME-009 plan decisions D-1 to
-- D-5, D-15): Warranty and MaintenanceRecord, each its own insert-only aggregate outside the Property
-- aggregate. Expand only: two new tables. Only SQL valid on PostgreSQL 16 and 18.
--
-- FD-13 (founder round 19, OD-W7-04 option A): only what the homeowner types in, labelled as theirs
-- (source_type USER_PROVIDED is the only value), dates stored exactly as entered. No column holds a
-- coverage, active, expiring or expired state, a claim or anything about insurance; nothing is
-- computed from the dates. OD-W7-05 (open): no schedule, interval, next date or due state exists, so
-- there is no MaintenanceSchedule table. provider_name and description are the homeowner's own
-- words (CONFIDENTIAL, user-provided), bounded and plain text; a description may hold line feeds
-- (review m-3), never another control character.
--
-- A correction is a new row whose supersedes_*_id names its predecessor of the same property; a row
-- has at most one successor (unique), and a record's status (REPORTED, or SUPERSEDED with its
-- successor) is derived on read, so nothing is ever updated. actor_id is the internal user id of the
-- household member who entered the row: a pseudonymous person reference kept with the house until
-- G-HOME-009-3 is decided (with G-HOME-008-2 and counsel's FD-14 F-1); deciding anything else needs a
-- migration relaxing the append-only triggers. Retained under deferred classes (OD-W7-14).

CREATE TABLE home.warranties (
  id uuid PRIMARY KEY,
  property_id uuid NOT NULL CONSTRAINT warranties_property_id_fkey REFERENCES home.properties (id),
  subject_type text NOT NULL CONSTRAINT warranties_subject_type_check
    CHECK (subject_type IN ('property', 'system', 'equipment')),
  system_id uuid,
  equipment_id uuid,
  provider_name text NOT NULL CONSTRAINT warranties_provider_name_check
    CHECK (length(provider_name) <= 200 AND provider_name ~ '\S' AND provider_name !~ '[\x01-\x1f\x7f-\x9f]'),
  start_date date,
  end_date date,
  supersedes_warranty_id uuid,
  source_type text NOT NULL CONSTRAINT warranties_source_type_check CHECK (source_type = 'USER_PROVIDED'),
  actor_type text NOT NULL CONSTRAINT warranties_actor_type_check CHECK (actor_type = 'user'),
  actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT warranties_id_property_id_key UNIQUE (id, property_id),
  CONSTRAINT warranties_subject_check CHECK (
    (subject_type = 'property' AND system_id IS NULL AND equipment_id IS NULL)
    OR (subject_type = 'system' AND system_id IS NOT NULL AND equipment_id IS NULL)
    OR (subject_type = 'equipment' AND equipment_id IS NOT NULL AND system_id IS NULL)
  ),
  CONSTRAINT warranties_dates_check CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date),
  CONSTRAINT warranties_system_fkey
    FOREIGN KEY (system_id, property_id) REFERENCES home.property_systems (id, property_id),
  CONSTRAINT warranties_equipment_fkey
    FOREIGN KEY (equipment_id, property_id) REFERENCES home.equipment (id, property_id),
  CONSTRAINT warranties_supersedes_key UNIQUE (supersedes_warranty_id),
  CONSTRAINT warranties_supersedes_check CHECK (supersedes_warranty_id IS DISTINCT FROM id),
  CONSTRAINT warranties_supersedes_fkey
    FOREIGN KEY (supersedes_warranty_id, property_id) REFERENCES home.warranties (id, property_id)
);
CREATE INDEX warranties_property_recorded_idx ON home.warranties (property_id, recorded_at DESC, id DESC);
COMMENT ON TABLE home.warranties IS
  'CONFIDENTIAL. A warranty as the homeowner entered it (FIX-HOME-009; FD-13): user-provided provider name and dates as entered, its subject and provenance; no coverage state, no insurance.';

CREATE TABLE home.maintenance_records (
  id uuid PRIMARY KEY,
  property_id uuid NOT NULL CONSTRAINT maintenance_records_property_id_fkey REFERENCES home.properties (id),
  subject_type text NOT NULL CONSTRAINT maintenance_records_subject_type_check
    CHECK (subject_type IN ('property', 'system', 'equipment')),
  system_id uuid,
  equipment_id uuid,
  performed_on date NOT NULL,
  description text NOT NULL CONSTRAINT maintenance_records_description_check
    CHECK (length(description) <= 4000 AND description ~ '\S' AND description !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f]'),
  supersedes_maintenance_record_id uuid,
  source_type text NOT NULL CONSTRAINT maintenance_records_source_type_check CHECK (source_type = 'USER_PROVIDED'),
  actor_type text NOT NULL CONSTRAINT maintenance_records_actor_type_check CHECK (actor_type = 'user'),
  actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_records_id_property_id_key UNIQUE (id, property_id),
  CONSTRAINT maintenance_records_subject_check CHECK (
    (subject_type = 'property' AND system_id IS NULL AND equipment_id IS NULL)
    OR (subject_type = 'system' AND system_id IS NOT NULL AND equipment_id IS NULL)
    OR (subject_type = 'equipment' AND equipment_id IS NOT NULL AND system_id IS NULL)
  ),
  CONSTRAINT maintenance_records_system_fkey
    FOREIGN KEY (system_id, property_id) REFERENCES home.property_systems (id, property_id),
  CONSTRAINT maintenance_records_equipment_fkey
    FOREIGN KEY (equipment_id, property_id) REFERENCES home.equipment (id, property_id),
  CONSTRAINT maintenance_records_supersedes_key UNIQUE (supersedes_maintenance_record_id),
  CONSTRAINT maintenance_records_supersedes_check CHECK (supersedes_maintenance_record_id IS DISTINCT FROM id),
  CONSTRAINT maintenance_records_supersedes_fkey
    FOREIGN KEY (supersedes_maintenance_record_id, property_id) REFERENCES home.maintenance_records (id, property_id)
);
CREATE INDEX maintenance_records_property_recorded_idx ON home.maintenance_records (property_id, recorded_at DESC, id DESC);
COMMENT ON TABLE home.maintenance_records IS
  'CONFIDENTIAL. Maintenance as the homeowner recorded it (FIX-HOME-009; OD-W7-05 placeholder): user-provided description and the date as entered, its subject and provenance; no schedule, interval or due state.';

CREATE TRIGGER warranties_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.warranties
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER warranties_reject_truncate
  BEFORE TRUNCATE ON home.warranties
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER maintenance_records_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.maintenance_records
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER maintenance_records_reject_truncate
  BEFORE TRUNCATE ON home.maintenance_records
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();
