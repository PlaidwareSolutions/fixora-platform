-- 0029_supply-foundation.sql (FIX-SUP-001)
-- owner: marketplace-supply
--
-- The fifteen entities of Marketplace Supply in the supply schema (Marketplace Supply Domain
-- Specification sections 3 to 6, 12, 13 and 18; Data Architecture sections 5 to 10, 15 to 17;
-- Architecture Constitution section 3; FIX-SUP-001 decisions D-1 to D-23). Written only by the
-- domain's repositories through the caller's Transaction. The aggregates are: the contractor; the
-- technician with its service profile, skills, equipment expertise, job preferences, minimum
-- tickets, availability, training records and background checks; the credential with its licence or
-- insurance detail and evidence objects; the service zones; and the trade and skill reference data.
-- State is constrained text; every vocabulary is a named CHECK that a later expand migration widens.
-- No column exists for a role, a permission or a membership (ADR-0012 R8: Customer & Identity owns
-- them, OD-W3-07), for an assignment (invariant 5: Fulfillment owns it), for a price or a minimum
-- ticket amount (FD-12, OD-SUP-001-01), for an insurance minimum (OD-W3-03) or for a retention
-- duration (OD-W3-09). Credential, trade, skill, equipment, preference, training and outcome codes
-- are opaque: no list is seeded (OD-W2-03, OD-W3-02, OD-W3-10), and no background-check vendor is
-- chosen (OD-W3-04). user ids and service_region_id are bare identifiers of other domains, with no
-- foreign key and no cross-schema name (Data Architecture section 10). Document bytes, signed links
-- and secrets are never stored here: evidence_objects holds the Data Architecture section 17
-- metadata of an object that lives in private R2. Classification (Data Architecture section 9) is
-- in the column comments. Every CHECK and unique constraint is named so a test can tell which one
-- fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

CREATE FUNCTION supply.reject_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never updated: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_update';
END;
$$;

-- Reference data (opaque codes, no seed) ----------------------------------------------------------

CREATE TABLE supply.trades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_code text NOT NULL CONSTRAINT trades_trade_code_check
    CHECK (trade_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trades_trade_code_key UNIQUE (trade_code)
);

CREATE TABLE supply.skills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_id uuid NOT NULL REFERENCES supply.trades (id),
  skill_code text NOT NULL CONSTRAINT skills_skill_code_check
    CHECK (skill_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT skills_trade_skill_key UNIQUE (trade_id, skill_code)
);

-- Contractor (no status: no source defines one, D-2) ----------------------------------------------

CREATE TABLE supply.contractors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL CONSTRAINT contractors_legal_name_check
    CHECK (length(legal_name) <= 200 AND legal_name ~ '\S' AND legal_name !~ '[\x01-\x1f\x7f-\x9f]'),
  version integer NOT NULL DEFAULT 1 CONSTRAINT contractors_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON COLUMN supply.contractors.legal_name IS 'CONFIDENTIAL: the business name.';

-- Technician (D-3, D-4) ---------------------------------------------------------------------------

-- user_id is null while INVITED, before the invitee has an account. A withdrawn invitation ends in
-- INACTIVE, still without one. An invitee's address belongs to Customer & Identity's invitation.
CREATE TABLE supply.technicians (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES supply.contractors (id),
  user_id uuid,
  status text NOT NULL DEFAULT 'INVITED' CONSTRAINT technicians_status_check
    CHECK (status IN (
      'INVITED', 'PROFILE_STARTED', 'IDENTITY_PENDING', 'DOCUMENTS_PENDING', 'PAYMENT_PENDING',
      'TRAINING_PENDING', 'SANDBOX_TEST', 'REVIEW', 'APPROVED', 'ACTIVE', 'REJECTED', 'SUSPENDED',
      'INACTIVE'
    )),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT technicians_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT technicians_id_contractor_id_key UNIQUE (id, contractor_id),
  CONSTRAINT technicians_user_required_check
    CHECK (user_id IS NOT NULL OR status IN ('INVITED', 'INACTIVE'))
);

CREATE UNIQUE INDEX technicians_contractor_user_key ON supply.technicians (contractor_id, user_id)
  WHERE user_id IS NOT NULL;
