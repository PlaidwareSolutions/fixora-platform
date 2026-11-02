-- 0012_home-fact-lifecycle.sql (FIX-HOME-003)
-- owner: home-intelligence
--
-- The database half of the Property and fact lifecycles of Home Intelligence (FIX-HOME-003
-- decisions D3 to D6, D11 and D14; Home Intelligence specification section 5; Architecture
-- Constitution section 8). Forward only; no backfill, and no row is updated or deleted. It adds the
-- seventh fact status REPORTED, the status of a homeowner's statement (D3); fixes the status a
-- source may assert when a fact is created (D4); allows at most one current fact per subject and
-- attribute, DISPUTED counting as current (D5); records who disputed a fact, append-only (D6); and
-- replaces home.facts_guard() so a stored fact's status moves only to DISPUTED (with its dispute
-- row) or SUPERSEDED, and SUPERSEDED is final; a successor names a superseded fact of the same
-- subject and attribute and is never weaker than a confirmed predecessor; and, checked at commit,
-- each fact moved to SUPERSEDED has exactly one successor naming it and each dispute row's fact
-- has moved to DISPUTED, so no direct write retires a fact without a successor or replaces confirmed
-- truth with an unlinked fact. home.properties_guard() allows only the status
-- changes DRAFT -> ACTIVE, DRAFT -> ARCHIVED and ACTIVE -> ARCHIVED; it checks the status column
-- only, because FD-14 statement 2 needs a deleted account's household reference removable from an
-- archived property too (D14). The domain operations and the repository apply the same tables
-- first; these are the second guard for any write that reaches the database. Every refusal names a
-- constraint. No Wave 1 command has written a fact on Development or Staging, so every constraint is
-- validated; a violating row would stop the pre-deploy, which fails safe. Only SQL valid on
-- PostgreSQL 16 and 18 (UNIQUE ... NULLS NOT DISTINCT is PostgreSQL 15 and later).

-- The seventh status (D3) ------------------------------------------------------------------------

-- The order is the domain's FACT_STATUSES, held equal by the provenance integration suite.
ALTER TABLE home.facts DROP CONSTRAINT facts_status_check;
ALTER TABLE home.facts ADD CONSTRAINT facts_status_check
  CHECK (status IN (
    'EXPECTED_TEMPLATE', 'INFERRED', 'REPORTED', 'HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED',
    'DISPUTED', 'SUPERSEDED'
  ));

ALTER TABLE home.fact_provenance DROP CONSTRAINT fact_provenance_status_check;
ALTER TABLE home.fact_provenance ADD CONSTRAINT fact_provenance_status_check
  CHECK (status IN (
    'EXPECTED_TEMPLATE', 'INFERRED', 'REPORTED', 'HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED',
    'DISPUTED', 'SUPERSEDED'
  ));

-- The status a source asserts at creation (D4) --------------------------------------------------

-- A homeowner's statement is REPORTED; a builder template EXPECTED_TEMPLATE; a document, a
-- manufacturer, a partner, an AI or the platform INFERRED or EXPECTED_TEMPLATE; a review or a
-- technician its own confirmed status. DISPUTED and SUPERSEDED are never asserted. An unknown status
-- or source evaluates to null here, so fact_provenance_status_check and
-- fact_provenance_source_type_check name the refusal.
ALTER TABLE home.fact_provenance ADD CONSTRAINT fact_provenance_initial_status_check
  CHECK (CASE
    WHEN status NOT IN (
      'EXPECTED_TEMPLATE', 'INFERRED', 'REPORTED', 'HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED',
      'DISPUTED', 'SUPERSEDED'
    ) THEN NULL
    WHEN source_type = 'USER_PROVIDED' THEN status = 'REPORTED'
    WHEN source_type = 'BUILDER_TEMPLATE' THEN status = 'EXPECTED_TEMPLATE'
    WHEN source_type IN (
      'DOCUMENT_EXTRACTED', 'MANUFACTURER_DATA', 'PARTNER_DATA', 'AI_INFERRED', 'SYSTEM_DERIVED'
    ) THEN status IN ('INFERRED', 'EXPECTED_TEMPLATE')
    WHEN source_type IN ('HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED') THEN status = source_type
  END);

-- A confirmation is never attributed to a system actor (the requirement's Security/Privacy rule;
-- anonymous is already refused by fact_provenance_created_by_type_check).
ALTER TABLE home.fact_provenance ADD CONSTRAINT fact_provenance_confirmed_actor_check
  CHECK (status NOT IN ('HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED') OR created_by_type = 'user');

-- One current fact per subject and attribute (D5) -----------------------------------------------

-- Current is every status but SUPERSEDED, so a disputed fact stays current until a successor
-- replaces it. The null subject columns compare equal, so a property fact has one current value too.
DROP INDEX home.facts_current_subject_attribute_idx;
CREATE UNIQUE INDEX facts_one_current_key
  ON home.facts (property_id, subject_type, system_id, equipment_id, attribute) NULLS NOT DISTINCT
  WHERE status <> 'SUPERSEDED';

