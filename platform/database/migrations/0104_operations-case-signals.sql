-- 0104_operations-case-signals.sql (FIX-OPS-004 Part A1)
-- owner: operations
--
-- The "one case per subject and kind" rule and the record of the signals a case receives (plan
-- docs/implementation/FIX-OPS-004-plan.md D-5 to D-7; OD-W8-14 option A, founder round 23). The file
-- number is reserved for this lane; the lead may renumber it at merge (a file rename and this header
-- line only). Expand only: one index, one table, its triggers. Only SQL valid on PostgreSQL 16 and 18.
--
-- A case is working in every state but RESOLVED and CLOSED. At most one working case of a kind exists
-- about a subject (D-7): a signal for that subject and kind links to it; once it is RESOLVED or
-- CLOSED a new case opens (D-5). Writers take the subject lock and look first; this index is the last
-- line, and a violation is never caught.
--
-- Nothing is deleted while OD-W8-12 (retention of operations records) is open: the signal record is
-- append only and kept under a deferred retention class, as every other operations table.

CREATE UNIQUE INDEX ops_cases_working_subject_kind_key
  ON operations.ops_cases (case_kind, subject_type, subject_id)
  WHERE state NOT IN ('RESOLVED', 'CLOSED');

-- Signal record (D-6) ------------------------------------------------------------------------------

CREATE TABLE operations.ops_case_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ops_case_id uuid NOT NULL REFERENCES operations.ops_cases (id),
  -- the envelope's event_id of the signal; one record per case and event
  event_id uuid NOT NULL,
  -- the machine event type, for example fixora.marketplace_fulfillment.manual_dispatch_required
  event_type text NOT NULL CONSTRAINT ops_case_signals_event_type_check
    CHECK (char_length(event_type) <= 128 AND event_type ~ '^fixora\.[a-z_]+\.[a-z_]+$'),
  -- OPENED: the signal opened the case; LINKED: it reached a case already working
  effect text NOT NULL CONSTRAINT ops_case_signals_effect_check
    CHECK (effect IN ('OPENED', 'LINKED')),
  -- the event's occurred_at (when the failure happened in its owning domain)
  occurred_at timestamptz NOT NULL CONSTRAINT ops_case_signals_occurred_at_check
    CHECK (isfinite(occurred_at)),
  received_at timestamptz NOT NULL CONSTRAINT ops_case_signals_received_at_check
    CHECK (isfinite(received_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ops_case_signals_case_event_key UNIQUE (ops_case_id, event_id)
);

CREATE INDEX ops_case_signals_event_idx ON operations.ops_case_signals (event_id);
CREATE INDEX ops_case_signals_case_received_idx
  ON operations.ops_case_signals (ops_case_id, received_at);

CREATE TRIGGER ops_case_signals_append_only
  BEFORE UPDATE ON operations.ops_case_signals
  FOR EACH ROW EXECUTE FUNCTION operations.reject_append_only_change();

CREATE TRIGGER ops_case_signals_no_delete
  BEFORE DELETE ON operations.ops_case_signals
  FOR EACH ROW EXECUTE FUNCTION operations.reject_delete();

CREATE TRIGGER ops_case_signals_no_truncate
  BEFORE TRUNCATE ON operations.ops_case_signals
  FOR EACH STATEMENT EXECUTE FUNCTION operations.reject_delete();

COMMENT ON TABLE operations.ops_case_signals IS 'INTERNAL: the failure signals of other domains a case received, by event id and type (identifiers, a machine type and a code only; append only).';
