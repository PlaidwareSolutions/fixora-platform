-- 0089_home-equipment-fact-records.sql (FIX-SVC-008; provisional number, renumbered by the lead at merge)
-- owner: home-intelligence
--
-- The technician-confirmed equipment facts of FIX-HOME-008 Part 2 (FIX-SVC-008 plan D-6 to D-12).
-- Expand only: one new insert-only table and one widened CHECK. Only SQL valid on PostgreSQL 16
-- and 18.
--
-- home.part_equipment_fact_records is the ledger of the consumer home-intelligence.part-installed-
-- equipment-facts: one row per installed part it handled, keyed by the part, written in the same
-- transaction as the facts. It is the consumer's dedupe key (a redelivery finds its row), its
-- correction key (a part that supersedes another finds the facts that hold the predecessor's values) and the
-- record of what was done: APPLIED (at least one fact written), NO_FACT (nothing to write, with the
-- reason) or NEEDS_PERSON (a person must act, with the reason; one audit row names it). The facts
-- themselves are ordinary home.facts with their home.fact_provenance rows (source
-- TECHNICIAN_CONFIRMED, the technician as created_by, source_reference work_order:<id>). This table
-- holds no make, model or serial number, no other value and no person reference; recorded_by is
-- the consumer's registered system actor (OD-W7-22 option A: the recording mechanism).
--
-- The fact provenance source reference gains the kind work_order (the widening migration 0008
-- announces): the Service Execution work order a technician-confirmed fact was recorded on.

CREATE TABLE home.part_equipment_fact_records (
  installed_part_id uuid PRIMARY KEY,
  work_order_id uuid NOT NULL,
  service_request_id uuid,
  equipment_id uuid,
  supersedes_installed_part_id uuid CONSTRAINT part_equipment_fact_records_supersedes_check
    CHECK (supersedes_installed_part_id IS DISTINCT FROM installed_part_id),
  event_version smallint NOT NULL CONSTRAINT part_equipment_fact_records_event_version_check
    CHECK (event_version IN (1, 2)),
  outcome text NOT NULL CONSTRAINT part_equipment_fact_records_outcome_check
    CHECK (outcome IN ('APPLIED', 'NO_FACT', 'NEEDS_PERSON')),
  reason_code text CONSTRAINT part_equipment_fact_records_reason_code_check
    CHECK (reason_code IN (
      'VERSION_1', 'NO_EQUIPMENT', 'NO_IDENTIFIERS', 'ALREADY_CONFIRMED',
      'EQUIPMENT_NOT_OF_PROPERTY', 'PROPERTY_ARCHIVED', 'CONFIRMED_FACT_DIFFERS',
      'VALUE_NOT_STORABLE', 'CORRECTION_EQUIPMENT_CHANGED',
      'CORRECTION_IDENTIFIER_CLEARED'
    )),
  -- the facts that hold this part's values: written by it, or current with the same value already
  -- (review MINOR-2: a correction down the chain may correct them)
  manufacturer_fact_id uuid,
  model_fact_id uuid,
  serial_fact_id uuid,
  source_event_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT part_equipment_fact_records_outcome_reason_check CHECK (
    (outcome = 'APPLIED' AND reason_code IS NULL)
    OR (outcome = 'NO_FACT' AND reason_code IN (
      'VERSION_1', 'NO_EQUIPMENT', 'NO_IDENTIFIERS', 'ALREADY_CONFIRMED'
    ))
    OR (outcome = 'NEEDS_PERSON' AND reason_code IN (
      'EQUIPMENT_NOT_OF_PROPERTY', 'PROPERTY_ARCHIVED', 'CONFIRMED_FACT_DIFFERS',
      'VALUE_NOT_STORABLE', 'CORRECTION_EQUIPMENT_CHANGED',
      'CORRECTION_IDENTIFIER_CLEARED'
    ))
  ),
  CONSTRAINT part_equipment_fact_records_version_check CHECK (
    event_version = 2 OR (service_request_id IS NULL AND equipment_id IS NULL
      AND manufacturer_fact_id IS NULL AND model_fact_id IS NULL AND serial_fact_id IS NULL)
  )
);
CREATE INDEX part_equipment_fact_records_supersedes_idx
  ON home.part_equipment_fact_records (supersedes_installed_part_id)
  WHERE supersedes_installed_part_id IS NOT NULL;
COMMENT ON TABLE home.part_equipment_fact_records IS
  'CONFIDENTIAL. The consumer ledger of technician-confirmed equipment facts from PART_INSTALLED (FIX-SVC-008 D-9, D-12): ids, the outcome and its closed reason; no value and no person reference.';

CREATE TRIGGER part_equipment_fact_records_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.part_equipment_fact_records
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();
CREATE TRIGGER part_equipment_fact_records_reject_truncate
  BEFORE TRUNCATE ON home.part_equipment_fact_records
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();

ALTER TABLE home.fact_provenance
  DROP CONSTRAINT fact_provenance_source_reference_check,
  ADD CONSTRAINT fact_provenance_source_reference_check
    CHECK (source_reference ~
      '^(document|template|work_order):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
