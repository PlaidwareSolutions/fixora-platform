-- 0008_home-foundation.sql (FIX-HOME-001)
-- owner: home-intelligence
--
-- The Property aggregate of Home Intelligence in the home schema (Home Intelligence Domain
-- Specification sections 3 to 6, 12 and 18; Data Architecture sections 6, 8 to 10; Architecture
-- Constitution section 8; FIX-HOME-001 decisions D1 to D8). One aggregate, written only by the
-- domain's PropertyRepository through the caller's Transaction: properties (root, versioned),
-- property_addresses (current address only), property_systems, equipment, equipment_identifiers,
-- facts and fact_provenance. Every fact carries the Data Architecture section 8 provenance in its
-- own immutable row, keyed by the fact's id: provenance is inserted first, then the fact, and a fact
-- without provenance is refused by a foreign key. Supersession is a reference inside
-- fact_provenance, so a supersession across properties is refused and no foreign-key cycle exists
-- between two tables. Facts hang off the property, a system or an equipment item, never a person:
-- no household, user, name, e-mail, phone or provider-subject column exists here, and the only
-- person-linked value is the provenance actor id (an internal id, ADR-0012 R3). household_id is a
-- bare Customer & Identity id without a foreign key (Data Architecture section 10). Lifecycle
-- transitions are FIX-HOME-003's; the status columns carry the section 5 states as closed sets.
-- Recorded history is never removed: fact_provenance refuses UPDATE, DELETE and TRUNCATE; facts
-- refuse DELETE, TRUNCATE and any UPDATE of an assertion column (D1, D2); an identifier, the typed
-- value of one fact, is never rewritten either. Every CHECK and unique constraint is named so a
-- test can tell which one fired. Only SQL valid on PostgreSQL 16 and 18. The category rows are 0009.

-- Property --------------------------------------------------------------------------------------

-- household_id is required by the domain at creation and cleared by FIX-HOME-005 on account
-- deletion, so it is nullable in storage. The status has no default: the caller names it.
CREATE TABLE home.properties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid,
  status text NOT NULL CONSTRAINT properties_status_check
    CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT properties_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Serves FIX-HOME-005's clearing of a deleted account's household reference only; "My properties"
-- is read from Identity GetPropertyAccess ids, never from this column (ADR-0011).
CREATE INDEX properties_household_id_idx ON home.properties (household_id);

