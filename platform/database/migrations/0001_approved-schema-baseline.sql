-- 0001_approved-schema-baseline.sql (FIX-DATA-002)
-- owner: platform
--
-- The source-controlled production baseline: exactly the fourteen approved PostgreSQL logical
-- schemas of Data Architecture Specification section 3, in registry order (APPROVED_SCHEMAS of
-- @fixora/platform-database). Idempotent: a database that FIX-DATA-001 provisionSchemas() already
-- prepared is left unchanged and this migration is simply recorded. Nothing else is created here:
-- no table, index, column, extension, role, grant, trigger, function or policy. The migration
-- ledger platform.schema_versions is runner infrastructure and is not part of this file.
-- A unit test holds these statements against provisioningStatements() of the schema registry.
CREATE SCHEMA IF NOT EXISTS "identity";
CREATE SCHEMA IF NOT EXISTS "home";
CREATE SCHEMA IF NOT EXISTS "diagnosis";
CREATE SCHEMA IF NOT EXISTS "supply";
CREATE SCHEMA IF NOT EXISTS "fulfillment";
CREATE SCHEMA IF NOT EXISTS "service";
CREATE SCHEMA IF NOT EXISTS "commerce";
CREATE SCHEMA IF NOT EXISTS "risk";
CREATE SCHEMA IF NOT EXISTS "engagement";
CREATE SCHEMA IF NOT EXISTS "growth";
CREATE SCHEMA IF NOT EXISTS "operations";
CREATE SCHEMA IF NOT EXISTS "intelligence";
CREATE SCHEMA IF NOT EXISTS "ecosystem";
CREATE SCHEMA IF NOT EXISTS "platform";
