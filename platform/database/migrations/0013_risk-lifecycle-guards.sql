-- 0013_risk-lifecycle-guards.sql (FIX-RISK-003)
-- owner: trust-risk
--
-- The database side of the Trust & Risk lifecycles (FIX-RISK-003 decision D13; ADR-0010 PE-12 and
-- PE-19; FD-14 statement 5 and follow-up F-6; the RetentionHold amendment of the Trust & Risk
-- specification). Expand only: two trigger functions, two triggers and one named CHECK; no table,
-- no column, no row. The domain refuses every illegal transition first with its own code; these
-- guards are the second refusal, so a future write path that skips the domain can neither reactivate
-- a RETIRED version, jump a policy version over a state, make a version APPROVED or ACTIVE without
-- a recorded approval, nor reopen a RELEASED hold and clear its release record. Every function
-- names its tables schema-qualified and sets no search_path: it runs under the transaction runner's
-- empty search_path (FIX-RISK-001 D1). Only SQL valid on PostgreSQL 16 and 18 (FIX-ID-001 D15).

-- Policy version transitions (D2, ADR-0010 PE-12) ----------------------------------------------

-- A changed state must be one of the legal pairs: DRAFT -> VALIDATED -> APPROVED -> ACTIVE ->
-- RETIRED, and abandonment from DRAFT, VALIDATED or APPROVED to RETIRED. An unchanged state (an
-- edit of a DRAFT, or a window change) is not a transition and passes. RETIRED is terminal: a
-- rollback is a new version, never a reactivation (PE-13).
CREATE FUNCTION risk.guard_policy_version_transition() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND (OLD.state, NEW.state) NOT IN (
    ('DRAFT', 'VALIDATED'),
    ('VALIDATED', 'APPROVED'),
    ('APPROVED', 'ACTIVE'),
    ('ACTIVE', 'RETIRED'),
    ('DRAFT', 'RETIRED'),
    ('VALIDATED', 'RETIRED'),
    ('APPROVED', 'RETIRED')
  ) THEN
    RAISE EXCEPTION 'risk.policy_versions: this state change is not a policy version transition'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'policy_versions_transition_check';
  END IF;
  RETURN NEW;
END;
$$;

-- BEFORE triggers of one table fire in name order: policy_versions_guard_content (0010) first, so
-- its content and draft-not-reopened refusals are still the ones observed, then this edge guard,
-- then policy_versions_guard_exclusive_active (0010), so an illegal pair is refused before the
-- exclusive guard bumps the definition's activation_guard.
CREATE TRIGGER policy_versions_guard_edge
  BEFORE UPDATE OF state ON risk.policy_versions
  FOR EACH ROW EXECUTE FUNCTION risk.guard_policy_version_transition();

-- PE-19: an APPROVED or ACTIVE version always carries its approval. ACTIVE is reached only from
-- APPROVED, and the approval is fixed once recorded (0010), so the check holds for both states. No
-- policy version row exists in any environment (PE-21), so the constraint is validated at once.
ALTER TABLE risk.policy_versions ADD CONSTRAINT policy_versions_approval_present_check
  CHECK (state NOT IN ('APPROVED', 'ACTIVE') OR approved_at IS NOT NULL);

-- Retention hold transitions (FD-14 F-6, the RetentionHold amendment) -----------------------------

-- ACTIVE -> RELEASED is the only transition, and RELEASED is terminal: a released hold never
-- returns to ACTIVE, so its release record (who, when, why) is never cleared. No expiry exists.
CREATE FUNCTION risk.guard_retention_hold_transition() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.state = 'RELEASED' AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'risk.retention_holds: a released hold stays released'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'retention_holds_released_terminal';
  END IF;
  RETURN NEW;
END;
$$;

-- Fires after retention_holds_guard_update (0010), in name order.
CREATE TRIGGER retention_holds_released_terminal
  BEFORE UPDATE OF state ON risk.retention_holds
  FOR EACH ROW EXECUTE FUNCTION risk.guard_retention_hold_transition();
