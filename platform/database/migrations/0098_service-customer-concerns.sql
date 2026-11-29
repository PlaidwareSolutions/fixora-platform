-- 0098_service-customer-concerns.sql (FIX-HO-014 Part 3; G-HO-014-1 option A)
-- owner: service-execution
--
-- Expand only, in the service schema; nothing is dropped or rewritten. Only SQL valid on
-- PostgreSQL 16 and 18. The file number is provisional: the lead renumbers it at merge (a file
-- rename and this header line only; no other statement names the number).
--
-- service.customer_concerns (OD-W7-07 option A: "report a problem" records the homeowner's
-- statement on the work order and reaches a person; plan docs/implementation/FIX-HO-014-plan.md
-- section 10): one row per statement the request's creator records after the work is completed,
-- written by `RecordCustomerConcern` in the transaction that bumps the work order's version (the
-- child-write pattern of FIX-SVC-001 D-7). The work order's state is not changed: it stays
-- COMPLETED or CUSTOMER_REVIEW until a person acts (OD-W5-02), and a person finds the statement
-- through the staff list of open concerns. A statement is not a complaint and opens none
-- (FIX-RISK-008 owns complaints). The statement is the homeowner's own free text (personal data,
-- CONFIDENTIAL, never logged, never in an audit row). Append only and never deleted: the table is
-- under the deferred work-order retention class until the founder and counsel name a period
-- (OD-W5-11).

CREATE TABLE service.customer_concerns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  -- Customer & Identity user who made the request (the creator), by reference
  reported_by_user_id uuid NOT NULL,
  statement text NOT NULL CONSTRAINT customer_concerns_statement_check
    CHECK (char_length(statement) BETWEEN 1 AND 4000 AND statement ~ '\S'
      AND statement !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'),
  -- the work order's version the homeowner read, and its state when the statement was recorded
  work_order_version integer NOT NULL CONSTRAINT customer_concerns_work_order_version_check
    CHECK (work_order_version >= 1),
  work_order_state text NOT NULL CONSTRAINT customer_concerns_work_order_state_check
    CHECK (work_order_state IN ('COMPLETED', 'CUSTOMER_REVIEW')),
  reported_at timestamptz NOT NULL CONSTRAINT customer_concerns_reported_at_check
    CHECK (isfinite(reported_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_concerns_work_order_fkey FOREIGN KEY (work_order_id)
    REFERENCES service.work_orders (id)
);

CREATE INDEX customer_concerns_work_order_idx
  ON service.customer_concerns (work_order_id, reported_at);
CREATE INDEX customer_concerns_reported_idx
  ON service.customer_concerns (reported_at, id);

COMMENT ON TABLE service.customer_concerns IS 'CONFIDENTIAL: the homeowner''s statements of a problem with completed work (OD-W7-07 option A; append only, never deleted).';
COMMENT ON COLUMN service.customer_concerns.statement IS 'CONFIDENTIAL: the homeowner''s own free text about the work; never logged.';
COMMENT ON COLUMN service.customer_concerns.reported_by_user_id IS 'CONFIDENTIAL: the request''s creator who recorded the statement; never logged.';

CREATE TRIGGER customer_concerns_append_only
  BEFORE UPDATE OR DELETE ON service.customer_concerns
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER customer_concerns_no_truncate
  BEFORE TRUNCATE ON service.customer_concerns
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();
