-- 0070_risk-incidents.sql (FIX-RISK-007)
-- owner: trust-risk
--
-- The Incident table of the risk schema (Trust & Risk Domain Specification sections 3, 5, 6 and 12;
-- FIX-RISK-007 decisions D-1 to D-5; OD-W5-14, founder round 17: only staff open an incident, from a
-- closed reason list the founder and counsel approve before use). One row per incident: the work
-- order and its service request as plain references to Service Execution records (no cross-schema
-- foreign key), the reason code and the version of the policy trust-risk.incident-reasons that
-- listed it (a same-schema foreign key: the list is a policy version's value, never a constant here),
-- the time the incident occurred as the person states it, a status, the opening person, the
-- operation id, a version and the timestamps.
-- An incident holds no free text, no severity, no party (technician, homeowner, property or
-- contractor) and no media or evidence reference (D-1). No reason code is written in this file: the
-- CHECK only bounds the token grammar of the policy (an upper-case token).
-- The only status is OPEN: no command changes an incident (D-4), so a row is born OPEN and never
-- changes, and no row is ever deleted (reject_delete, as on the other risk tables). Only a person
-- opens an incident (nothing opens one automatically), so the opening actor is a user. Every CHECK
-- and unique constraint is named. Trigger functions name their tables schema-qualified and set no
-- search_path (the runner's empty search_path). Only SQL valid on PostgreSQL 16 and 18.

CREATE TABLE risk.incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  service_request_id uuid NOT NULL,
  reason_code text NOT NULL CONSTRAINT incidents_reason_code_check
    CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  reason_policy_version_id uuid NOT NULL
    CONSTRAINT incidents_reason_policy_version_fkey REFERENCES risk.policy_versions (id),
  occurred_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CONSTRAINT incidents_status_check
    CHECK (status IN ('OPEN')),
  opened_by_actor_type text NOT NULL CONSTRAINT incidents_opened_by_actor_type_check
    CHECK (opened_by_actor_type IN ('user')),
  opened_by_actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CONSTRAINT incidents_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- that an incident occurred no later than it was opened is the command's check, on its own clock
  CONSTRAINT incidents_operation_id_key UNIQUE (operation_id)
);

-- The staff read: the incidents of one work order, newest first.
CREATE INDEX incidents_work_order_idx
  ON risk.incidents (work_order_id, created_at DESC, id);

-- The reason list version an incident names (a foreign key's referencing side).
CREATE INDEX incidents_reason_policy_version_idx
  ON risk.incidents (reason_policy_version_id);

-- Guards -------------------------------------------------------------------------------------------

-- An incident is born OPEN, at version 1.
CREATE FUNCTION risk.guard_incident_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'OPEN' OR NEW.version <> 1 THEN
    RAISE EXCEPTION 'risk.incidents: an incident is born OPEN at version 1'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'incidents_born_open';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER incidents_guard_insert
  BEFORE INSERT ON risk.incidents
  FOR EACH ROW EXECUTE FUNCTION risk.guard_incident_insert();

-- No command changes an incident (D-4): every UPDATE is refused, as on the append-only risk records.
CREATE TRIGGER incidents_reject_update
  BEFORE UPDATE ON risk.incidents
  FOR EACH ROW EXECUTE FUNCTION risk.reject_append_only_change();

CREATE TRIGGER incidents_reject_delete
  BEFORE DELETE ON risk.incidents
  FOR EACH ROW EXECUTE FUNCTION risk.reject_delete();

CREATE TRIGGER incidents_reject_truncate
  BEFORE TRUNCATE ON risk.incidents
  FOR EACH STATEMENT EXECUTE FUNCTION risk.reject_delete();

COMMENT ON TABLE risk.incidents IS 'CONFIDENTIAL. Incidents (Trust & Risk specification sections 3 and 5; OD-W5-14): a safety or loss event during service, opened by a person from the approved reason list of the policy trust-risk.incident-reasons. References to the work order and its service request, the reason code and the policy version that listed it, the time it occurred, the status OPEN and the opener; no free text, no severity, no party id. Rows never change and are never deleted; retention class risk-incident is deferred (OD-RISK-007-01).';