-- The dispute record (D6) -----------------------------------------------------------------------

-- The key a dispute references; implied by the primary key, needed by a composite foreign key.
ALTER TABLE home.facts ADD CONSTRAINT facts_id_property_id_key UNIQUE (id, property_id);

-- A fact has at most one successor, so a lineage never branches (D11). Nulls stay distinct.
ALTER TABLE home.fact_provenance ADD CONSTRAINT fact_provenance_supersedes_fact_id_key
  UNIQUE (supersedes_fact_id);

-- Who disputed a stored fact and when, one row per fact (DISPUTED is entered once). The reason is a
-- key of FIX-HOME-002's vocabulary, never free text; the actor is an internal id (ADR-0012 R3).
CREATE TABLE home.fact_disputes (
  fact_id uuid PRIMARY KEY,
  property_id uuid NOT NULL,
  disputed_by_type text NOT NULL CONSTRAINT fact_disputes_disputed_by_type_check
    CHECK (disputed_by_type IN ('user', 'system')),
  disputed_by_id uuid NOT NULL,
  disputed_at timestamptz NOT NULL,
  reason_code text CONSTRAINT fact_disputes_reason_code_check
    CHECK (length(reason_code) <= 64 AND reason_code ~ '^[a-z][a-z0-9_]*$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  -- a dispute is of a stored fact of the same property
  CONSTRAINT fact_disputes_fact_id_property_id_fkey
    FOREIGN KEY (fact_id, property_id) REFERENCES home.facts (id, property_id)
);

CREATE TRIGGER fact_disputes_reject_update_delete
  BEFORE UPDATE OR DELETE ON home.fact_disputes
  FOR EACH ROW EXECUTE FUNCTION home.reject_append_only_change();

CREATE TRIGGER fact_disputes_reject_truncate
  BEFORE TRUNCATE ON home.fact_disputes
  FOR EACH STATEMENT EXECUTE FUNCTION home.reject_append_only_change();

-- The fact lifecycle (D4, D8, D11) --------------------------------------------------------------

-- The two FIX-HOME-001 refusals first, unchanged, then: an inserted fact's status is the status its
-- provenance asserted; a stored SUPERSEDED status never changes; a stored status changes only to
-- DISPUTED, with its dispute row, or to SUPERSEDED; a superseding fact's predecessor is already
-- SUPERSEDED, has the same subject and attribute, and when it was asserted as confirmed the
-- successor is asserted as confirmed at its rank or above (OD-HOME-003-03's safe default). An
-- unknown status is left to facts_status_check, and a fact without provenance to
-- facts_id_property_id_fkey. Each refusal is a check violation naming its constraint.
CREATE OR REPLACE FUNCTION home.facts_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  source text;
  asserted text;
  predecessor_id uuid;
  predecessor record;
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
  IF NEW.status NOT IN (
    'EXPECTED_TEMPLATE', 'INFERRED', 'REPORTED', 'HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED',
    'DISPUTED', 'SUPERSEDED'
  ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT p.status, p.supersedes_fact_id INTO asserted, predecessor_id
      FROM home.fact_provenance p WHERE p.fact_id = NEW.id AND p.property_id = NEW.property_id;
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    IF NEW.status <> asserted THEN
      RAISE EXCEPTION 'home.facts: a new fact starts at the status its provenance asserts'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_initial_status_check',
          SCHEMA = 'home', TABLE = 'facts';
    END IF;
    IF predecessor_id IS NOT NULL THEN
      SELECT f.status, f.subject_type, f.system_id, f.equipment_id, f.attribute,
          p.status AS asserted
        INTO predecessor
        FROM home.facts f JOIN home.fact_provenance p
          ON p.fact_id = f.id AND p.property_id = f.property_id
        WHERE f.id = predecessor_id AND f.property_id = NEW.property_id;
      IF NOT FOUND OR predecessor.status <> 'SUPERSEDED' OR (
        predecessor.subject_type, predecessor.system_id, predecessor.equipment_id,
        predecessor.attribute
      ) IS DISTINCT FROM (NEW.subject_type, NEW.system_id, NEW.equipment_id, NEW.attribute) THEN
        RAISE EXCEPTION 'home.facts: a successor replaces a superseded fact of the same subject and attribute'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_supersession_check',
            SCHEMA = 'home', TABLE = 'facts';
      END IF;
      IF (predecessor.asserted = 'HUMAN_REVIEWED'
          AND asserted NOT IN ('HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED'))
        OR (predecessor.asserted = 'TECHNICIAN_CONFIRMED' AND asserted <> 'TECHNICIAN_CONFIRMED')
      THEN
        RAISE EXCEPTION 'home.facts: a confirmed fact is superseded only by a confirmation of at least its rank'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_supersession_precedence_check',
            SCHEMA = 'home', TABLE = 'facts';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'SUPERSEDED' THEN
      RAISE EXCEPTION 'home.facts: a superseded fact keeps its status'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_superseded_final_check',
          SCHEMA = 'home', TABLE = 'facts';
    END IF;
    IF NEW.status NOT IN ('DISPUTED', 'SUPERSEDED') THEN
      RAISE EXCEPTION 'home.facts: a stored fact moves only to DISPUTED or SUPERSEDED'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_status_transition_check',
          SCHEMA = 'home', TABLE = 'facts';
    END IF;
    IF NEW.status = 'DISPUTED' AND NOT EXISTS (
      SELECT 1 FROM home.fact_disputes d WHERE d.fact_id = NEW.id AND d.property_id = NEW.property_id
    ) THEN
      RAISE EXCEPTION 'home.facts: a disputed fact needs its dispute record'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_dispute_record_check',
          SCHEMA = 'home', TABLE = 'facts';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Checked at commit (D6, D11) --------------------------------------------------------------------

-- The repository writes a dispute row before the move to DISPUTED, and moves a fact to SUPERSEDED
-- before it inserts the successor (facts_one_current_key cannot be deferred), so these two rules
-- hold only at the end of the transaction: deferred constraint triggers. A fact moved to SUPERSEDED
-- is named by a stored successor's supersedes_fact_id (one at most, by
-- fact_provenance_supersedes_fact_id_key); that successor's insert ran facts_supersession_check and
-- facts_supersession_precedence_check. A dispute row is recorded only for a live fact (at once: never
-- for a SUPERSEDED one), whose status at commit is DISPUTED, or SUPERSEDED when a second save of
-- the same command superseded the disputed fact (D9); a dispute row for a fact that never moved to
-- DISPUTED is refused unless that fact was superseded in the same transaction.
CREATE FUNCTION home.facts_superseded_successor_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM home.fact_provenance p JOIN home.facts s
      ON s.id = p.fact_id AND s.property_id = p.property_id
    WHERE p.supersedes_fact_id = NEW.id AND p.property_id = NEW.property_id
  ) THEN
    RAISE EXCEPTION 'home.facts: a superseded fact needs a successor naming it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'facts_superseded_successor_check',
        SCHEMA = 'home', TABLE = 'facts';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER facts_superseded_successor_check
  AFTER UPDATE OF status ON home.facts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.status = 'SUPERSEDED' AND OLD.status IS DISTINCT FROM 'SUPERSEDED')
  EXECUTE FUNCTION home.facts_superseded_successor_check();

