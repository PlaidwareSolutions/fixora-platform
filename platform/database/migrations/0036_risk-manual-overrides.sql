-- 0036_risk-manual-overrides.sql (FIX-RISK-012)
-- owner: trust-risk
--
-- The ManualOverride table of the risk schema (Trust & Risk Domain Specification sections 3, 6
-- invariant 4 and 7; FIX-RISK-012 decisions D-1, D-2 and D-9). One row per override of an
-- eligibility outcome: the closed kind (ELIGIBILITY_BLOCK_CLEAR, which clears a block in the same
-- transaction, or TECHNICIAN_REINSTATEMENT, the authority and evidence record of OD-SUP-003-02), a
-- plain subject reference and the contractor concerned (no cross-schema foreign key), the block it
-- cleared (a foreign key inside the risk schema), the closed clear reason, the person's free-text
-- reason (RESTRICTED: it appears in this table and the audit trail only), the before and after
-- summaries, the related policy (the declared policy name and, when one was active, its version
-- label), the acting user, the authority (the permission key and the sign-in time the command
-- checked) and the operation id. Rows are never updated or deleted (a reject trigger on each), the
-- operation id is unique (the idempotency key), and a block has at most one clear override. Every
-- CHECK and unique constraint is named. This migration adds no function. Only SQL valid on PostgreSQL 16 and 18.

CREATE TABLE risk.manual_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CONSTRAINT manual_overrides_kind_check
    CHECK (kind IN ('ELIGIBILITY_BLOCK_CLEAR', 'TECHNICIAN_REINSTATEMENT')),
  subject_type text NOT NULL CONSTRAINT manual_overrides_subject_type_check
    CHECK (subject_type IN ('technician', 'contractor')),
  subject_id uuid NOT NULL,
  contractor_id uuid NOT NULL,
  block_id uuid CONSTRAINT manual_overrides_block_id_fkey REFERENCES risk.eligibility_blocks (id),
  clear_reason_code text CONSTRAINT manual_overrides_clear_reason_code_check
    CHECK (clear_reason_code IN ('CREDENTIAL_RENEWED', 'ISSUED_IN_ERROR', 'MANUAL_STAFF_CLEAR')),
  reason text NOT NULL CONSTRAINT manual_overrides_reason_check
    CHECK (length(reason) BETWEEN 1 AND 1000 AND btrim(reason) <> ''),
  before_summary jsonb NOT NULL CONSTRAINT manual_overrides_before_check
    CHECK (jsonb_typeof(before_summary) = 'object'),
  after_summary jsonb NOT NULL CONSTRAINT manual_overrides_after_check
    CHECK (jsonb_typeof(after_summary) = 'object'),
  policy_name text NOT NULL CONSTRAINT manual_overrides_policy_name_check
    CHECK (length(policy_name) BETWEEN 1 AND 128),
  policy_version_label text CONSTRAINT manual_overrides_policy_version_label_check
    CHECK (policy_version_label ~ '^v[1-9][0-9]*$'),
  actor_type text NOT NULL CONSTRAINT manual_overrides_actor_type_check
    CHECK (actor_type = 'user'),
  actor_id uuid NOT NULL,
  permission_key text NOT NULL CONSTRAINT manual_overrides_permission_key_check
    CHECK (length(permission_key) BETWEEN 1 AND 128),
  signed_in_at timestamptz NOT NULL,
  operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  -- a clear override names its block and its clear reason; a reinstatement names neither
  CONSTRAINT manual_overrides_clear_columns_check
    CHECK ((kind = 'ELIGIBILITY_BLOCK_CLEAR') = (block_id IS NOT NULL)
      AND (kind = 'ELIGIBILITY_BLOCK_CLEAR') = (clear_reason_code IS NOT NULL)),
  -- a reinstatement concerns a technician
  CONSTRAINT manual_overrides_reinstatement_subject_check
    CHECK (kind <> 'TECHNICIAN_REINSTATEMENT' OR subject_type = 'technician'),
  CONSTRAINT manual_overrides_operation_id_key UNIQUE (operation_id)
);

-- At most one clear override per block: the block is cleared once.
CREATE UNIQUE INDEX manual_overrides_block_key
  ON risk.manual_overrides (block_id) WHERE block_id IS NOT NULL;

-- The history read: every override of one subject, newest first.
CREATE INDEX manual_overrides_subject_idx
  ON risk.manual_overrides (subject_type, subject_id, created_at DESC, id);

-- Guards -------------------------------------------------------------------------------------------

-- An override is a record of a decision: it never changes (the append-only guard of 0010, as on
-- policy_decisions) and is never deleted.
CREATE TRIGGER manual_overrides_reject_update
  BEFORE UPDATE ON risk.manual_overrides
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER manual_overrides_reject_delete
  BEFORE DELETE ON risk.manual_overrides
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER manual_overrides_reject_truncate
  BEFORE TRUNCATE ON risk.manual_overrides
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.manual_overrides IS 'RESTRICTED. Manual overrides of eligibility outcomes (Trust & Risk specification section 3, invariant 4): the kind, a subject reference and its contractor, the block cleared, a closed clear reason, the person''s free-text reason, before and after summaries, the related policy, the acting user, the permission and sign-in time checked, the operation id; rows are never changed or deleted.';
