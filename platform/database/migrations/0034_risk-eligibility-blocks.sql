-- 0034_risk-eligibility-blocks.sql (FIX-RISK-010)
-- owner: trust-risk
--
-- The EligibilityBlock table of the risk schema (Trust & Risk Domain Specification sections 3, 5 and
-- 6; FIX-RISK-010 decisions D-1 to D-5). One row per block: a plain subject reference (a technician
-- or a contractor of Marketplace Supply, no cross-schema foreign key), a closed reason code, the
-- source event and the cause (for a credential expiry the credential id) when a consumer made it, the
-- creation operation id, a closed status (ACTIVE, CLEARED, EXPIRED), the creating actor and, once
-- cleared, the clearing actor, a closed clear reason code, the clear operation id and the instant.
-- A block holds no free text, no credential code and no licence data. No column holds an expiry or a
-- duration: none is decided (D-5), so EXPIRED is a member of the closed set that no statement writes
-- and a block lasts until a person clears it.
-- Idempotency is keyed twice: the creation operation id (a consumer passes the event id) and, while a
-- block is ACTIVE, the subject, reason code and cause together, so the same expiry delivered under a
-- new event id adds nothing; once cleared, a later expiry of the same credential may block again. No
-- row is ever deleted (reject_delete, as on the other risk tables); the content of a row is fixed
-- after insert, the only change is ACTIVE to CLEARED with the clear columns, the version and the
-- update time. Every CHECK and unique constraint is named. Trigger functions name their tables
-- schema-qualified and set no search_path (the runner's empty search_path). Only SQL valid on
-- PostgreSQL 16 and 18.

CREATE TABLE risk.eligibility_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CONSTRAINT eligibility_blocks_subject_type_check
    CHECK (subject_type IN ('technician', 'contractor')),
  subject_id uuid NOT NULL,
  reason_code text NOT NULL CONSTRAINT eligibility_blocks_reason_code_check
    CHECK (reason_code IN ('CREDENTIAL_EXPIRED', 'INSURANCE_EXPIRED', 'MANUAL_STAFF_BLOCK')),
  source_event_id uuid,
  source_event_type text CONSTRAINT eligibility_blocks_source_event_type_check
    CHECK (length(source_event_type) <= 128 AND source_event_type ~ '^fixora\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  cause_id uuid,
  operation_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT eligibility_blocks_status_check
    CHECK (status IN ('ACTIVE', 'CLEARED', 'EXPIRED')),
  created_by_actor_type text NOT NULL CONSTRAINT eligibility_blocks_created_by_actor_type_check
    CHECK (created_by_actor_type IN ('user', 'system')),
  created_by_actor_id uuid NOT NULL,
  clear_reason_code text CONSTRAINT eligibility_blocks_clear_reason_code_check
    CHECK (clear_reason_code IN ('CREDENTIAL_RENEWED', 'ISSUED_IN_ERROR', 'MANUAL_STAFF_CLEAR')),
  clear_operation_id uuid,
  cleared_by_actor_type text CONSTRAINT eligibility_blocks_cleared_by_actor_type_check
    CHECK (cleared_by_actor_type IN ('user', 'system')),
  cleared_by_actor_id uuid,
  cleared_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT eligibility_blocks_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- the source event is an id and a type together or neither
  CONSTRAINT eligibility_blocks_source_event_check
    CHECK ((source_event_id IS NULL) = (source_event_type IS NULL)),
  -- the clear columns are all set exactly when the block is CLEARED
  CONSTRAINT eligibility_blocks_clear_columns_check
    CHECK ((status = 'CLEARED') = (clear_reason_code IS NOT NULL)
      AND (status = 'CLEARED') = (clear_operation_id IS NOT NULL)
      AND (status = 'CLEARED') = (cleared_by_actor_type IS NOT NULL)
      AND (status = 'CLEARED') = (cleared_by_actor_id IS NOT NULL)
      AND (status = 'CLEARED') = (cleared_at IS NOT NULL)),
  CONSTRAINT eligibility_blocks_operation_id_key UNIQUE (operation_id),
  CONSTRAINT eligibility_blocks_clear_operation_id_key UNIQUE (clear_operation_id)
);

-- One ACTIVE block per subject, reason code and cause (the alternative flow): the same expiry
-- delivered under a new event id records nothing. A block with no known cause is not constrained.
CREATE UNIQUE INDEX eligibility_blocks_active_cause_key
  ON risk.eligibility_blocks (subject_type, subject_id, reason_code, cause_id)
  WHERE status = 'ACTIVE' AND cause_id IS NOT NULL;

-- The block query: the ACTIVE blocks of one subject.
CREATE INDEX eligibility_blocks_active_subject_idx
  ON risk.eligibility_blocks (subject_type, subject_id) WHERE status = 'ACTIVE';

-- The staff read: every block of one subject, newest first.
CREATE INDEX eligibility_blocks_subject_idx
  ON risk.eligibility_blocks (subject_type, subject_id, created_at DESC, id);

-- Guards -------------------------------------------------------------------------------------------

-- A block is born ACTIVE: it cannot be inserted CLEARED or EXPIRED, so "EXPIRED has no writer" holds
-- at the database level too (D-5).
CREATE FUNCTION risk.guard_eligibility_block_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'risk.eligibility_blocks: a block is born ACTIVE'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'eligibility_blocks_born_active';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER eligibility_blocks_guard_insert
  BEFORE INSERT ON risk.eligibility_blocks
  FOR EACH ROW EXECUTE FUNCTION risk.guard_eligibility_block_insert();

-- Everything but the clear columns, the status, the version and the update time is fixed once the
-- block exists, and the only status change is ACTIVE to CLEARED: a CLEARED or EXPIRED block never
-- changes again.
CREATE FUNCTION risk.guard_eligibility_block_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.id, NEW.subject_type, NEW.subject_id, NEW.reason_code, NEW.source_event_id,
      NEW.source_event_type, NEW.cause_id, NEW.operation_id, NEW.created_by_actor_type,
      NEW.created_by_actor_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.subject_type, OLD.subject_id, OLD.reason_code, OLD.source_event_id,
      OLD.source_event_type, OLD.cause_id, OLD.operation_id, OLD.created_by_actor_type,
      OLD.created_by_actor_id, OLD.created_at) THEN
    RAISE EXCEPTION 'risk.eligibility_blocks: the content of a block is fixed once recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'eligibility_blocks_immutable';
  END IF;
  IF OLD.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'risk.eligibility_blocks: a block that is not ACTIVE never changes'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'eligibility_blocks_terminal';
  END IF;
  IF NEW.status <> 'CLEARED' THEN
    RAISE EXCEPTION 'risk.eligibility_blocks: the only change of an ACTIVE block is to CLEARED'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'eligibility_blocks_transition';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER eligibility_blocks_guard_update
  BEFORE UPDATE ON risk.eligibility_blocks
  FOR EACH ROW EXECUTE FUNCTION risk.guard_eligibility_block_update();

CREATE TRIGGER eligibility_blocks_reject_delete
  BEFORE DELETE ON risk.eligibility_blocks
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER eligibility_blocks_reject_truncate
  BEFORE TRUNCATE ON risk.eligibility_blocks
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.eligibility_blocks IS 'RESTRICTED. Eligibility blocks (Trust & Risk specification sections 3 and 5): a subject reference (technician or contractor), a closed reason code, the source event and cause, a status (ACTIVE, CLEARED; EXPIRED is never written, no duration is decided), the creating and clearing actors and a closed clear reason code; no free text, no credential code; rows are never deleted.';