CREATE INDEX technicians_contractor_id_idx ON supply.technicians (contractor_id);
CREATE INDEX technicians_user_id_idx ON supply.technicians (user_id);
CREATE INDEX technicians_status_changed_idx ON supply.technicians (status, status_changed_at);

COMMENT ON COLUMN supply.technicians.user_id IS 'CONFIDENTIAL: Customer & Identity user id, by reference.';

-- The approved service profile is an activation condition (business plan section 8.8). Its content
-- is the child tables below.
CREATE TABLE supply.service_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  approved_at timestamptz,
  approved_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_profiles_technician_key UNIQUE (technician_id),
  CONSTRAINT service_profiles_approval_check
    CHECK ((approved_at IS NULL) = (approved_by_user_id IS NULL))
);

CREATE TABLE supply.technician_skills (
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  skill_id uuid NOT NULL REFERENCES supply.skills (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (technician_id, skill_id)
);

CREATE INDEX technician_skills_skill_id_idx ON supply.technician_skills (skill_id);

CREATE TABLE supply.equipment_expertise (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  equipment_code text NOT NULL CONSTRAINT equipment_expertise_equipment_code_check
    CHECK (equipment_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT equipment_expertise_technician_equipment_key UNIQUE (technician_id, equipment_code)
);

CREATE TABLE supply.job_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  preference_code text NOT NULL CONSTRAINT job_preferences_preference_code_check
    CHECK (preference_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_preferences_technician_preference_key UNIQUE (technician_id, preference_code)
);

-- No amount and no currency: FD-12 leaves the minimum ticket open (OD-SUP-001-01). A later expand
-- migration adds the figure; until then a row states only that the technician has one for a trade.
CREATE TABLE supply.minimum_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  trade_id uuid REFERENCES supply.trades (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minimum_tickets_technician_trade_key UNIQUE NULLS NOT DISTINCT (technician_id, trade_id)
);

CREATE INDEX minimum_tickets_trade_id_idx ON supply.minimum_tickets (trade_id);

-- Supply intent only (invariant 5): Fulfillment owns assignment, so no assignment column exists.
CREATE TABLE supply.availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT availability_window_check CHECK (ends_at > starts_at)
);

CREATE INDEX availability_technician_window_idx ON supply.availability (technician_id, starts_at);

-- One recorded result per row (D-9): no state, no report body, no finding, no vendor name.
CREATE TABLE supply.background_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  provider_key text NOT NULL CONSTRAINT background_checks_provider_key_check
    CHECK (provider_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  provider_reference text CONSTRAINT background_checks_provider_reference_check
    CHECK (length(provider_reference) BETWEEN 1 AND 256 AND provider_reference !~ '[\x00-\x1f\x7f-\x9f]'),
  outcome_code text NOT NULL CONSTRAINT background_checks_outcome_code_check
    CHECK (outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX background_checks_technician_idx ON supply.background_checks (technician_id, occurred_at);

CREATE TRIGGER background_checks_no_update
  BEFORE UPDATE ON supply.background_checks
  FOR EACH ROW EXECUTE FUNCTION supply.reject_update();

COMMENT ON TABLE supply.background_checks IS 'RESTRICTED: background-check results (specification section 18).';

CREATE TABLE supply.training_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  technician_id uuid NOT NULL REFERENCES supply.technicians (id),
  training_code text NOT NULL CONSTRAINT training_records_training_code_check
    CHECK (training_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  completed_at timestamptz NOT NULL,
  recorded_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX training_records_technician_idx ON supply.training_records (technician_id, completed_at);

CREATE TRIGGER training_records_no_update
  BEFORE UPDATE ON supply.training_records
  FOR EACH ROW EXECUTE FUNCTION supply.reject_update();

COMMENT ON TABLE supply.training_records IS 'RESTRICTED: training evidence of a person.';

-- Service zones (D-13): a ZIP list is data (FD-01 statement 6) -------------------------------------

CREATE TABLE supply.service_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES supply.contractors (id),
  technician_id uuid,
  trade_id uuid REFERENCES supply.trades (id),
  service_region_id uuid,
  postal_code text CONSTRAINT service_zones_postal_code_check CHECK (postal_code ~ '^[0-9]{5}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_zones_place_check
    CHECK (service_region_id IS NOT NULL OR postal_code IS NOT NULL),
  CONSTRAINT service_zones_technician_fkey FOREIGN KEY (technician_id, contractor_id)
    REFERENCES supply.technicians (id, contractor_id),
  CONSTRAINT service_zones_identity_key
    UNIQUE NULLS NOT DISTINCT (contractor_id, technician_id, trade_id, service_region_id, postal_code)
);

CREATE INDEX service_zones_technician_idx ON supply.service_zones (technician_id);
CREATE INDEX service_zones_postal_code_idx ON supply.service_zones (postal_code);
CREATE INDEX service_zones_service_region_idx ON supply.service_zones (service_region_id);
CREATE INDEX service_zones_trade_id_idx ON supply.service_zones (trade_id);

-- Credential (D-4 to D-6): the one state holder of a licence, an insurance policy or another
-- credential. A credential that has been decided names who decided it; a verified one has an expiry
-- (the machine of specification section 5 ends in EXPIRED; OD-SUP-003-03).

CREATE TABLE supply.credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES supply.contractors (id),
  technician_id uuid,
  kind text NOT NULL CONSTRAINT credentials_kind_check
    CHECK (kind IN ('LICENSE', 'INSURANCE', 'OTHER')),
  credential_code text NOT NULL CONSTRAINT credentials_credential_code_check
    CHECK (credential_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  status text NOT NULL DEFAULT 'SUBMITTED' CONSTRAINT credentials_status_check
    CHECK (status IN ('SUBMITTED', 'VERIFYING', 'VERIFIED', 'REJECTED', 'EXPIRING', 'EXPIRED')),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz NOT NULL,
  issued_at timestamptz,
  expires_at timestamptz,
  decided_at timestamptz,
  decided_by_user_id uuid,
  decision_reason_code text CONSTRAINT credentials_decision_reason_code_check
    CHECK (decision_reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  version integer NOT NULL DEFAULT 1 CONSTRAINT credentials_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT credentials_id_kind_key UNIQUE (id, kind),
  CONSTRAINT credentials_technician_fkey FOREIGN KEY (technician_id, contractor_id)
    REFERENCES supply.technicians (id, contractor_id),
  -- Data Architecture section 16 has a contractor insurance prefix only
  CONSTRAINT credentials_insurance_holder_check CHECK (kind <> 'INSURANCE' OR technician_id IS NULL),
  CONSTRAINT credentials_decision_check
    CHECK ((decided_at IS NULL) = (decided_by_user_id IS NULL)),
  CONSTRAINT credentials_decided_status_check
    CHECK (status IN ('SUBMITTED', 'VERIFYING') OR decided_at IS NOT NULL),
  CONSTRAINT credentials_verified_expiry_check
    CHECK (status NOT IN ('VERIFIED', 'EXPIRING', 'EXPIRED') OR expires_at IS NOT NULL),
  CONSTRAINT credentials_expiry_order_check
    CHECK (issued_at IS NULL OR expires_at IS NULL OR expires_at > issued_at)
);

CREATE INDEX credentials_contractor_id_idx ON supply.credentials (contractor_id);
CREATE INDEX credentials_technician_id_idx ON supply.credentials (technician_id);
CREATE INDEX credentials_status_expires_idx ON supply.credentials (status, expires_at);

-- The holder and the kind are fixed once the row exists: the evidence key and the detail rows are
-- derived from them (Data Architecture section 16), so a change would leave them disagreeing. The
-- code, the submitted time and the dates are fixed too: no operation changes them, and a decision
-- (verified, expiring, expired) rests on the expiry that was submitted (OD-SUP-003-03).
CREATE FUNCTION supply.credentials_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.contractor_id IS DISTINCT FROM OLD.contractor_id
    OR NEW.technician_id IS DISTINCT FROM OLD.technician_id
    OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'supply.credentials holder columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credentials_holder_fixed';
  END IF;
  IF NEW.credential_code IS DISTINCT FROM OLD.credential_code
    OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'supply.credentials code and dates are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'credentials_code_dates_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER credentials_guard_update
  BEFORE UPDATE ON supply.credentials
  FOR EACH ROW EXECUTE FUNCTION supply.credentials_guard();

COMMENT ON TABLE supply.credentials IS 'RESTRICTED: credential state and decisions (specification section 18).';

CREATE TABLE supply.licenses (
  credential_id uuid PRIMARY KEY,
  kind text NOT NULL DEFAULT 'LICENSE' CONSTRAINT licenses_kind_check CHECK (kind = 'LICENSE'),
  license_number text NOT NULL CONSTRAINT licenses_license_number_check
    CHECK (length(license_number) BETWEEN 1 AND 128 AND license_number !~ '[\x00-\x1f\x7f-\x9f]'),
  issuing_authority text NOT NULL CONSTRAINT licenses_issuing_authority_check
    CHECK (length(issuing_authority) <= 200 AND issuing_authority ~ '\S'
      AND issuing_authority !~ '[\x01-\x1f\x7f-\x9f]'),
  -- ISO 3166-2
  jurisdiction text NOT NULL CONSTRAINT licenses_jurisdiction_check
    CHECK (jurisdiction ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  trade_id uuid REFERENCES supply.trades (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT licenses_credential_fkey FOREIGN KEY (credential_id, kind)
    REFERENCES supply.credentials (id, kind)
);

CREATE INDEX licenses_trade_id_idx ON supply.licenses (trade_id);

COMMENT ON COLUMN supply.licenses.license_number IS 'RESTRICTED: never logged.';

-- No coverage amount and no additional-insured column: OD-W3-03.
CREATE TABLE supply.insurance_policies (
  credential_id uuid PRIMARY KEY,
  kind text NOT NULL DEFAULT 'INSURANCE' CONSTRAINT insurance_policies_kind_check
    CHECK (kind = 'INSURANCE'),
  carrier_name text NOT NULL CONSTRAINT insurance_policies_carrier_name_check
    CHECK (length(carrier_name) <= 200 AND carrier_name ~ '\S'
      AND carrier_name !~ '[\x01-\x1f\x7f-\x9f]'),
  policy_number text NOT NULL CONSTRAINT insurance_policies_policy_number_check
    CHECK (length(policy_number) BETWEEN 1 AND 128 AND policy_number !~ '[\x00-\x1f\x7f-\x9f]'),
  effective_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT insurance_policies_credential_fkey FOREIGN KEY (credential_id, kind)
    REFERENCES supply.credentials (id, kind)
);

COMMENT ON COLUMN supply.insurance_policies.policy_number IS 'RESTRICTED: never logged.';

-- Evidence objects (D-7): the section 17 metadata of a private object ------------------------------

CREATE TABLE supply.evidence_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_domain text NOT NULL DEFAULT 'marketplace-supply' CONSTRAINT evidence_objects_owner_domain_check
    CHECK (owner_domain = 'marketplace-supply'),
  owner_entity_type text NOT NULL DEFAULT 'Credential' CONSTRAINT evidence_objects_owner_entity_type_check
    CHECK (owner_entity_type = 'Credential'),
  owner_entity_id uuid NOT NULL REFERENCES supply.credentials (id),
  bucket text NOT NULL CONSTRAINT evidence_objects_bucket_check
    CHECK (bucket ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'),
  object_key text NOT NULL,
  content_type text NOT NULL CONSTRAINT evidence_objects_content_type_check
    CHECK (content_type ~ '^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$'),
  size_bytes bigint NOT NULL CONSTRAINT evidence_objects_size_bytes_check CHECK (size_bytes > 0),
  checksum text CONSTRAINT evidence_objects_checksum_check
    CHECK (length(checksum) BETWEEN 1 AND 256 AND checksum !~ '[\x00-\x1f\x7f-\x9f]'),
  classification text NOT NULL DEFAULT 'RESTRICTED' CONSTRAINT evidence_objects_classification_check
    CHECK (classification = 'RESTRICTED'),
  -- OD-W3-09: one placeholder class, no duration; nothing expires until the founder decides
  retention_policy text NOT NULL DEFAULT 'SUPPLY_RETENTION_UNDECIDED'
    CONSTRAINT evidence_objects_retention_policy_check
    CHECK (retention_policy IN ('SUPPLY_RETENTION_UNDECIDED')),
  deletion_status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT evidence_objects_deletion_status_check
    CHECK (deletion_status IN ('ACTIVE', 'DELETION_PENDING', 'DELETED')),
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz,
  verified_at timestamptz,
  processing_status text NOT NULL DEFAULT 'PENDING_UPLOAD' CONSTRAINT evidence_objects_processing_status_check
    CHECK (processing_status IN ('PENDING_UPLOAD', 'UPLOADED', 'REJECTED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evidence_objects_object_key_key UNIQUE (object_key),
  -- verification follows the upload
  CONSTRAINT evidence_objects_verified_after_upload_check
    CHECK (verified_at IS NULL OR (uploaded_at IS NOT NULL AND verified_at >= uploaded_at)),
  CONSTRAINT evidence_objects_uploaded_status_check
    CHECK (processing_status <> 'UPLOADED' OR uploaded_at IS NOT NULL)
);

CREATE INDEX evidence_objects_owner_entity_id_idx ON supply.evidence_objects (owner_entity_id);

COMMENT ON TABLE supply.evidence_objects IS 'RESTRICTED: metadata of a private credential object (specification section 18).';

-- A CHECK cannot read the credential, so the key is checked here against its holder and kind (Data
-- Architecture section 16). Once the row exists its identity is fixed; only the upload, verification,
-- retention, deletion and processing columns move. What was verified stays as verified, and a
-- deleted object does not come back.
CREATE FUNCTION supply.evidence_objects_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  holder supply.credentials%ROWTYPE;
  expected text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.owner_domain IS DISTINCT FROM OLD.owner_domain
      OR NEW.owner_entity_type IS DISTINCT FROM OLD.owner_entity_type
      OR NEW.owner_entity_id IS DISTINCT FROM OLD.owner_entity_id
      OR NEW.bucket IS DISTINCT FROM OLD.bucket
      OR NEW.object_key IS DISTINCT FROM OLD.object_key
      OR NEW.content_type IS DISTINCT FROM OLD.content_type
      OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'supply.evidence_objects identity columns are fixed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'evidence_objects_identity_fixed';
    END IF;
    IF OLD.verified_at IS NOT NULL AND (
      NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
      OR NEW.checksum IS DISTINCT FROM OLD.checksum
      OR NEW.uploaded_at IS DISTINCT FROM OLD.uploaded_at
      OR NEW.verified_at IS DISTINCT FROM OLD.verified_at) THEN
      RAISE EXCEPTION 'supply.evidence_objects verified columns are fixed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'evidence_objects_verified_fixed';
    END IF;
    IF OLD.deletion_status = 'DELETED' AND NEW.deletion_status <> 'DELETED' THEN
      RAISE EXCEPTION 'supply.evidence_objects deleted objects do not return'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'evidence_objects_deleted_final';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO holder FROM supply.credentials WHERE id = NEW.owner_entity_id;
  IF NOT FOUND THEN
    -- the foreign key refuses the row with its own name
    RETURN NEW;
  END IF;
  IF holder.technician_id IS NOT NULL THEN
    expected := 'technicians/' || holder.technician_id::text || '/credentials/' || NEW.id::text;
  ELSIF holder.kind = 'INSURANCE' THEN
    expected := 'contractors/' || holder.contractor_id::text || '/insurance/' || NEW.id::text;
  ELSE
    expected := 'contractors/' || holder.contractor_id::text || '/credentials/' || NEW.id::text;
  END IF;
  IF NEW.object_key IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'supply.evidence_objects object_key does not match the credential holder'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'evidence_objects_object_key_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER evidence_objects_guard_write
  BEFORE INSERT OR UPDATE ON supply.evidence_objects
  FOR EACH ROW EXECUTE FUNCTION supply.evidence_objects_guard();

-- Idempotency key (D-17): retained 30 days by FD-14 statement 8, registered by FIX-SUP-004 ---------

CREATE TABLE supply.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN ('Contractor', 'Technician', 'Credential')),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON supply.aggregate_operations (recorded_at);
