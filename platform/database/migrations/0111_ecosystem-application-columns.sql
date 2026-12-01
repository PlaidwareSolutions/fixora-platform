-- 0111_ecosystem-application-columns.sql (FIX-ECO-002)
-- owner: ecosystem
--
-- Two expand-only changes the Ecosystem commands need (FIX-ECO-002 plan decisions D-5 and D-14).
-- The file number is provisional: the lead renumbers it at merge (a file rename and this header line
-- only; code and tests name it by its slug, `_ecosystem-application-columns.sql`). Nothing existing
-- is rewritten, no row is backfilled, no retention class changes (both tables keep theirs). No
-- column holds a secret, a payload or a partner's wording. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. ecosystem.integrations: the answer of the last connection test (`TestIntegration`), so that
--    `ActivateIntegration` activates only on a stored pass: `last_test_outcome` is PASSED, REFUSED
--    or AMBIGUOUS (an ambiguous probe is never a pass, Constitution section 23) and
--    `last_tested_at` its instant; both present or both absent. Written under the integration
--    version by the test command; the existing identity guard still fixes the other columns.
-- 2. ecosystem.webhook_endpoints: `retired_at`, written once and not before the endpoint was
--    created (FIX-ECO-001 hand-off: endpoint retirement). The append-only trigger is replaced by a
--    guard that fixes every other column and refuses a second retirement; DELETE and TRUNCATE stay
--    refused (OD-W10-07 placeholder).

ALTER TABLE ecosystem.integrations
  ADD COLUMN last_test_outcome text CONSTRAINT integrations_last_test_outcome_check
    CHECK (last_test_outcome IN ('PASSED', 'REFUSED', 'AMBIGUOUS')),
  ADD COLUMN last_tested_at timestamptz,
  ADD CONSTRAINT integrations_last_test_pair_check
    CHECK ((last_test_outcome IS NULL) = (last_tested_at IS NULL)),
  ADD CONSTRAINT integrations_last_tested_at_finite_check
    CHECK (last_tested_at IS NULL OR isfinite(last_tested_at));

COMMENT ON COLUMN ecosystem.integrations.last_test_outcome IS 'INTERNAL: the classified answer of the last connection test (PASSED, REFUSED, AMBIGUOUS); never the partner''s wording.';

ALTER TABLE ecosystem.webhook_endpoints
  ADD COLUMN retired_at timestamptz,
  ADD CONSTRAINT webhook_endpoints_retired_after_created_check
    CHECK (retired_at IS NULL OR (isfinite(retired_at) AND retired_at >= created_at));

DROP TRIGGER webhook_endpoints_append_only ON ecosystem.webhook_endpoints;

CREATE FUNCTION ecosystem.webhook_endpoints_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.integration_id IS DISTINCT FROM OLD.integration_id
    OR NEW.url IS DISTINCT FROM OLD.url
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.webhook_endpoints identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'webhook_endpoints_identity_fixed';
  END IF;
  IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
    RAISE EXCEPTION 'ecosystem.webhook_endpoints a retirement is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'webhook_endpoints_retired_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER webhook_endpoints_guard_update
  BEFORE UPDATE ON ecosystem.webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION ecosystem.webhook_endpoints_guard();

CREATE TRIGGER webhook_endpoints_no_delete
  BEFORE DELETE ON ecosystem.webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();

COMMENT ON COLUMN ecosystem.webhook_endpoints.retired_at IS 'INTERNAL: when staff retired the endpoint; written once. A retired endpoint receives nothing new.';
