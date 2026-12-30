-- 0164_service-work-start.sql (G-FUL-002-1 step 2; plan docs/implementation/G-FUL-002-1-step-2-plan.md)
-- owner: service-execution
--
-- Whether work had started, kept also after the work order is CANCELLED: the state alone forgets it,
-- and whoever later decides about the money of an ended job must know it. Expand only: one column
-- with a default, one trigger, one fill of the existing rows (no state, version or time changes). Only
-- SQL valid on PostgreSQL 16 and 18. The file number is provisional: the lead renumbers it at merge.

ALTER TABLE service.work_orders
  ADD COLUMN work_start text NOT NULL DEFAULT 'NOT_STARTED' CONSTRAINT work_orders_work_start_check
    CHECK (work_start IN ('NOT_STARTED', 'STARTED', 'NOT_KNOWN'));

-- Rows from before this migration. Every state here except CANCELLED is reached only through
-- StartWork, and a task, part or scope change can be recorded only after it. A cancelled
-- row without any of them does not tell: NOT_KNOWN, never a guess.
UPDATE service.work_orders w SET work_start = CASE
    WHEN w.state <> 'CANCELLED'
      OR EXISTS (SELECT 1 FROM service.work_tasks t WHERE t.work_order_id = w.id)
      OR EXISTS (SELECT 1 FROM service.installed_parts p WHERE p.work_order_id = w.id)
      OR EXISTS (SELECT 1 FROM service.scope_changes c WHERE c.work_order_id = w.id)
    THEN 'STARTED' ELSE 'NOT_KNOWN' END
  WHERE w.state IN ('IN_PROGRESS', 'SCOPE_CHANGE_PENDING', 'CUSTOMER_APPROVED', 'CUSTOMER_REJECTED',
    'COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED', 'CANCELLED');

-- The database keeps the fact, not the commands: a program from before this migration that still runs
-- during a release cannot lose a start, and no statement can write the value itself. It never goes
-- back from STARTED. The schema suite holds the state list equal to the domain's transition table.
CREATE FUNCTION service.work_orders_keep_work_start() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.state IN ('IN_PROGRESS', 'SCOPE_CHANGE_PENDING', 'CUSTOMER_APPROVED', 'CUSTOMER_REJECTED',
    'COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED') THEN
    NEW.work_start := 'STARTED';
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.work_start := OLD.work_start;
  ELSIF NEW.state = 'CANCELLED' THEN
    NEW.work_start := 'NOT_KNOWN';
  ELSE
    NEW.work_start := 'NOT_STARTED';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER work_orders_keep_work_start
  BEFORE INSERT OR UPDATE ON service.work_orders
  FOR EACH ROW EXECUTE FUNCTION service.work_orders_keep_work_start();