-- TG_ARGV[0] is 'insert' (at once) or 'commit' (deferred). An unknown fact is left to
-- fact_disputes_fact_id_property_id_fkey: its null status passes both tests.
CREATE FUNCTION home.fact_disputes_status_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  fact_status text;
BEGIN
  SELECT f.status INTO fact_status
    FROM home.facts f WHERE f.id = NEW.fact_id AND f.property_id = NEW.property_id;
  IF (TG_ARGV[0] = 'insert' AND fact_status IN ('DISPUTED', 'SUPERSEDED'))
    OR (TG_ARGV[0] = 'commit' AND fact_status NOT IN ('DISPUTED', 'SUPERSEDED'))
  THEN
    RAISE EXCEPTION 'home.fact_disputes: a dispute row records a live fact moved to DISPUTED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'fact_disputes_fact_status_check',
        SCHEMA = 'home', TABLE = 'fact_disputes';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER fact_disputes_fact_status_guard
  AFTER INSERT ON home.fact_disputes
  FOR EACH ROW EXECUTE FUNCTION home.fact_disputes_status_check('insert');

CREATE CONSTRAINT TRIGGER fact_disputes_fact_status_check
  AFTER INSERT ON home.fact_disputes
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION home.fact_disputes_status_check('commit');

-- The Property lifecycle (D1, D2, D14) ----------------------------------------------------------

-- Section 5 with D2's edge: DRAFT -> ACTIVE, DRAFT -> ARCHIVED, ACTIVE -> ARCHIVED; an unchanged
-- status passes. The status column only (D14): what an archived property refuses beyond its status
-- is the repository's rule, and FD-14 statement 2's household-reference removal stays possible.
-- Whether an activated property has an address is the repository's check (D1).
CREATE FUNCTION home.properties_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'DRAFT' AND NEW.status IN ('ACTIVE', 'ARCHIVED'))
    OR (OLD.status = 'ACTIVE' AND NEW.status = 'ARCHIVED')
  ) THEN
    RAISE EXCEPTION 'home.properties: the status change is not a section 5 transition'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'properties_status_transition_check',
        SCHEMA = 'home', TABLE = 'properties';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER properties_guard
  BEFORE UPDATE ON home.properties
  FOR EACH ROW EXECUTE FUNCTION home.properties_guard();

-- Data Architecture section 9 classification ----------------------------------------------------

COMMENT ON TABLE home.fact_disputes IS 'CONFIDENTIAL. Who disputed a stored fact and when, with an optional reason key (FIX-HOME-003 D6); one row per fact; UPDATE, DELETE and TRUNCATE are rejected; stays with the house (FD-14 statements 2 and 6).';
