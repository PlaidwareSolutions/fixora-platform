-- 0087_service-installed-part-equipment.sql (FIX-SVC-008; provisional number, renumbered by the lead at merge)
-- owner: service-execution
--
-- The Home Intelligence equipment item an installed part was fitted to (FIX-SVC-008 plan D-1):
-- one nullable column on service.installed_parts, written once with the row. Expand only: one new
-- nullable column, no default, no backfill (parts recorded before it name no equipment). Only SQL
-- valid on PostgreSQL 16 and 18.
--
-- equipment_id names a home.equipment row of the work order's property by reference only (no
-- foreign key: another domain's record, as service_request_id names Fulfillment's). The route reads
-- the property's equipment from Home Intelligence and the command refuses any other id (D-2). The
-- append-only triggers of the table are unchanged, so the reference is never rewritten; a
-- correction is a new part that names the one it corrects (invariant 6).

ALTER TABLE service.installed_parts ADD COLUMN equipment_id uuid;

COMMENT ON COLUMN service.installed_parts.equipment_id IS 'CONFIDENTIAL: the Home Intelligence equipment item the part was fitted to (FIX-SVC-008 D-1), by reference; null for none; never logged.';
