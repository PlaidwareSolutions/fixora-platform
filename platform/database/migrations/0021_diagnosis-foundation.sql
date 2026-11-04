-- 0021_diagnosis-foundation.sql (FIX-DIAG-001)
-- owner: diagnosis-ai
--
-- The fifteen entities of Diagnosis & AI in the diagnosis schema (Diagnosis & AI Domain
-- Specification sections 3 to 6, 12 and 18; Data Architecture sections 6 to 10, 16 and 17;
-- Architecture Constitution sections 3 and 23; FIX-DIAG-001 decisions D-1 to D-16). Written only by
-- the domain's repositories through the caller's Transaction. The aggregates are: the diagnostic
-- case (root, versioned) with its intake answers, media assets and transcripts; the AI analysis
-- with its hypotheses and safety findings; the human review (versioned); the results
-- (recommendations, preliminary scopes, the estimate with its versions); and the three version
-- records. State is constrained text; every vocabulary is a named CHECK that a later expand
-- migration widens. No column exists for a technician finding or a final outcome (invariant 1:
-- Service Execution owns them), for a price (OD-W2-06, FD-12), for a media limit (OD-W2-02), for a
-- hazard list or a threshold (OD-W2-04), or for an AI vendor (OD-W2-01): provider_key is an opaque
-- token. user_id, household_id, property_id, equipment_id and reviewer_user_id are bare identifiers
-- of other domains, with no foreign key and no cross-schema name (Data Architecture section 10).
-- Raw media bytes, signed links and credentials are never stored here: media_assets holds the
-- Data Architecture section 17 metadata of an object that lives in private R2.
-- Classification (Data Architecture section 9), also in the column comments: intake answers,
-- transcripts, media metadata, safety findings and reviewer notes are CONFIDENTIAL; the media
-- object itself is RESTRICTED. Recorded history is never rewritten: the version records,
-- estimate versions, preliminary scopes, analyses, hypotheses and safety findings refuse UPDATE,
-- DELETE and TRUNCATE (Data Architecture section 7; invariant 2 keeps the AI-versus-human trace).
-- Those tables hold opaque codes and references, not personal data. The personal data of this
-- schema is in intake_answers, transcripts, human_reviews.reviewer_notes and media_assets, and those
-- stay deletable for the FD-14 privacy workflow (statements 2 and 5; the transcript question that
-- remains is OD-DIAG-001-01). Every CHECK and unique constraint is named so a test can tell which
-- one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

CREATE FUNCTION diagnosis.reject_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never updated: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_update';
END;
$$;

CREATE FUNCTION diagnosis.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Version records (invariant 2; Data Architecture section 7) --------------------------------------