-- The current address only, replaced in place (D3); a DRAFT property may have none. No country is
-- refused here: launch geography is FD-01's and FIX-HOME-006's.
CREATE TABLE home.property_addresses (
  property_id uuid PRIMARY KEY REFERENCES home.properties (id),
  line1 text NOT NULL CONSTRAINT property_addresses_line1_check
    CHECK (length(line1) <= 200 AND line1 ~ '\S' AND line1 !~ '[\x01-\x1f\x7f-\x9f]'),
  line2 text CONSTRAINT property_addresses_line2_check
    CHECK (length(line2) <= 200 AND line2 ~ '\S' AND line2 !~ '[\x01-\x1f\x7f-\x9f]'),
  city text NOT NULL CONSTRAINT property_addresses_city_check
    CHECK (length(city) <= 200 AND city ~ '\S' AND city !~ '[\x01-\x1f\x7f-\x9f]'),
  -- the ISO 3166-2 subdivision suffix, for example TX
  region_code text NOT NULL CONSTRAINT property_addresses_region_code_check
    CHECK (region_code ~ '^[A-Z0-9]{1,3}$'),
  postal_code text NOT NULL CONSTRAINT property_addresses_postal_code_check
    CHECK (postal_code ~ '^[A-Za-z0-9 -]{1,16}$'),
  -- ISO 3166-1 alpha-2
  country_code text NOT NULL CONSTRAINT property_addresses_country_code_check
    CHECK (country_code ~ '^[A-Z]{2}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- a United States postal code is a ZIP or ZIP+4
  CONSTRAINT property_addresses_postal_code_us_check
    CHECK (country_code <> 'US' OR postal_code ~ '^[0-9]{5}(-[0-9]{4})?$')
);

-- Categories (D4): keys only, labels are client text; seeded by 0009 ----------------------------

CREATE TABLE home.system_categories (
  key text PRIMARY KEY CONSTRAINT system_categories_key_check
    CHECK (length(key) <= 64 AND key ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE home.equipment_categories (
  key text PRIMARY KEY CONSTRAINT equipment_categories_key_check
    CHECK (length(key) <= 64 AND key ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$'),
  system_category_key text NOT NULL REFERENCES home.system_categories (key),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Systems and equipment -------------------------------------------------------------------------

-- category_key is the category as first recorded; the repository creates each row together with
-- its origin category fact (D6, D9), and a correction is a superseding fact (FIX-HOME-003).
CREATE TABLE home.property_systems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES home.properties (id),
  category_key text NOT NULL REFERENCES home.system_categories (key),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT property_systems_id_property_id_key UNIQUE (id, property_id)
);

-- The aggregate load.
CREATE INDEX property_systems_property_id_idx ON home.property_systems (property_id);

-- An item belongs to a system of the same property (composite foreign key).
CREATE TABLE home.equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES home.properties (id),
  system_id uuid NOT NULL,
  category_key text NOT NULL REFERENCES home.equipment_categories (key),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT equipment_id_property_id_key UNIQUE (id, property_id),
  CONSTRAINT equipment_system_id_property_id_fkey
    FOREIGN KEY (system_id, property_id) REFERENCES home.property_systems (id, property_id)
);

-- ListEquipment and the aggregate load.
CREATE INDEX equipment_property_id_idx ON home.equipment (property_id);

-- Provenance (D1, D5, D11) ----------------------------------------------------------------------

-- The immutable record of Data Architecture section 8, one per fact, keyed by the fact's id. The
-- source, observed and recorded times, asserted status and actor have no default, so an omitted
-- value is refused. status is the status the source asserted; the fact's current status is
-- facts.status. A machine or third-party source never asserts a confirmed status
-- (Constitution section 8). confidence is stored as supplied, unrounded, on the 0..1 scale.
-- source_reference is <kind>:<uuid>, the kind from a closed set of internal records (document,
-- template), so no free text, phone number, e-mail address, provider subject or name can enter a
-- row that is never deleted. A later requirement adds a kind by widening this CHECK.
CREATE TABLE home.fact_provenance (
  fact_id uuid PRIMARY KEY,
  property_id uuid NOT NULL REFERENCES home.properties (id),
  source_type text NOT NULL CONSTRAINT fact_provenance_source_type_check
    CHECK (source_type IN (
      'USER_PROVIDED', 'DOCUMENT_EXTRACTED', 'BUILDER_TEMPLATE', 'MANUFACTURER_DATA',
      'PARTNER_DATA', 'AI_INFERRED', 'HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED', 'SYSTEM_DERIVED'
    )),
  source_reference text CONSTRAINT fact_provenance_source_reference_check
    CHECK (source_reference ~
      '^(document|template):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  confidence numeric CONSTRAINT fact_provenance_confidence_check
    CHECK (confidence >= 0 AND confidence <= 1),
  status text NOT NULL CONSTRAINT fact_provenance_status_check
    CHECK (status IN (
      'EXPECTED_TEMPLATE', 'INFERRED', 'HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED', 'DISPUTED',
      'SUPERSEDED'
    )),
  created_by_type text NOT NULL CONSTRAINT fact_provenance_created_by_type_check
    CHECK (created_by_type IN ('user', 'system')),
  created_by_id uuid NOT NULL,
  supersedes_fact_id uuid,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  CONSTRAINT fact_provenance_seq_key UNIQUE (seq),
  CONSTRAINT fact_provenance_fact_id_property_id_key UNIQUE (fact_id, property_id),
  CONSTRAINT fact_provenance_confirmed_source_check
    CHECK (status NOT IN ('HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED') OR source_type NOT IN (
      'AI_INFERRED', 'DOCUMENT_EXTRACTED', 'BUILDER_TEMPLATE', 'MANUFACTURER_DATA',
      'PARTNER_DATA', 'SYSTEM_DERIVED'
    )),
  CONSTRAINT fact_provenance_supersedes_fact_id_check
    CHECK (supersedes_fact_id IS NULL OR supersedes_fact_id <> fact_id),
  -- a fact supersedes only a fact of the same property (AC-06)
  CONSTRAINT fact_provenance_supersedes_fact_id_property_id_fkey
    FOREIGN KEY (supersedes_fact_id, property_id) REFERENCES home.fact_provenance (fact_id, property_id)
);

-- The supersession chain (GetProvenanceHistory).
CREATE INDEX fact_provenance_supersedes_fact_id_idx ON home.fact_provenance (supersedes_fact_id)
  WHERE supersedes_fact_id IS NOT NULL;

-- Facts (D1, D6, D7) ----------------------------------------------------------------------------

-- The asserted value and the current lifecycle status of one fact. Its subject is the property, a
-- system or an equipment item of the same property. The value is a JSON scalar (a string of at most
-- 256 characters with no control character), and is null exactly for the two identifier
-- attributes, whose typed value is the equipment_identifiers row. Only status (and updated_at) ever
-- changes; a correction is a new fact that supersedes.
CREATE TABLE home.facts (
  id uuid PRIMARY KEY,
  property_id uuid NOT NULL REFERENCES home.properties (id),
  subject_type text NOT NULL CONSTRAINT facts_subject_type_check
    CHECK (subject_type IN ('property', 'system', 'equipment')),
  system_id uuid,
  equipment_id uuid,
  attribute text NOT NULL CONSTRAINT facts_attribute_check
    CHECK (length(attribute) <= 64 AND attribute ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'),
  value jsonb,
  status text NOT NULL CONSTRAINT facts_status_check
    CHECK (status IN (
      'EXPECTED_TEMPLATE', 'INFERRED', 'HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED', 'DISPUTED',
      'SUPERSEDED'
    )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT facts_id_property_id_equipment_id_key UNIQUE (id, property_id, equipment_id),
  -- exactly the subject column the type names is set
  CONSTRAINT facts_subject_check CHECK (
    (subject_type = 'property' AND system_id IS NULL AND equipment_id IS NULL)
    OR (subject_type = 'system' AND system_id IS NOT NULL AND equipment_id IS NULL)
    OR (subject_type = 'equipment' AND system_id IS NULL AND equipment_id IS NOT NULL)
  ),
  CONSTRAINT facts_value_check CHECK (
    CASE
      WHEN attribute IN ('identifier.model', 'identifier.serial')
        THEN value IS NULL AND subject_type = 'equipment'
      ELSE value IS NOT NULL
        AND jsonb_typeof(value) IN ('string', 'number', 'boolean')
        AND (jsonb_typeof(value) <> 'string'
          OR (length(value #>> '{}') <= 256 AND (value #>> '{}') !~ '[\x01-\x1f\x7f-\x9f]'))
    END
  ),
  -- a fact cannot exist without its provenance row, of the same property
  CONSTRAINT facts_id_property_id_fkey
    FOREIGN KEY (id, property_id) REFERENCES home.fact_provenance (fact_id, property_id),
  CONSTRAINT facts_system_id_property_id_fkey
    FOREIGN KEY (system_id, property_id) REFERENCES home.property_systems (id, property_id),
  CONSTRAINT facts_equipment_id_property_id_fkey
    FOREIGN KEY (equipment_id, property_id) REFERENCES home.equipment (id, property_id)
);

-- Current facts by subject and attribute (non-unique: FIX-HOME-003 decides the one-current rule).
CREATE INDEX facts_current_subject_attribute_idx
  ON home.facts (property_id, subject_type, system_id, equipment_id, attribute)
  WHERE status <> 'SUPERSEDED';
-- All facts of a property, history included.
CREATE INDEX facts_property_id_idx ON home.facts (property_id);

-- Equipment identifiers (D7) --------------------------------------------------------------------

-- The typed value of one identifier.model or identifier.serial fact of an equipment item; its
-- provenance and lifecycle are the fact's. One row per fact; the same serial may be recorded again
-- by a confirming fact, so the value is not unique.
CREATE TABLE home.equipment_identifiers (
  fact_id uuid PRIMARY KEY,
  property_id uuid NOT NULL,
  equipment_id uuid NOT NULL,
  identifier_type text NOT NULL CONSTRAINT equipment_identifiers_identifier_type_check
    CHECK (identifier_type IN ('model', 'serial')),
  value text NOT NULL CONSTRAINT equipment_identifiers_value_check
    CHECK (length(value) <= 128 AND value ~ '\S' AND value !~ '[\x01-\x1f\x7f-\x9f]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT equipment_identifiers_fact_id_property_id_equipment_id_fkey
    FOREIGN KEY (fact_id, property_id, equipment_id)
    REFERENCES home.facts (id, property_id, equipment_id)
);

-- The identifiers of an item.
CREATE INDEX equipment_identifiers_equipment_id_idx ON home.equipment_identifiers (equipment_id);

-- Guards (D1, D2, D5) ---------------------------------------------------------------------------

-- home's own function (a migration names only its owner's schema, so identity's is not reused).
CREATE FUNCTION home.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% keeps recorded history: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP;
END;
$$;

-- On facts: an UPDATE may change status and updated_at, and any column added later, but never an
-- assertion column (a deny-list, so FIX-HOME-003's dispute columns need no rewrite here); and a
-- confirmed status is refused on a fact whose provenance source is a machine or third-party one.
-- Both refusals are check violations naming a constraint, so a caller can tell which one fired.
CREATE FUNCTION home.facts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  source text;
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.id, NEW.property_id, NEW.subject_type, NEW.system_id, NEW.equipment_id, NEW.attribute,
    NEW.value, NEW.created_at
  ) IS DISTINCT FROM (
    OLD.id, OLD.property_id, OLD.subject_type, OLD.system_id, OLD.equipment_id, OLD.attribute,
    OLD.value, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'home.facts: an assertion column is never updated; a correction is a new fact'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_assertion_immutable_check',
        SCHEMA = 'home', TABLE = 'facts';
  END IF;
  IF NEW.status IN ('HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED') THEN
    SELECT p.source_type INTO source FROM home.fact_provenance p WHERE p.fact_id = NEW.id;
    IF source IN (
      'AI_INFERRED', 'DOCUMENT_EXTRACTED', 'BUILDER_TEMPLATE', 'MANUFACTURER_DATA', 'PARTNER_DATA',
      'SYSTEM_DERIVED'
    ) THEN
      RAISE EXCEPTION 'home.facts: a confirmed status needs a confirming provenance source'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_confirmed_source_check',
          SCHEMA = 'home', TABLE = 'facts';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fact_provenance_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.fact_provenance
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();

CREATE TRIGGER fact_provenance_reject_truncate
  BEFORE TRUNCATE ON home.fact_provenance
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();

CREATE TRIGGER facts_guard
  BEFORE INSERT OR UPDATE ON home.facts
  FOR EACH ROW EXECUTE FUNCTION home.facts_guard();

CREATE TRIGGER facts_reject_delete
  BEFORE DELETE ON home.facts
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();

CREATE TRIGGER facts_reject_truncate
  BEFORE TRUNCATE ON home.facts
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();

CREATE TRIGGER equipment_identifiers_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.equipment_identifiers
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();

CREATE TRIGGER equipment_identifiers_reject_truncate
  BEFORE TRUNCATE ON home.equipment_identifiers
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();

-- Data Architecture section 9 classification of every table ------------------------------------

COMMENT ON TABLE home.properties IS 'CONFIDENTIAL. Properties (FIX-HOME-001): the root of the Property aggregate with its section 5 status and version; household_id is a Customer & Identity id held without a foreign key; written only by the Home Intelligence PropertyRepository.';
COMMENT ON TABLE home.property_addresses IS 'CONFIDENTIAL. The current address of a property, replaced in place (FIX-HOME-001 D3); no history is kept.';
COMMENT ON TABLE home.system_categories IS 'INTERNAL. System category keys (FIX-HOME-001 D4); keys only, never labels; seeded by 0009.';
COMMENT ON TABLE home.equipment_categories IS 'INTERNAL. Equipment category keys with their system category (FIX-HOME-001 D4); keys only, never labels; seeded by 0009.';
COMMENT ON TABLE home.property_systems IS 'CONFIDENTIAL. Systems of a property, each created with its origin category fact (FIX-HOME-001 D6).';
COMMENT ON TABLE home.equipment IS 'CONFIDENTIAL. Equipment items of a property system, each created with its origin category fact (FIX-HOME-001 D6).';
COMMENT ON TABLE home.fact_provenance IS 'CONFIDENTIAL. Append-only provenance of every fact (Data Architecture section 8; FIX-HOME-001 D1): source, observed and recorded times, confidence, asserted status, actor and supersession; UPDATE, DELETE and TRUNCATE are rejected; stays with the house (FD-14 statements 2 and 6).';
COMMENT ON TABLE home.facts IS 'CONFIDENTIAL. Property, system and equipment facts with their current status (FIX-HOME-001 D1); never deleted, and no assertion column is ever updated; stays with the house (FD-14 statements 2 and 6).';
COMMENT ON TABLE home.equipment_identifiers IS 'CONFIDENTIAL. Model and serial numbers, each the typed value of one fact (FIX-HOME-001 D7); serial numbers are sensitive (Home Intelligence section 18); never updated or deleted.';
