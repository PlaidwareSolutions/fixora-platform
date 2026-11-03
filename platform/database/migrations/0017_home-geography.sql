-- 0017_home-geography.sql (FIX-HOME-006)
-- owner: home-intelligence
--
-- The geography of FD-01 held as data in the home schema (FIX-HOME-006 decisions D1 to D3, D10 and
-- D13; Home Intelligence Domain Specification section 3; Data Architecture sections 9, 15 and 23;
-- Revised Roadmap section 4.7: no city is encoded as an assumption). Markets carry their country,
-- their ISO 3166-2 jurisdiction and their IANA time zone as data; service regions carry the ZIP-code
-- coverage (FD-01 statement 6) and an open or closed state; communities carry an optional ZIP list
-- used only to attribute a property; the waitlist (FD-01 statement 7) holds the internal user id,
-- the ZIP code and the market if known, nothing else (FD-14 "Waitlist entries"). A five-digit ZIP
-- belongs to at most one service region (the primary key of service_region_postal_codes), so the
-- serviceability answer is deterministic. Every replacement of a region's coverage is kept, with its
-- version, in the append-only service_region_coverage_versions. A property records the market its
-- address ZIP resolves to (nullable; no backfill: earlier properties keep null until their address
-- changes, D2). Every CHECK and unique constraint is named. Only SQL valid on PostgreSQL 16 and 18.
--
-- The seed (D3) invents nothing: one placeholder market (US, US-TX, the time zone of FD-01's
-- consequences), one placeholder service region, CLOSED with empty coverage, and one placeholder
-- community with no ZIP, under fixed identifiers shared by every environment. The pilot community
-- names and ZIP codes are FD-01 F-1 and F-4; renaming and coverage are data changes through the
-- privileged commands, never a migration.

-- Markets ---------------------------------------------------------------------------------------

