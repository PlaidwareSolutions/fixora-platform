-- 0096_service-exception-records.sql (FIX-SVC-007)
-- owner: service-execution
--
-- Expand only, in the service schema; nothing is dropped or rewritten. Only SQL valid on
-- PostgreSQL 16 and 18. The file number is provisional: the lead renumbers it at merge (a file
-- rename and this header line only; no other statement names the number).
--
-- The two records of OD-W5-02 option B that a person must look at (FIX-SVC-007 plan D-2, D-4,
-- D-10), read by staff through two audited lists:
-- 1. service.needs_person_records: one row per consumer refusal a person must resolve, written by
--    the consumer in its own transaction beside the unchanged audit row (FIX-SVC-004 D-7, D-8): a
--    creation refused for an open work order or an unknown assignment, and an arrival the live
--    appointment no longer shows. The id is derived from the consumer, the event and the subject,
--    so a redelivery adds nothing.
-- 2. service.refused_completions: one row per completion attempt refused because its conditions
--    are not configured (no completion policy version active, an undecided outcome, a deny naming
--    no evidence shortfall, unusable decided values, no policy composed). Written in its own
--    transaction after the refusal (the request transaction rolls back); the id is derived from
--    the actor, the work order and the attempt, so a retried attempt adds nothing.
-- Both hold ids, closed codes and instants only: no personal detail, no text, no object key.
-- Work order, request, assignment, technician, event and decision ids are bare references. The
-- refused completion deliberately has NO foreign key to service.work_orders: it is written on a
-- second connection while the refusing request transaction is still open, and it must commit
-- whatever that transaction holds or does afterwards, never blocking it or blocked by it (plan
-- D-5). Append only and never deleted: both are under a
-- deferred retention class until counsel and the owner name a period (OD-W8-12).

CREATE TABLE service.needs_person_records (
  id uuid PRIMARY KEY,
  kind text NOT NULL CONSTRAINT needs_person_records_kind_check
    CHECK (kind IN ('CREATION_NEEDS_PERSON', 'VISIT_NOT_REACHED')),
  -- the stable code of the refusal (no `reason` column: OD-W5-06, the schema suite's rule)
  error_code text NOT NULL CONSTRAINT needs_person_records_error_code_check
    CHECK (error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  -- Marketplace Fulfillment request and assignment, by reference (the assignment is never answered
  -- to a client: staff reach it through Fulfillment's staff reads of the request)
  service_request_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  -- the work order the record is about; none for a creation that was refused
  work_order_id uuid,
  -- the consumed canonical event, by reference
  source_event_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL CONSTRAINT needs_person_records_recorded_at_check
    CHECK (isfinite(recorded_at)),
  CONSTRAINT needs_person_records_subject_check CHECK (
    (kind = 'CREATION_NEEDS_PERSON' AND work_order_id IS NULL)
    OR (kind = 'VISIT_NOT_REACHED' AND work_order_id IS NOT NULL)
  ),
  CONSTRAINT needs_person_records_work_order_fkey FOREIGN KEY (work_order_id)
    REFERENCES service.work_orders (id)
);

CREATE INDEX needs_person_records_recorded_idx
  ON service.needs_person_records (recorded_at, id);

COMMENT ON TABLE service.needs_person_records IS 'INTERNAL: consumer refusals a person must resolve (OD-W5-02 option B; ids, closed codes and instants only; append only, never deleted).';

CREATE TRIGGER needs_person_records_append_only
  BEFORE UPDATE OR DELETE ON service.needs_person_records
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER needs_person_records_no_truncate
  BEFORE TRUNCATE ON service.needs_person_records
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();

CREATE TABLE service.refused_completions (
  id uuid PRIMARY KEY,
  -- the work order, its request and its technician row, by reference (no key: plan D-5)
  work_order_id uuid NOT NULL,
  service_request_id uuid NOT NULL,
  technician_id uuid NOT NULL,
  work_order_version integer NOT NULL CONSTRAINT refused_completions_work_order_version_check
    CHECK (work_order_version >= 1),
  refusal_code text NOT NULL CONSTRAINT refused_completions_refusal_code_check
    CHECK (refusal_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  basis text NOT NULL CONSTRAINT refused_completions_basis_check
    CHECK (basis IN (
      'POLICY_NOT_COMPOSED',
      'NO_ACTIVE_VERSION',
      'POLICY_OUTCOME_NOT_DECIDED',
      'DENY_WITHOUT_SHORTFALL',
      'CONDITIONS_INVALID'
    )),
  -- the Trust & Risk decision of the completion evidence policy, when one was recorded
  policy_decision_id uuid,
  attempted_at timestamptz NOT NULL CONSTRAINT refused_completions_attempted_at_check
    CHECK (isfinite(attempted_at)),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX refused_completions_recorded_idx
  ON service.refused_completions (recorded_at, id);
CREATE INDEX refused_completions_work_order_idx
  ON service.refused_completions (work_order_id, recorded_at);

COMMENT ON TABLE service.refused_completions IS 'INTERNAL: completion attempts refused because the completion conditions are not configured (OD-W5-02 option B; ids, closed codes and instants only; append only, never deleted).';

CREATE TRIGGER refused_completions_append_only
  BEFORE UPDATE OR DELETE ON service.refused_completions
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER refused_completions_no_truncate
  BEFORE TRUNCATE ON service.refused_completions
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();