-- provider_key, model_key and version_label are opaque lower-case tokens: no vendor is chosen here.
CREATE TABLE diagnosis.model_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_key text NOT NULL CONSTRAINT model_versions_provider_key_check
    CHECK (provider_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  model_key text NOT NULL CONSTRAINT model_versions_model_key_check
    CHECK (model_key ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  version_label text NOT NULL CONSTRAINT model_versions_version_label_check
    CHECK (version_label ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT model_versions_identity_key UNIQUE (provider_key, model_key, version_label),
  CONSTRAINT model_versions_id_provider_key_key UNIQUE (id, provider_key)
);

-- content_checksum is the SHA-256 (lower-case hex) of the governed prompt or rule content, which
-- lives in governed content, not in a column.
CREATE TABLE diagnosis.prompt_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prompt_key text NOT NULL CONSTRAINT prompt_versions_prompt_key_check
    CHECK (prompt_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  version_number integer NOT NULL CONSTRAINT prompt_versions_version_number_check
    CHECK (version_number >= 1),
  content_checksum text NOT NULL CONSTRAINT prompt_versions_content_checksum_check
    CHECK (content_checksum ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prompt_versions_identity_key UNIQUE (prompt_key, version_number)
);

CREATE TABLE diagnosis.rule_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_key text NOT NULL CONSTRAINT rule_versions_rule_key_check
    CHECK (rule_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  version_number integer NOT NULL CONSTRAINT rule_versions_version_number_check
    CHECK (version_number >= 1),
  content_checksum text NOT NULL CONSTRAINT rule_versions_content_checksum_check
    CHECK (content_checksum ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rule_versions_identity_key UNIQUE (rule_key, version_number)
);

-- Diagnostic case (root, versioned) -------------------------------------------------------------

-- The status values are specification section 5; the moves between them are FIX-DIAG-003's
-- (D-1: SERVICE_REQUESTED, DIY_RESOLVED and ESCALATED are not Wave 2 values). The status has no
-- default: the caller names it. household_id and equipment_id are optional references.
CREATE TABLE diagnosis.diagnostic_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  household_id uuid,
  property_id uuid NOT NULL,
  equipment_id uuid,
  status text NOT NULL CONSTRAINT diagnostic_cases_status_check
    CHECK (status IN (
      'DRAFT', 'SUBMITTED', 'MEDIA_PROCESSING', 'ANALYZING', 'REVIEW_REQUIRED', 'REVIEWING',
      'PRELIMINARY_RESULT_READY', 'CUSTOMER_DECISION', 'CLOSED', 'CANCELLED'
    )),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT diagnostic_cases_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT diagnostic_cases_id_user_id_key UNIQUE (id, user_id)
);

-- Operational queries: the case queue by status and time, and the property and user histories.
CREATE INDEX diagnostic_cases_status_created_at_idx ON diagnosis.diagnostic_cases (status, created_at);
CREATE INDEX diagnostic_cases_property_id_idx ON diagnosis.diagnostic_cases (property_id);
CREATE INDEX diagnostic_cases_user_id_idx ON diagnosis.diagnostic_cases (user_id);

-- One row per (case, operation id) so a retried command finds its earlier run (D-14); the HTTP
-- idempotency store is FIX-API-003's. The rows have no expiry yet: FD-14 statement 8 keeps
-- idempotency keys 30 days, and the retention requirement that sets it must cover this table.
CREATE TABLE diagnosis.case_operations (
  diagnostic_case_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT case_operations_command_check
    CHECK (command ~ '^[A-Z][A-Za-z0-9]{0,63}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (diagnostic_case_id, operation_id)
);

-- question_key is an opaque token (the intake question sets are FIX-HO-004's); the answer is
-- CONFIDENTIAL personal content. One current answer per question, replaced under the case version.
CREATE TABLE diagnosis.intake_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  question_key text NOT NULL CONSTRAINT intake_answers_question_key_check
    CHECK (question_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  answer jsonb NOT NULL CONSTRAINT intake_answers_answer_check
    CHECK (jsonb_typeof(answer) IN ('string', 'number', 'boolean', 'array', 'object')),
  answered_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT intake_answers_question_key UNIQUE (diagnostic_case_id, question_key)
);

-- Media assets: Data Architecture section 17 -----------------------------------------------------

-- asset_id is id. The owner is always this domain's case; the object key is the Data Architecture
-- section 16 prefix of that case and the asset id (FIX-DATA-004 D6), unique. The row is metadata:
-- no bytes, no link. classification is RESTRICTED (Data Architecture section 9). verified_at is
-- null until the server has verified the upload (Constitution section 23). retention_policy,
-- deletion_status and processing_status are this domain's vocabulary (D-13); FIX-DIAG-004 binds
-- retention_policy to the FD-14 statement 5 class. No size, type or count limit is checked
-- (OD-W2-02); size_bytes is only positive.
CREATE TABLE diagnosis.media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_domain text NOT NULL DEFAULT 'diagnosis-ai' CONSTRAINT media_assets_owner_domain_check
    CHECK (owner_domain = 'diagnosis-ai'),
  owner_entity_type text NOT NULL DEFAULT 'DiagnosticCase' CONSTRAINT media_assets_owner_entity_type_check
    CHECK (owner_entity_type = 'DiagnosticCase'),
  owner_entity_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  bucket text NOT NULL CONSTRAINT media_assets_bucket_check
    CHECK (bucket ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'),
  object_key text NOT NULL CONSTRAINT media_assets_object_key_check
    CHECK (object_key = 'diagnostics/' || owner_entity_id::text || '/' ||
      split_part(object_key, '/', 3) || '/' || id::text
      AND split_part(object_key, '/', 3) IN ('original', 'frames', 'audio', 'processed')),
  content_type text NOT NULL CONSTRAINT media_assets_content_type_check
    CHECK (content_type ~ '^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$'),
  size_bytes bigint NOT NULL CONSTRAINT media_assets_size_bytes_check CHECK (size_bytes > 0),
  checksum text CONSTRAINT media_assets_checksum_check
    CHECK (length(checksum) BETWEEN 1 AND 256 AND checksum !~ '[\x00-\x1f\x7f-\x9f]'),
  classification text NOT NULL DEFAULT 'RESTRICTED' CONSTRAINT media_assets_classification_check
    CHECK (classification = 'RESTRICTED'),
  retention_policy text NOT NULL CONSTRAINT media_assets_retention_policy_check
    CHECK (retention_policy IN ('DIAGNOSTIC_RAW_MEDIA', 'DIAGNOSTIC_DERIVED')),
  deletion_status text NOT NULL DEFAULT 'ACTIVE' CONSTRAINT media_assets_deletion_status_check
    CHECK (deletion_status IN ('ACTIVE', 'DELETION_PENDING', 'DELETED')),
  uploaded_by uuid NOT NULL,
  uploaded_at timestamptz,
  verified_at timestamptz,
  processing_status text NOT NULL DEFAULT 'PENDING_UPLOAD' CONSTRAINT media_assets_processing_status_check
    CHECK (processing_status IN (
      'PENDING_UPLOAD', 'UPLOADED', 'PROCESSING', 'PROCESSED', 'REJECTED', 'FAILED'
    )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT media_assets_object_key_key UNIQUE (object_key),
  CONSTRAINT media_assets_id_owner_entity_id_key UNIQUE (id, owner_entity_id),
  -- verification follows the upload
  CONSTRAINT media_assets_verified_after_upload_check
    CHECK (verified_at IS NULL OR uploaded_at IS NOT NULL)
);

CREATE INDEX media_assets_owner_entity_id_idx ON diagnosis.media_assets (owner_entity_id);

-- The identity of the object is fixed once the row exists; only the upload, verification, retention,
-- deletion and processing columns move.
CREATE FUNCTION diagnosis.media_assets_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.owner_domain IS DISTINCT FROM OLD.owner_domain
    OR NEW.owner_entity_type IS DISTINCT FROM OLD.owner_entity_type
    OR NEW.owner_entity_id IS DISTINCT FROM OLD.owner_entity_id
    OR NEW.bucket IS DISTINCT FROM OLD.bucket
    OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.content_type IS DISTINCT FROM OLD.content_type
    OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'diagnosis.media_assets identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'media_assets_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER media_assets_guard_update
  BEFORE UPDATE ON diagnosis.media_assets
  FOR EACH ROW EXECUTE FUNCTION diagnosis.media_assets_guard();

-- Transcript (CONFIDENTIAL personal data) ---------------------------------------------------------

-- Machine transcription (AI_INFERRED, with the model that made it) or a human correction
-- (HUMAN_REVIEWED). A media asset has numbered revisions: the AI original is revision 1 and a
-- human correction is a later revision, so both are kept. The row has a delete path for the
-- privacy workflow (FD-14 statement 2: account deletion deletes the transcript); whether a
-- transcript can ever be an anonymised property fact is OD-DIAG-001-01.
CREATE TABLE diagnosis.transcripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL,
  media_asset_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CONSTRAINT transcripts_revision_check CHECK (revision >= 1),
  transcript_text text NOT NULL CONSTRAINT transcripts_text_check CHECK (length(transcript_text) >= 1),
  source_type text NOT NULL CONSTRAINT transcripts_source_type_check
    CHECK (source_type IN ('AI_INFERRED', 'HUMAN_REVIEWED')),
  model_version_id uuid REFERENCES diagnosis.model_versions (id),
  confidence numeric CONSTRAINT transcripts_confidence_check CHECK (confidence >= 0 AND confidence <= 1),
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transcripts_revision_key UNIQUE (media_asset_id, revision),
  CONSTRAINT transcripts_media_asset_fkey FOREIGN KEY (media_asset_id, diagnostic_case_id)
    REFERENCES diagnosis.media_assets (id, owner_entity_id),
  CONSTRAINT transcripts_ai_model_check
    CHECK (source_type <> 'AI_INFERRED' OR model_version_id IS NOT NULL)
);

CREATE INDEX transcripts_diagnostic_case_id_idx ON diagnosis.transcripts (diagnostic_case_id);

-- AI analysis (invariants 1 and 2) ---------------------------------------------------------------

-- Written once, after the provider result was validated (invariant 4). Every version, the input
-- references and the property-context version are required. outcome is specification section 5.
-- property_context_version is the Home Intelligence property version the analysis read: a plain
-- integer, no reference to that schema. input_references is a non-empty array of {kind, id}.
CREATE TABLE diagnosis.ai_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  provider_key text NOT NULL CONSTRAINT ai_analyses_provider_key_check
    CHECK (provider_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  model_version_id uuid NOT NULL,
  prompt_version_id uuid NOT NULL REFERENCES diagnosis.prompt_versions (id),
  rule_version_id uuid NOT NULL REFERENCES diagnosis.rule_versions (id),
  input_references jsonb NOT NULL CONSTRAINT ai_analyses_input_references_check
    CHECK (jsonb_typeof(input_references) = 'array' AND jsonb_array_length(input_references) >= 1),
  property_context_version integer NOT NULL CONSTRAINT ai_analyses_property_context_version_check
    CHECK (property_context_version >= 1),
  outcome text NOT NULL CONSTRAINT ai_analyses_outcome_check
    CHECK (outcome IN (
      'RESULT_READY', 'MORE_EVIDENCE_REQUIRED', 'HUMAN_REVIEW_REQUIRED', 'SAFETY_ESCALATION',
      'UNSUPPORTED'
    )),
  source_type text NOT NULL DEFAULT 'AI_INFERRED' CONSTRAINT ai_analyses_source_type_check
    CHECK (source_type = 'AI_INFERRED'),
  confidence numeric CONSTRAINT ai_analyses_confidence_check CHECK (confidence >= 0 AND confidence <= 1),
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_analyses_id_case_key UNIQUE (id, diagnostic_case_id),
  -- the analysis's provider is the provider of its model version
  CONSTRAINT ai_analyses_model_provider_fkey FOREIGN KEY (model_version_id, provider_key)
    REFERENCES diagnosis.model_versions (id, provider_key)
);

CREATE INDEX ai_analyses_case_recorded_at_idx ON diagnosis.ai_analyses (diagnostic_case_id, recorded_at);

CREATE TABLE diagnosis.ai_hypotheses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ai_analysis_id uuid NOT NULL REFERENCES diagnosis.ai_analyses (id),
  rank integer NOT NULL CONSTRAINT ai_hypotheses_rank_check CHECK (rank >= 1),
  hypothesis_code text NOT NULL CONSTRAINT ai_hypotheses_code_check
    CHECK (hypothesis_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  source_type text NOT NULL DEFAULT 'AI_INFERRED' CONSTRAINT ai_hypotheses_source_type_check
    CHECK (source_type = 'AI_INFERRED'),
  confidence numeric CONSTRAINT ai_hypotheses_confidence_check CHECK (confidence >= 0 AND confidence <= 1),
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_hypotheses_rank_key UNIQUE (ai_analysis_id, rank)
);

-- CONFIDENTIAL. The finding is the analysis's, or a deterministic safety-policy block of a rule
-- version (invariant 3, SYSTEM_DERIVED). The hazard list is OD-W2-04; finding_code is opaque.
CREATE TABLE diagnosis.safety_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ai_analysis_id uuid NOT NULL REFERENCES diagnosis.ai_analyses (id),
  finding_code text NOT NULL CONSTRAINT safety_findings_code_check
    CHECK (finding_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  source_type text NOT NULL CONSTRAINT safety_findings_source_type_check
    CHECK (source_type IN ('AI_INFERRED', 'SYSTEM_DERIVED')),
  rule_version_id uuid REFERENCES diagnosis.rule_versions (id),
  confidence numeric CONSTRAINT safety_findings_confidence_check CHECK (confidence >= 0 AND confidence <= 1),
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT safety_findings_system_rule_check
    CHECK (source_type <> 'SYSTEM_DERIVED' OR rule_version_id IS NOT NULL)
);

CREATE INDEX ai_hypotheses_analysis_idx ON diagnosis.ai_hypotheses (ai_analysis_id);
CREATE INDEX safety_findings_analysis_idx ON diagnosis.safety_findings (ai_analysis_id);

-- Human review (invariant 1: separate from the analysis; versioned) -------------------------------

-- The states are decision D-9 (proposed amendment A-2); the moves are FIX-DIAG-003's. outcome uses
-- the analysis outcome vocabulary and exists exactly when the review is COMPLETED. reviewer_notes is
-- CONFIDENTIAL. At most one review per case is open at a time.
CREATE TABLE diagnosis.human_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL,
  ai_analysis_id uuid,
  status text NOT NULL CONSTRAINT human_reviews_status_check
    CHECK (status IN ('REQUESTED', 'IN_PROGRESS', 'COMPLETED')),
  reviewer_user_id uuid,
  outcome text CONSTRAINT human_reviews_outcome_check
    CHECK (outcome IN (
      'RESULT_READY', 'MORE_EVIDENCE_REQUIRED', 'HUMAN_REVIEW_REQUIRED', 'SAFETY_ESCALATION',
      'UNSUPPORTED'
    )),
  reviewer_notes text CONSTRAINT human_reviews_notes_check CHECK (length(reviewer_notes) >= 1),
  source_type text NOT NULL DEFAULT 'HUMAN_REVIEWED' CONSTRAINT human_reviews_source_type_check
    CHECK (source_type = 'HUMAN_REVIEWED'),
  requested_at timestamptz NOT NULL,
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT human_reviews_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT human_reviews_id_case_key UNIQUE (id, diagnostic_case_id),
  CONSTRAINT human_reviews_case_fkey FOREIGN KEY (diagnostic_case_id)
    REFERENCES diagnosis.diagnostic_cases (id),
  CONSTRAINT human_reviews_analysis_fkey FOREIGN KEY (ai_analysis_id, diagnostic_case_id)
    REFERENCES diagnosis.ai_analyses (id, diagnostic_case_id),
  CONSTRAINT human_reviews_completed_check CHECK (
    (status = 'COMPLETED') = (outcome IS NOT NULL AND completed_at IS NOT NULL AND reviewer_user_id IS NOT NULL)
    AND (status = 'COMPLETED' OR (outcome IS NULL AND completed_at IS NULL)))
);

CREATE UNIQUE INDEX human_reviews_one_open_key
  ON diagnosis.human_reviews (diagnostic_case_id) WHERE status <> 'COMPLETED';
CREATE INDEX human_reviews_status_requested_at_idx ON diagnosis.human_reviews (status, requested_at);

-- Results ---------------------------------------------------------------------------------------

-- A recommendation derives from an analysis (AI_INFERRED) or from a review (HUMAN_REVIEWED). The
-- vocabulary, DIY included, is OD-W2-04's: recommendation_code is opaque.
CREATE TABLE diagnosis.recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  ai_analysis_id uuid,
  human_review_id uuid,
  recommendation_code text NOT NULL CONSTRAINT recommendations_code_check
    CHECK (recommendation_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  source_type text NOT NULL CONSTRAINT recommendations_source_type_check
    CHECK (source_type IN ('AI_INFERRED', 'HUMAN_REVIEWED')),
  confidence numeric CONSTRAINT recommendations_confidence_check CHECK (confidence >= 0 AND confidence <= 1),
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recommendations_id_case_key UNIQUE (id, diagnostic_case_id),
  CONSTRAINT recommendations_analysis_fkey FOREIGN KEY (ai_analysis_id, diagnostic_case_id)
    REFERENCES diagnosis.ai_analyses (id, diagnostic_case_id),
  CONSTRAINT recommendations_review_fkey FOREIGN KEY (human_review_id, diagnostic_case_id)
    REFERENCES diagnosis.human_reviews (id, diagnostic_case_id),
  CONSTRAINT recommendations_source_check CHECK (
    (source_type = 'AI_INFERRED' AND ai_analysis_id IS NOT NULL AND human_review_id IS NULL)
    OR (source_type = 'HUMAN_REVIEWED' AND human_review_id IS NOT NULL AND ai_analysis_id IS NULL))
);

CREATE INDEX recommendations_case_idx ON diagnosis.recommendations (diagnostic_case_id);

-- Versioned and explicitly non-final until a technician confirms (invariant 5): finality can hold
-- no other value, and the technician's confirmation is Service Execution's record. content is a
-- JSON object whose shape FIX-DIAG-002 defines.
CREATE TABLE diagnosis.preliminary_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  scope_version integer NOT NULL CONSTRAINT preliminary_scopes_scope_version_check CHECK (scope_version >= 1),
  recommendation_id uuid,
  content jsonb NOT NULL CONSTRAINT preliminary_scopes_content_check CHECK (jsonb_typeof(content) = 'object'),
  finality text NOT NULL DEFAULT 'NON_FINAL' CONSTRAINT preliminary_scopes_finality_check
    CHECK (finality = 'NON_FINAL'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT preliminary_scopes_version_key UNIQUE (diagnostic_case_id, scope_version),
  CONSTRAINT preliminary_scopes_id_case_key UNIQUE (id, diagnostic_case_id),
  CONSTRAINT preliminary_scopes_recommendation_fkey FOREIGN KEY (recommendation_id, diagnostic_case_id)
    REFERENCES diagnosis.recommendations (id, diagnostic_case_id)
);

-- One estimate per case; its figures arrive in versions. No price column (OD-W2-06, FD-12).
CREATE TABLE diagnosis.estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnostic_case_id uuid NOT NULL REFERENCES diagnosis.diagnostic_cases (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT estimates_case_key UNIQUE (diagnostic_case_id),
  CONSTRAINT estimates_id_case_key UNIQUE (id, diagnostic_case_id)
);

CREATE TABLE diagnosis.estimate_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estimate_id uuid NOT NULL,
  diagnostic_case_id uuid NOT NULL,
  version_number integer NOT NULL CONSTRAINT estimate_versions_version_number_check CHECK (version_number >= 1),
  preliminary_scope_id uuid,
  content jsonb NOT NULL CONSTRAINT estimate_versions_content_check CHECK (jsonb_typeof(content) = 'object'),
  finality text NOT NULL DEFAULT 'NON_FINAL' CONSTRAINT estimate_versions_finality_check
    CHECK (finality = 'NON_FINAL'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT estimate_versions_version_key UNIQUE (estimate_id, version_number),
  CONSTRAINT estimate_versions_estimate_fkey FOREIGN KEY (estimate_id, diagnostic_case_id)
    REFERENCES diagnosis.estimates (id, diagnostic_case_id),
  CONSTRAINT estimate_versions_scope_fkey FOREIGN KEY (preliminary_scope_id, diagnostic_case_id)
    REFERENCES diagnosis.preliminary_scopes (id, diagnostic_case_id)
);

-- Append-only triggers --------------------------------------------------------------------------

CREATE TRIGGER model_versions_reject_update BEFORE UPDATE ON diagnosis.model_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER model_versions_reject_delete BEFORE DELETE ON diagnosis.model_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER model_versions_reject_truncate BEFORE TRUNCATE ON diagnosis.model_versions
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER prompt_versions_reject_update BEFORE UPDATE ON diagnosis.prompt_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER prompt_versions_reject_delete BEFORE DELETE ON diagnosis.prompt_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER prompt_versions_reject_truncate BEFORE TRUNCATE ON diagnosis.prompt_versions
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER rule_versions_reject_update BEFORE UPDATE ON diagnosis.rule_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER rule_versions_reject_delete BEFORE DELETE ON diagnosis.rule_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER rule_versions_reject_truncate BEFORE TRUNCATE ON diagnosis.rule_versions
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER estimate_versions_reject_update BEFORE UPDATE ON diagnosis.estimate_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER estimate_versions_reject_delete BEFORE DELETE ON diagnosis.estimate_versions
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER estimate_versions_reject_truncate BEFORE TRUNCATE ON diagnosis.estimate_versions
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER preliminary_scopes_reject_update BEFORE UPDATE ON diagnosis.preliminary_scopes
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER preliminary_scopes_reject_delete BEFORE DELETE ON diagnosis.preliminary_scopes
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER preliminary_scopes_reject_truncate BEFORE TRUNCATE ON diagnosis.preliminary_scopes
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER ai_analyses_reject_update BEFORE UPDATE ON diagnosis.ai_analyses
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER ai_analyses_reject_delete BEFORE DELETE ON diagnosis.ai_analyses
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER ai_analyses_reject_truncate BEFORE TRUNCATE ON diagnosis.ai_analyses
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER ai_hypotheses_reject_update BEFORE UPDATE ON diagnosis.ai_hypotheses
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER ai_hypotheses_reject_delete BEFORE DELETE ON diagnosis.ai_hypotheses
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER ai_hypotheses_reject_truncate BEFORE TRUNCATE ON diagnosis.ai_hypotheses
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

CREATE TRIGGER safety_findings_reject_update BEFORE UPDATE ON diagnosis.safety_findings
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER safety_findings_reject_delete BEFORE DELETE ON diagnosis.safety_findings
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER safety_findings_reject_truncate BEFORE TRUNCATE ON diagnosis.safety_findings
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

-- Classification (Data Architecture section 9) --------------------------------------------------

COMMENT ON COLUMN diagnosis.intake_answers.answer IS 'CONFIDENTIAL: homeowner-supplied personal content';
COMMENT ON COLUMN diagnosis.transcripts.transcript_text IS 'CONFIDENTIAL: personal data, never logged';
COMMENT ON TABLE diagnosis.media_assets IS 'CONFIDENTIAL metadata of RESTRICTED private R2 objects; no bytes, no links';
COMMENT ON TABLE diagnosis.safety_findings IS 'CONFIDENTIAL';
COMMENT ON COLUMN diagnosis.human_reviews.reviewer_notes IS 'CONFIDENTIAL';
COMMENT ON COLUMN diagnosis.ai_analyses.property_context_version IS 'The Home Intelligence property version read; a plain integer, no reference';