CREATE TABLE home.markets (
  id uuid PRIMARY KEY,
  display_name text NOT NULL CONSTRAINT markets_display_name_check
    CHECK (length(display_name) <= 120 AND display_name ~ '\S'
      AND display_name !~ '[\x01-\x1f\x7f-\x9f]'),
  -- ISO 3166-1 alpha-2
  country_code text NOT NULL CONSTRAINT markets_country_code_check
    CHECK (country_code ~ '^[A-Z]{2}$'),
  -- ISO 3166-2 (ADR-0010 PE-1), within the market's country
  jurisdiction_code text NOT NULL CONSTRAINT markets_jurisdiction_code_check
    CHECK (jurisdiction_code ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  -- an IANA zone name; the application checks it against the runtime's IANA list (D14)
  time_zone text NOT NULL CONSTRAINT markets_time_zone_check
    CHECK (length(time_zone) <= 64 AND time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$'),
  status text NOT NULL CONSTRAINT markets_status_check CHECK (status IN ('ACTIVE', 'INACTIVE')),
  version integer NOT NULL DEFAULT 1 CONSTRAINT markets_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT markets_jurisdiction_country_check
    CHECK (left(jurisdiction_code, 2) = country_code)
);

-- Service regions and their ZIP coverage (D1) ---------------------------------------------------

CREATE TABLE home.service_regions (
  id uuid PRIMARY KEY,
  market_id uuid NOT NULL REFERENCES home.markets (id),
  display_name text NOT NULL CONSTRAINT service_regions_display_name_check
    CHECK (length(display_name) <= 120 AND display_name ~ '\S'
      AND display_name !~ '[\x01-\x1f\x7f-\x9f]'),
  status text NOT NULL CONSTRAINT service_regions_status_check
    CHECK (status IN ('OPEN', 'CLOSED')),
  -- 0 until the first coverage replacement; each replacement adds one
  coverage_version integer NOT NULL DEFAULT 0
    CONSTRAINT service_regions_coverage_version_check CHECK (coverage_version >= 0),
  version integer NOT NULL DEFAULT 1 CONSTRAINT service_regions_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ListMarkets and the geography path.
CREATE INDEX service_regions_market_id_idx ON home.service_regions (market_id);

-- The current coverage: the primary key is the coverage lookup by ZIP code, and a ZIP belongs to
-- at most one region.
CREATE TABLE home.service_region_postal_codes (
  postal_code text PRIMARY KEY CONSTRAINT service_region_postal_codes_postal_code_check
    CHECK (postal_code ~ '^[0-9]{5}$'),
  service_region_id uuid NOT NULL REFERENCES home.service_regions (id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Replacing one region's coverage.
CREATE INDEX service_region_postal_codes_service_region_id_idx
  ON home.service_region_postal_codes (service_region_id);

-- Every coverage replacement, by version: the list the audit row references (requirement, Audit).
-- Append-only. The actor is a user (ADR-0012 R3); no ZIP leaves this table in an audit row or log.
CREATE TABLE home.service_region_coverage_versions (
  service_region_id uuid NOT NULL REFERENCES home.service_regions (id),
  coverage_version integer NOT NULL
    CONSTRAINT service_region_coverage_versions_coverage_version_check CHECK (coverage_version >= 1),
  postal_codes text[] NOT NULL CONSTRAINT service_region_coverage_versions_postal_codes_check
    CHECK (array_to_string(postal_codes, ',') ~ '^([0-9]{5}(,[0-9]{5})*)?$'
      AND array_position(postal_codes, NULL) IS NULL),
  recorded_by_type text NOT NULL CONSTRAINT service_region_coverage_versions_recorded_by_type_check
    CHECK (recorded_by_type IN ('user', 'system')),
  recorded_by_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service_region_id, coverage_version)
);

CREATE TRIGGER service_region_coverage_versions_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.service_region_coverage_versions
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();

CREATE TRIGGER service_region_coverage_versions_reject_truncate
  BEFORE TRUNCATE ON home.service_region_coverage_versions
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();

-- Communities -----------------------------------------------------------------------------------

-- postal_codes attributes a property to a community (D1); no Wave 1 command sets it (HOME6-F1).
CREATE TABLE home.communities (
  id uuid PRIMARY KEY,
  service_region_id uuid NOT NULL REFERENCES home.service_regions (id),
  display_name text NOT NULL CONSTRAINT communities_display_name_check
    CHECK (length(display_name) <= 120 AND display_name ~ '\S'
      AND display_name !~ '[\x01-\x1f\x7f-\x9f]'),
  postal_codes text[] NOT NULL DEFAULT '{}' CONSTRAINT communities_postal_codes_check
    CHECK (array_to_string(postal_codes, ',') ~ '^([0-9]{5}(,[0-9]{5})*)?$'
      AND array_position(postal_codes, NULL) IS NULL),
  version integer NOT NULL DEFAULT 1 CONSTRAINT communities_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX communities_service_region_id_idx ON home.communities (service_region_id);

-- The waitlist (D10) ----------------------------------------------------------------------------

-- user_id is a bare Customer & Identity id without a foreign key (Data Architecture section 10).
-- Deleted outright on leave, on consent withdrawal and on account deletion (Data Architecture
-- section 15; FD-14 statement 2): no status, no soft delete.
CREATE TABLE home.waitlist_entries (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  postal_code text NOT NULL CONSTRAINT waitlist_entries_postal_code_check
    CHECK (postal_code ~ '^[0-9]{5}$'),
  market_id uuid REFERENCES home.markets (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- one entry per user and ZIP; also the by-user index
  CONSTRAINT waitlist_entries_user_id_postal_code_key UNIQUE (user_id, postal_code)
);

-- Demand by ZIP code.
CREATE INDEX waitlist_entries_postal_code_idx ON home.waitlist_entries (postal_code);

-- The property's market (D2) --------------------------------------------------------------------

ALTER TABLE home.properties ADD COLUMN market_id uuid REFERENCES home.markets (id);

CREATE INDEX properties_market_id_idx ON home.properties (market_id);

-- The placeholder seed (D3) ---------------------------------------------------------------------

INSERT INTO home.markets (id, display_name, country_code, jurisdiction_code, time_zone, status)
VALUES (
  'acd061c7-60c3-4619-b6e2-c138cbb34abe',
  'Placeholder market (corridor to be named)',
  'US',
  'US-TX',
  'America/Chicago',
  'ACTIVE'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO home.service_regions (id, market_id, display_name, status)
VALUES (
  'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd',
  'acd061c7-60c3-4619-b6e2-c138cbb34abe',
  'Placeholder service region',
  'CLOSED'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO home.communities (id, service_region_id, display_name)
VALUES (
  '4d91008d-9742-4c88-b259-c1b701ff7f1b',
  'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd',
  'Placeholder community'
)
ON CONFLICT (id) DO NOTHING;

-- Data Architecture section 9 classification of every table ------------------------------------

COMMENT ON TABLE home.markets IS 'INTERNAL. Markets (FIX-HOME-006): reference data with no expiry; country, ISO 3166-2 jurisdiction and IANA time zone are data, never code constants (FD-01).';
COMMENT ON TABLE home.service_regions IS 'INTERNAL. Service regions of a market with their open or closed state and coverage version (FIX-HOME-006 D1); reference data with no expiry.';
COMMENT ON TABLE home.service_region_postal_codes IS 'INTERNAL. The current ZIP-code coverage of the service regions (FD-01 statement 6; FIX-HOME-006 D1); a ZIP belongs to at most one region.';
COMMENT ON TABLE home.service_region_coverage_versions IS 'INTERNAL. Every replacement of a service region''s coverage, by version (FIX-HOME-006 D1); append-only: UPDATE, DELETE and TRUNCATE are rejected.';
COMMENT ON TABLE home.communities IS 'INTERNAL. Communities of a service region, with an optional ZIP list attributing a property (FIX-HOME-006 D1); reference data with no expiry.';
COMMENT ON TABLE home.waitlist_entries IS 'CONFIDENTIAL. Out-of-area waitlist entries (FD-01 statement 7; FIX-HOME-006 D10): the internal user id, the ZIP code and the market only; kept while the waitlist consent stands and the account exists; deleted on leave, consent withdrawal or account deletion (FD-14 statement 2); no time-based expiry.';
