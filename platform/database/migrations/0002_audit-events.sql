-- 0002_audit-events.sql (FIX-SEC-003)
-- owner: platform
--
-- The append-oriented audit store of Data Architecture Specification section 14 and Initial
-- Deployment Specification section 61: exactly the twelve columns both name (approved decision
-- D-4). Types and nullability are FIX-SEC-003 implementation choices; they decide nothing for any
-- other table. Rows are written only by @fixora/platform-audit inside the caller's transaction.
-- "Audit records MUST be append-oriented and MUST NOT be casually mutable" (Architecture
-- Constitution section 21): the triggers below reject every UPDATE, DELETE and TRUNCATE (D-5).
-- No index beyond the primary key, no retention, no role or grant: the first read path, the
-- retention decision (FD-14) and any database-role model own those.
CREATE TABLE platform.audit_events (
  audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  resource_type text,
  resource_id text,
  before_summary jsonb,
  after_summary jsonb,
  reason text,
  request_id text,
  correlation_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION platform.audit_events_append_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'platform.audit_events is append-only: % is not permitted', TG_OP;
END;
$$;

CREATE TRIGGER audit_events_reject_update_delete
  BEFORE UPDATE OR DELETE ON platform.audit_events
  FOR EACH ROW EXECUTE FUNCTION platform.audit_events_append_only();

CREATE TRIGGER audit_events_reject_truncate
  BEFORE TRUNCATE ON platform.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION platform.audit_events_append_only();

COMMENT ON TABLE platform.audit_events IS 'Append-oriented audit records of privileged and material changes (FIX-SEC-003); written only through @fixora/platform-audit in the caller''s transaction; UPDATE, DELETE and TRUNCATE are rejected.';
