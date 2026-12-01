-- 0115_intelligence-foundation.sql (FIX-INT-001)
-- owner: intelligence
--
-- The Intelligence Platform records Wave 9 uses and the idempotency key, in the intelligence schema
-- (Intelligence specification sections 3 to 6, 12, 13 and 18; Day-4 sections 7.11, 19.1 and 30.1;
-- Data Architecture sections 5 to 10 and 25; FIX-INT-001 decisions D-1 to D-24). Written only by the
-- domain's repositories through the caller's Transaction. The aggregates are: the event projection
-- with its analytics facts; the metric definition; the metric value with its source events; the
-- experiment with its assignments; and the model evaluation. Every table here is derived or
-- analytical: nothing in it is transactional truth and no other domain reads it to decide anything
-- (invariant 1). The projection and experiment states are constrained text; the legal moves between
-- them are FIX-INT-003's: no state-machine trigger exists here.
--
-- What is deliberately not here (founder round 27, 2026-11-28). No geospatial cell, demand
-- forecast, supply forecast or feature projection table (OD-W9-16 A). No warehouse, vendor or
-- export (OD-W9-12 A: PostgreSQL projections only). No metric target, band, colour or threshold
-- and no metric is seeded (OD-W9-13 A; its placeholder "No metric is defined"). No minimum group
-- size and no suppression flag: whether a count may be shown is decided by the query layer once the
-- owner names the minimum (OD-W9-15; the schema does not encode it). No household, property,
-- postal code, community or location column: a count is per market or service region only
-- (OD-W9-15 placeholder). No media, transcript, free text, contact data or address anywhere
-- (OD-W9-14: structured fields only; Intelligence section 18): every text column is a closed
-- vocabulary or an upper-case code, and no json, jsonb, bytea or array column exists. An experiment
-- cannot be RUNNING (OD-W9-11 A: no live experiment; its placeholder "No experiment can reach
-- RUNNING"): the state is refused by its own named CHECK, which a founder-approved experiment drops
-- by expand migration; an assignment can be written only while its experiment is RUNNING, so none
-- can exist meanwhile. No retention duration (OD-W9-21).
--
-- Invariants in storage. 2: every derived row names the canonical event it came from (an analytics
-- fact its source event; a metric value the source events it counted; a model evaluation the event
-- of each stage; a projection the newest event it applied). 3: a metric definition is an append-only
-- numbered version of a metric key; a value names the version it was computed under. 4: one
-- assignment per experiment version and subject, recorded once. 5: a model evaluation keeps the
-- prediction, the human review, the technician finding and the final outcome in separate columns,
-- each stage written once with its own source event and instant. 6: analytics facts and metric
-- values are deleted only while their projection is REBUILDING, so a rebuild can clear and
-- re-derive them and nothing else can.
--
-- Deletion. Definitions, projections and experiments are never deleted (DELETE and TRUNCATE
-- refused). Metric values are deleted only by a rebuild (above). Facts and metric value sources
-- are pseudonymous (each names a canonical event, which names a person in its producer's records;
-- review M-1): besides a rebuild, the erasure and withdrawal paths delete them by source event
-- through a declared transaction-local setting, keeping the counted values. The two person-linked
-- tables, intelligence.model_evaluations and intelligence.experiment_assignments, admit row DELETE:
-- OD-W9-14 decided (founder round 27) that until counsel answers, a withdrawal of the AI training
-- and evaluation consent deletes the person's existing evaluation records, and OD-W9-21's
-- placeholder has erasure remove person-linked rows; FIX-INT-004 builds both paths (CONSENT_WITHDRAWN
-- and USER_DELETION_DUE, ADR-0017) over the repository deletes that exist here. TRUNCATE stays
-- refused on every table but the idempotency keys. User, case, event, market, region and AI
-- version ids are bare identifiers of other domains with no foreign key and no cross-schema name
-- (Data Architecture section 10). The guards that reason about rows another transaction committed
-- hold only under READ COMMITTED, the platform's isolation level, and refuse any other level by name
-- (`<table>_read_committed`; the FIX-GROW-001 review m-1 lesson). Classification (Data Architecture
-- section 9) is in the table and column comments. Every CHECK and unique constraint is named so a
-- test can tell which one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- A guard that waits on a lock and then reads what another transaction committed is sound only
-- under READ COMMITTED. Any other level is refused by name.
CREATE FUNCTION intelligence.require_read_committed(table_name text) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'intelligence.% is guarded only under READ COMMITTED, not %', table_name,
      current_setting('transaction_isolation')
      USING ERRCODE = 'check_violation', CONSTRAINT = table_name || '_read_committed';
  END IF;
END;
$$;

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION intelligence.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on the roots while OD-W9-21 is open. The test harness drops the
-- schema; it never deletes rows.
CREATE FUNCTION intelligence.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- TRUNCATE is refused on the tables whose rows a named path may delete one by one.
CREATE FUNCTION intelligence.reject_truncate() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is never truncated', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_truncate';
END;
$$;

-- Event projection (BusinessEventProjection; invariants 2 and 6; decision D-5) -------------------

CREATE TABLE intelligence.event_projections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- which projection this is, as a code (no list is seeded: FIX-INT-004 names them)
  projection_key text NOT NULL CONSTRAINT event_projections_projection_key_check
    CHECK (projection_key ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  state text NOT NULL DEFAULT 'PENDING' CONSTRAINT event_projections_state_check
    CHECK (state IN ('PENDING', 'CURRENT', 'STALE', 'REBUILDING')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  -- invariant 2: the newest canonical event applied, by reference, and when it occurred
  last_source_event_id uuid,
  last_source_occurred_at timestamptz CONSTRAINT event_projections_last_source_occurred_at_check
    CHECK (isfinite(last_source_occurred_at)),
  version integer NOT NULL DEFAULT 1 CONSTRAINT event_projections_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_projections_projection_key_key UNIQUE (projection_key),
  CONSTRAINT event_projections_source_check
    CHECK ((last_source_event_id IS NULL) = (last_source_occurred_at IS NULL))
);

CREATE INDEX event_projections_state_changed_idx
  ON intelligence.event_projections (state, state_changed_at);

-- What the projection is is fixed. Its watermark never moves to an earlier instant; it is cleared
-- only on entering REBUILDING, when the derived rows are cleared and re-derived (invariant 6). At an
-- equal instant another event may replace it (review m-5): canonical events of one instant have no
-- order, so refusing that would refuse a projection's legitimate next event; the facts' own key
-- (analytics_facts_source_key), not the watermark, keeps a redelivered event from counting twice.
CREATE FUNCTION intelligence.event_projections_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.projection_key IS DISTINCT FROM OLD.projection_key
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'intelligence.event_projections identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'event_projections_identity_fixed';
  END IF;
  IF OLD.last_source_occurred_at IS NOT NULL
    AND (NEW.last_source_occurred_at IS NULL AND NEW.state <> 'REBUILDING'
      OR NEW.last_source_occurred_at < OLD.last_source_occurred_at) THEN
    RAISE EXCEPTION 'intelligence.event_projections the watermark never moves to an earlier instant'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'event_projections_watermark_backwards';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER event_projections_guard_update
  BEFORE UPDATE ON intelligence.event_projections
  FOR EACH ROW EXECUTE FUNCTION intelligence.event_projections_guard();

COMMENT ON TABLE intelligence.event_projections IS 'INTERNAL: a projection of canonical events, its state and the newest source event it applied (rebuildable; never transactional truth).';
COMMENT ON COLUMN intelligence.event_projections.last_source_event_id IS 'INTERNAL: the newest canonical event applied, by reference (no foreign key).';

-- The erasure path by source event (FIX-INT-001 review M-1; decision D-15). A fact and a metric
-- value source name a canonical event, and that event names a person in its producer's records, so
-- these rows are pseudonymous: the erasure and withdrawal paths (FIX-INT-004) delete them by source
-- event at any projection state. The schema cannot tell that path from another caller, so the
-- path declares itself: the repository's deleteBySourceEvents sets this transaction-local setting
-- to 'on' for its one DELETE statement and back to 'off' straight after it. Only the domain's
-- repositories write this schema (decision D-19).
CREATE FUNCTION intelligence.erasing_by_source_event() RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT coalesce(current_setting('intelligence.erasure_by_source_event', true), '') = 'on'
$$;

-- The derived rows of a projection are deleted only while it is REBUILDING (invariant 6), or, for a
-- fact, by the erasure path above. The projection row is locked FOR SHARE first, so a delete racing
-- a move out of REBUILDING waits and then sees the move.
CREATE FUNCTION intelligence.projection_rows_delete_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'analytics_facts' AND intelligence.erasing_by_source_event() THEN
    RETURN OLD;
  END IF;
  PERFORM intelligence.require_read_committed(TG_TABLE_NAME);
  IF NOT EXISTS (
    SELECT 1 FROM intelligence.event_projections
    WHERE id = OLD.event_projection_id AND state = 'REBUILDING' FOR SHARE
  ) THEN
    RAISE EXCEPTION '%.% rows are deleted only while their projection is REBUILDING',
      TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_not_rebuilding';
  END IF;
  RETURN OLD;
END;
$$;

-- Analytics fact (AnalyticsFact; invariant 2; OD-W9-15; decision D-6) ---------------------------

CREATE TABLE intelligence.analytics_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_projection_id uuid NOT NULL CONSTRAINT analytics_facts_event_projection_id_fkey
    REFERENCES intelligence.event_projections (id),
  -- what the fact records, as a code (FIX-INT-004 names the fact types of its projections)
  fact_type text NOT NULL CONSTRAINT analytics_facts_fact_type_check
    CHECK (fact_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- invariant 2: the canonical event the fact was derived from, by reference, and its type
  source_event_id uuid NOT NULL,
  source_event_type text NOT NULL CONSTRAINT analytics_facts_source_event_type_check
    CHECK (source_event_type ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  occurred_at timestamptz NOT NULL CONSTRAINT analytics_facts_occurred_at_check
    CHECK (isfinite(occurred_at)),
  -- OD-W9-15 placeholder: a count is per market or service region only, never finer; by reference
  market_id uuid,
  service_region_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- one fact of a type per source event per projection: a redelivered event records nothing new
  CONSTRAINT analytics_facts_source_key UNIQUE (event_projection_id, fact_type, source_event_id)
);

CREATE INDEX analytics_facts_type_occurred_idx
  ON intelligence.analytics_facts (event_projection_id, fact_type, occurred_at);
CREATE INDEX analytics_facts_source_event_idx ON intelligence.analytics_facts (source_event_id);

CREATE TRIGGER analytics_facts_no_update
  BEFORE UPDATE ON intelligence.analytics_facts
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_append_only_change();
CREATE TRIGGER analytics_facts_guard_delete
  BEFORE DELETE ON intelligence.analytics_facts
  FOR EACH ROW EXECUTE FUNCTION intelligence.projection_rows_delete_guard();
CREATE TRIGGER analytics_facts_no_truncate
  BEFORE TRUNCATE ON intelligence.analytics_facts
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_truncate();

COMMENT ON TABLE intelligence.analytics_facts IS 'CONFIDENTIAL: one derived fact per canonical event per projection: a type, the source event by reference, when it occurred and the market or service region. Pseudonymous: no person column, but the source event names a person in its producer''s records; deleted by source event on erasure or withdrawal (FIX-INT-004; review M-1).';
COMMENT ON COLUMN intelligence.analytics_facts.source_event_id IS 'CONFIDENTIAL: the canonical event the fact was derived from, by reference (no foreign key); pseudonymous; never logged.';

-- Metric definition (MetricDefinition; invariant 3; OD-W9-13 A; decision D-7) --------------------

CREATE TABLE intelligence.metric_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the metric, as a code; its computation is code keyed by (metric_key, definition_version)
  metric_key text NOT NULL CONSTRAINT metric_definitions_metric_key_check
    CHECK (metric_key ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- invariant 3: a changed meaning is a new version, never an edit
  definition_version integer NOT NULL CONSTRAINT metric_definitions_definition_version_check
    CHECK (definition_version >= 1),
  -- the shape of a value: a count, or a ratio of two counts
  value_kind text NOT NULL CONSTRAINT metric_definitions_value_kind_check
    CHECK (value_kind IN ('COUNT', 'RATIO')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metric_definitions_version_key UNIQUE (metric_key, definition_version)
);

-- A version follows the one before it: version n of a key needs version n - 1 of the same key.
CREATE FUNCTION intelligence.metric_definitions_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.definition_version > 1 AND NOT EXISTS (
    SELECT 1 FROM intelligence.metric_definitions
    WHERE metric_key = NEW.metric_key AND definition_version = NEW.definition_version - 1
  ) THEN
    RAISE EXCEPTION 'intelligence.metric_definitions a version follows the one before it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'metric_definitions_version_gap';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER metric_definitions_guard_insert
  BEFORE INSERT ON intelligence.metric_definitions
  FOR EACH ROW EXECUTE FUNCTION intelligence.metric_definitions_guard();

COMMENT ON TABLE intelligence.metric_definitions IS 'INTERNAL: a numbered version of a metric: its key and value kind; no target, band, colour or threshold (OD-W9-13 A; append only).';

-- Metric value (MetricValue; invariants 2, 3 and 6; OD-W9-15; decision D-8) ----------------------

CREATE TABLE intelligence.metric_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- invariant 3: the exact version the value was computed under
  metric_definition_id uuid NOT NULL CONSTRAINT metric_values_metric_definition_id_fkey
    REFERENCES intelligence.metric_definitions (id),
  -- invariant 6: the projection whose facts it was computed from; cleared with it on a rebuild
  event_projection_id uuid NOT NULL CONSTRAINT metric_values_event_projection_id_fkey
    REFERENCES intelligence.event_projections (id),
  period_start timestamptz NOT NULL CONSTRAINT metric_values_period_start_check
    CHECK (isfinite(period_start)),
  period_end timestamptz NOT NULL CONSTRAINT metric_values_period_end_check
    CHECK (isfinite(period_end)),
  -- OD-W9-15 placeholder: per market or service region only; both absent is the whole platform
  market_id uuid,
  service_region_id uuid,
  -- a count, or a ratio of two counts: no rate, money or score is stored as a fraction
  numerator integer NOT NULL CONSTRAINT metric_values_numerator_check CHECK (numerator >= 0),
  denominator integer CONSTRAINT metric_values_denominator_check CHECK (denominator >= 1),
  computed_at timestamptz NOT NULL CONSTRAINT metric_values_computed_at_check
    CHECK (isfinite(computed_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT metric_values_period_check CHECK (period_end > period_start),
  -- one value per version, period and place: a recomputation after a rebuild writes it again
  CONSTRAINT metric_values_period_key UNIQUE NULLS NOT DISTINCT
    (metric_definition_id, period_start, period_end, market_id, service_region_id)
);

CREATE INDEX metric_values_projection_idx ON intelligence.metric_values (event_projection_id);
CREATE INDEX metric_values_definition_period_idx
  ON intelligence.metric_values (metric_definition_id, period_start);

-- A ratio has a denominator and a count has none, as the definition says.
CREATE FUNCTION intelligence.metric_values_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM intelligence.metric_definitions
    WHERE id = NEW.metric_definition_id
      AND (value_kind = 'RATIO') = (NEW.denominator IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'intelligence.metric_values the value does not have its definition''s kind'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'metric_values_kind_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER metric_values_guard_insert
  BEFORE INSERT ON intelligence.metric_values
  FOR EACH ROW EXECUTE FUNCTION intelligence.metric_values_guard();
CREATE TRIGGER metric_values_no_update
  BEFORE UPDATE ON intelligence.metric_values
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_append_only_change();
CREATE TRIGGER metric_values_guard_delete
  BEFORE DELETE ON intelligence.metric_values
  FOR EACH ROW EXECUTE FUNCTION intelligence.projection_rows_delete_guard();
CREATE TRIGGER metric_values_no_truncate
  BEFORE TRUNCATE ON intelligence.metric_values
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_truncate();

COMMENT ON TABLE intelligence.metric_values IS 'INTERNAL: a metric value for one definition version, period and market or service region: a count or a ratio of counts; no minimum group size is stored (OD-W9-15).';

-- Metric value sources (invariant 2; decision D-8) -----------------------------------------------

CREATE TABLE intelligence.metric_value_sources (
  metric_value_id uuid NOT NULL CONSTRAINT metric_value_sources_metric_value_id_fkey
    REFERENCES intelligence.metric_values (id) ON DELETE CASCADE,
  -- a canonical event the value counted, by reference (no foreign key)
  source_event_id uuid NOT NULL,
  CONSTRAINT metric_value_sources_pkey PRIMARY KEY (metric_value_id, source_event_id)
);

CREATE INDEX metric_value_sources_source_event_idx
  ON intelligence.metric_value_sources (source_event_id);

-- A source is added only in the transaction that inserted its value, or while the value's
-- projection is REBUILDING (review m-1): a committed value's evidence does not grow afterwards. The
-- same-transaction test compares the value row's xmin with this transaction's id, so a caller that
-- inserts the value and its sources inside a savepoint is refused (fails closed; the repository
-- writes both in one call with no savepoint).
CREATE FUNCTION intelligence.metric_value_sources_insert_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM intelligence.metric_values
    WHERE id = NEW.metric_value_id AND xmin = pg_current_xact_id()::xid
  ) THEN
    RETURN NEW;
  END IF;
  PERFORM intelligence.require_read_committed(TG_TABLE_NAME);
  IF NOT EXISTS (
    SELECT 1 FROM intelligence.event_projections p
    JOIN intelligence.metric_values v ON v.event_projection_id = p.id
    WHERE v.id = NEW.metric_value_id AND p.state = 'REBUILDING' FOR SHARE OF p
  ) THEN
    RAISE EXCEPTION 'intelligence.metric_value_sources a committed value gains no source'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'metric_value_sources_value_closed';
  END IF;
  RETURN NEW;
END;
$$;

-- A source is deleted with its value (the cascade of a rebuild's value delete), or by the erasure
-- path by source event (review M-1), which keeps the value: a de-identified count.
CREATE FUNCTION intelligence.metric_value_sources_delete_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF intelligence.erasing_by_source_event() THEN
    RETURN OLD;
  END IF;
  IF EXISTS (SELECT 1 FROM intelligence.metric_values WHERE id = OLD.metric_value_id) THEN
    RAISE EXCEPTION 'intelligence.metric_value_sources a source is deleted only with its value'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'metric_value_sources_value_present';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER metric_value_sources_guard_insert
  BEFORE INSERT ON intelligence.metric_value_sources
  FOR EACH ROW EXECUTE FUNCTION intelligence.metric_value_sources_insert_guard();
CREATE TRIGGER metric_value_sources_no_update
  BEFORE UPDATE ON intelligence.metric_value_sources
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_append_only_change();
CREATE TRIGGER metric_value_sources_guard_delete
  BEFORE DELETE ON intelligence.metric_value_sources
  FOR EACH ROW EXECUTE FUNCTION intelligence.metric_value_sources_delete_guard();
CREATE TRIGGER metric_value_sources_no_truncate
  BEFORE TRUNCATE ON intelligence.metric_value_sources
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_truncate();

COMMENT ON TABLE intelligence.metric_value_sources IS 'CONFIDENTIAL: the canonical events a metric value counted, by reference (invariant 2). Pseudonymous: each event names a person in its producer''s records; deleted with the value, or by source event on erasure or withdrawal, which keeps the value (FIX-INT-004; review M-1).';
COMMENT ON COLUMN intelligence.metric_value_sources.source_event_id IS 'CONFIDENTIAL: a canonical event the value counted, by reference (no foreign key); pseudonymous; never logged.';

-- Experiment (Experiment; invariant 4; OD-W9-11 A; decision D-9) --------------------------------

CREATE TABLE intelligence.experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_key text NOT NULL CONSTRAINT experiments_experiment_key_check
    CHECK (experiment_key ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- invariant 4: assignment is deterministic for a subject and this version
  experiment_version integer NOT NULL CONSTRAINT experiments_experiment_version_check
    CHECK (experiment_version >= 1),
  state text NOT NULL DEFAULT 'DRAFT' CONSTRAINT experiments_state_check
    CHECK (state IN ('DRAFT', 'RUNNING', 'PAUSED', 'COMPLETED')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT experiments_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT experiments_key_version_key UNIQUE (experiment_key, experiment_version),
  -- OD-W9-11 A (founder round 27): no experiment runs on real people; each live experiment needs
  -- the founder's approval, and an expand migration drops this constraint when one is approved
  CONSTRAINT experiments_running_gated_check CHECK (state <> 'RUNNING')
);

CREATE INDEX experiments_state_changed_idx ON intelligence.experiments (state, state_changed_at);

CREATE FUNCTION intelligence.experiments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.experiment_key IS DISTINCT FROM OLD.experiment_key
    OR NEW.experiment_version IS DISTINCT FROM OLD.experiment_version
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'intelligence.experiments identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'experiments_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER experiments_guard_update
  BEFORE UPDATE ON intelligence.experiments
  FOR EACH ROW EXECUTE FUNCTION intelligence.experiments_guard();

COMMENT ON TABLE intelligence.experiments IS 'INTERNAL: a numbered version of an experiment and its state; it cannot be RUNNING until the founder approves a live experiment (OD-W9-11 A).';

-- Experiment assignment (ExperimentAssignment; invariant 4; decision D-10) ----------------------

CREATE TABLE intelligence.experiment_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL CONSTRAINT experiment_assignments_experiment_id_fkey
    REFERENCES intelligence.experiments (id),
  -- the subject: a Customer & Identity user, by reference
  subject_user_id uuid NOT NULL,
  -- the variant, as a code (which variants an experiment offers is lead item G-INT-001-2)
  variant_code text NOT NULL CONSTRAINT experiment_assignments_variant_code_check
    CHECK (variant_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  -- invariant 4: one assignment per subject per experiment version, recorded once
  CONSTRAINT experiment_assignments_subject_key UNIQUE (experiment_id, subject_user_id)
);

CREATE INDEX experiment_assignments_subject_idx
  ON intelligence.experiment_assignments (subject_user_id);

-- A subject is assigned only while the experiment is RUNNING (so, under OD-W9-11 A, never). The
-- experiment row is locked FOR SHARE first: a move out of RUNNING holds it, so an assignment
-- racing it waits and then sees the new state.
CREATE FUNCTION intelligence.experiment_assignments_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM intelligence.require_read_committed(TG_TABLE_NAME);
  IF NOT EXISTS (
    SELECT 1 FROM intelligence.experiments
    WHERE id = NEW.experiment_id AND state = 'RUNNING' FOR SHARE
  ) THEN
    RAISE EXCEPTION 'intelligence.experiment_assignments the experiment is not running'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'experiment_assignments_not_running';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER experiment_assignments_guard_insert
  BEFORE INSERT ON intelligence.experiment_assignments
  FOR EACH ROW EXECUTE FUNCTION intelligence.experiment_assignments_guard();
-- recorded once: never changed; deleted only by the erasure path (OD-W9-21; FIX-INT-004)
CREATE TRIGGER experiment_assignments_no_update
  BEFORE UPDATE ON intelligence.experiment_assignments
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_append_only_change();
CREATE TRIGGER experiment_assignments_no_truncate
  BEFORE TRUNCATE ON intelligence.experiment_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_truncate();

COMMENT ON TABLE intelligence.experiment_assignments IS 'CONFIDENTIAL: the variant one person was assigned in one experiment version, by reference; deleted by the FIX-INT-004 erasure path.';
COMMENT ON COLUMN intelligence.experiment_assignments.subject_user_id IS 'CONFIDENTIAL: the Customer & Identity user, by reference (no foreign key); erased by the FIX-INT-004 participant; never logged.';

-- Model evaluation (ModelEvaluation; invariant 5; OD-W9-14; decision D-11) ----------------------

CREATE TABLE intelligence.model_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the Diagnosis & AI case evaluated and its consenting homeowner, both by reference
  diagnostic_case_id uuid NOT NULL,
  subject_user_id uuid NOT NULL,
  -- OD-W9-14 placeholder: consent is checked at evaluation time; the instant of that live read
  consent_checked_at timestamptz NOT NULL CONSTRAINT model_evaluations_consent_checked_at_check
    CHECK (isfinite(consent_checked_at)),
  -- stage 1, the AI prediction (Day-4 section 19.1): structured fields only
  prediction_outcome text NOT NULL CONSTRAINT model_evaluations_prediction_outcome_check
    CHECK (prediction_outcome ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  prediction_classification text CONSTRAINT model_evaluations_prediction_classification_check
    CHECK (prediction_classification ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- four decimal places, which a JavaScript number carries exactly (review m-2)
  prediction_confidence numeric(5, 4) CONSTRAINT model_evaluations_prediction_confidence_check
    CHECK (prediction_confidence >= 0 AND prediction_confidence <= 1),
  -- the AI versions of the prediction, by reference (Diagnosis & AI's; FIX-INT-004 sources them)
  model_version_id uuid,
  prompt_version_id uuid,
  rule_version_id uuid,
  prediction_source_event_id uuid NOT NULL,
  predicted_at timestamptz NOT NULL CONSTRAINT model_evaluations_predicted_at_check
    CHECK (isfinite(predicted_at)),
  -- stage 2, the human review
  review_outcome text CONSTRAINT model_evaluations_review_outcome_check
    CHECK (review_outcome ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  review_source_event_id uuid,
  reviewed_at timestamptz CONSTRAINT model_evaluations_reviewed_at_check
    CHECK (isfinite(reviewed_at)),
  -- stage 3, the technician's confirmation
  technician_finding_code text CONSTRAINT model_evaluations_technician_finding_code_check
    CHECK (technician_finding_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  technician_source_event_id uuid,
  technician_observed_at timestamptz CONSTRAINT model_evaluations_technician_observed_at_check
    CHECK (isfinite(technician_observed_at)),
  -- stage 4, the final outcome
  final_outcome_code text CONSTRAINT model_evaluations_final_outcome_code_check
    CHECK (final_outcome_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  outcome_source_event_id uuid,
  outcome_recorded_at timestamptz CONSTRAINT model_evaluations_outcome_recorded_at_check
    CHECK (isfinite(outcome_recorded_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- one evaluation per prediction: a redelivered prediction records nothing new
  CONSTRAINT model_evaluations_prediction_key UNIQUE (prediction_source_event_id),
  -- invariant 2: each later stage is present whole, with its source event and instant, or absent
  CONSTRAINT model_evaluations_review_stage_check
    CHECK (num_nulls(review_outcome, review_source_event_id, reviewed_at) IN (0, 3)),
  CONSTRAINT model_evaluations_technician_stage_check
    CHECK (num_nulls(technician_finding_code, technician_source_event_id, technician_observed_at)
      IN (0, 3)),
  CONSTRAINT model_evaluations_outcome_stage_check
    CHECK (num_nulls(final_outcome_code, outcome_source_event_id, outcome_recorded_at) IN (0, 3)),
  -- review m-2: each stage comes from its own canonical event, so one event cannot fill two stages
  CONSTRAINT model_evaluations_stage_events_distinct_check
    CHECK (prediction_source_event_id <> review_source_event_id
      AND prediction_source_event_id <> technician_source_event_id
      AND prediction_source_event_id <> outcome_source_event_id
      AND review_source_event_id <> technician_source_event_id
      AND review_source_event_id <> outcome_source_event_id
      AND technician_source_event_id <> outcome_source_event_id),
  -- review m-2: no later stage happened before the prediction it judges
  CONSTRAINT model_evaluations_stage_order_check
    CHECK (reviewed_at >= predicted_at
      AND technician_observed_at >= predicted_at
      AND outcome_recorded_at >= predicted_at)
);

CREATE INDEX model_evaluations_case_idx ON intelligence.model_evaluations (diagnostic_case_id);
CREATE INDEX model_evaluations_subject_idx ON intelligence.model_evaluations (subject_user_id);
CREATE INDEX model_evaluations_predicted_idx ON intelligence.model_evaluations (predicted_at);

-- Invariant 5: the case, the person, the consent-read instant and the prediction are fixed; each
-- later stage is written once and never changed or cleared, so no stage overwrites another.
CREATE FUNCTION intelligence.model_evaluations_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.diagnostic_case_id IS DISTINCT FROM OLD.diagnostic_case_id
    OR NEW.subject_user_id IS DISTINCT FROM OLD.subject_user_id
    OR NEW.consent_checked_at IS DISTINCT FROM OLD.consent_checked_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'intelligence.model_evaluations identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'model_evaluations_identity_fixed';
  END IF;
  IF NEW.prediction_outcome IS DISTINCT FROM OLD.prediction_outcome
    OR NEW.prediction_classification IS DISTINCT FROM OLD.prediction_classification
    OR NEW.prediction_confidence IS DISTINCT FROM OLD.prediction_confidence
    OR NEW.model_version_id IS DISTINCT FROM OLD.model_version_id
    OR NEW.prompt_version_id IS DISTINCT FROM OLD.prompt_version_id
    OR NEW.rule_version_id IS DISTINCT FROM OLD.rule_version_id
    OR NEW.prediction_source_event_id IS DISTINCT FROM OLD.prediction_source_event_id
    OR NEW.predicted_at IS DISTINCT FROM OLD.predicted_at
    OR (OLD.review_outcome IS NOT NULL AND (
      NEW.review_outcome IS DISTINCT FROM OLD.review_outcome
      OR NEW.review_source_event_id IS DISTINCT FROM OLD.review_source_event_id
      OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at))
    OR (OLD.technician_finding_code IS NOT NULL AND (
      NEW.technician_finding_code IS DISTINCT FROM OLD.technician_finding_code
      OR NEW.technician_source_event_id IS DISTINCT FROM OLD.technician_source_event_id
      OR NEW.technician_observed_at IS DISTINCT FROM OLD.technician_observed_at))
    OR (OLD.final_outcome_code IS NOT NULL AND (
      NEW.final_outcome_code IS DISTINCT FROM OLD.final_outcome_code
      OR NEW.outcome_source_event_id IS DISTINCT FROM OLD.outcome_source_event_id
      OR NEW.outcome_recorded_at IS DISTINCT FROM OLD.outcome_recorded_at)) THEN
    RAISE EXCEPTION 'intelligence.model_evaluations a recorded stage is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'model_evaluations_stage_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER model_evaluations_guard_update
  BEFORE UPDATE ON intelligence.model_evaluations
  FOR EACH ROW EXECUTE FUNCTION intelligence.model_evaluations_guard();
-- row DELETE is admitted: a consent withdrawal (OD-W9-14) and erasure (OD-W9-21) delete the
-- person's records through FIX-INT-004; TRUNCATE is not
CREATE TRIGGER model_evaluations_no_truncate
  BEFORE TRUNCATE ON intelligence.model_evaluations
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_truncate();

COMMENT ON TABLE intelligence.model_evaluations IS 'CONFIDENTIAL: one AI prediction of a consenting homeowner''s case compared, stage by stage, with the human review, the technician finding and the final outcome: codes, a confidence and event references only (no media, transcript or free text; OD-W9-14).';
COMMENT ON COLUMN intelligence.model_evaluations.subject_user_id IS 'CONFIDENTIAL: the consenting homeowner, a Customer & Identity user by reference (no foreign key); their rows are deleted on withdrawal or erasure (FIX-INT-004); never logged.';
COMMENT ON COLUMN intelligence.model_evaluations.diagnostic_case_id IS 'CONFIDENTIAL: the Diagnosis & AI case, by reference (no foreign key); never logged.';

-- No-delete guards on the roots (decision D-15) --------------------------------------------------

CREATE TRIGGER event_projections_no_delete
  BEFORE DELETE ON intelligence.event_projections
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_delete();
CREATE TRIGGER event_projections_no_truncate
  BEFORE TRUNCATE ON intelligence.event_projections
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_delete();

CREATE TRIGGER metric_definitions_append_only
  BEFORE UPDATE OR DELETE ON intelligence.metric_definitions
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_append_only_change();
CREATE TRIGGER metric_definitions_no_truncate
  BEFORE TRUNCATE ON intelligence.metric_definitions
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_append_only_change();

CREATE TRIGGER experiments_no_delete
  BEFORE DELETE ON intelligence.experiments
  FOR EACH ROW EXECUTE FUNCTION intelligence.reject_delete();
CREATE TRIGGER experiments_no_truncate
  BEFORE TRUNCATE ON intelligence.experiments
  FOR EACH STATEMENT EXECUTE FUNCTION intelligence.reject_delete();

-- Idempotency key (D-13): 30 days by FD-14 statement 8; its class is activated by FIX-INT-002 -----

CREATE TABLE intelligence.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN (
      'EventProjection', 'MetricDefinition', 'MetricValue', 'Experiment', 'ModelEvaluation'
    )),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON intelligence.aggregate_operations (recorded_at);

COMMENT ON TABLE intelligence.aggregate_operations IS 'INTERNAL: stored idempotency keys of the Intelligence commands (aggregate, operation id, command name); kept 30 days after recorded_at once FIX-INT-002 activates the class (FD-14 statement 8).';
