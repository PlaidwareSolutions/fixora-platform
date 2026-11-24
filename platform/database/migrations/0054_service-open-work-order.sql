-- 0054_service-open-work-order.sql (FIX-SVC-003)
-- owner: service-execution
--
-- At most one open work order per service request (FIX-SVC-003 decision D-6; FIX-SVC-001 hand-off
-- 1c). A work order is open until it reaches a terminal state of the Service Execution state machine,
-- CLOSED or CANCELLED (specification section 5; FIX-SVC-003 plan section 3). The domain rule
-- prepareWorkOrder refuses a second open work order from the rows it reads; this partial unique
-- index decides the race the rule cannot see, so two creations for one request commit at most one.
-- The repository maps the violation to SERVICE_OPEN_WORK_ORDER_EXISTS (409).
--
-- Expand only: one index, nothing dropped or rewritten. No trigger on legal state moves (FIX-SVC-001
-- D-4, FIX-SVC-003 D-11): the domain's rules are the only writer of a state. Only SQL valid on
-- PostgreSQL 16 and 18.

CREATE UNIQUE INDEX work_orders_one_open_per_service_request_key
  ON service.work_orders (service_request_id)
  WHERE state NOT IN ('CLOSED', 'CANCELLED');
