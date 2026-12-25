-- 0151_platform-payment-call-answers.sql (G-COM-002-13)
-- owner: platform
--
-- The provider's own answer to each attempt of a payment call, and whether the owning domain compared
-- it with what it had recorded (ADR-0019 PC-9, clarification 2026-12-24; plan
-- docs/implementation/G-COM-002-13-plan.md). Expand only: one new table; no existing row is changed.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- The answer is written in the transaction that completes the call, also when a report or a read had
-- settled the call's row with something else (conflict): until now such an answer was kept nowhere.
-- compared_at is set once, in the owning domain's transaction that dealt with the answer. An answer
-- without it is found again by the reconciliation sweep; one with it is never compared again, so an
-- item a person closed is not opened a second time. The answer's amount is not here: the reference finds
-- it at the provider, and nothing in Fixora reads it.
--
-- compared_at is here and not on platform.payment_provider_calls on purpose: a claim locks the call's
-- row and then the domain's request, while the domain marks an answer under its request's lock. On one
-- row the two could wait for each other.
--
-- Written only by @fixora/platform-payments. Retention is deferred to OD-W6-14 with the call record.

CREATE TABLE platform.payment_call_answers (
  operation_id uuid NOT NULL REFERENCES platform.payment_provider_calls (operation_id),
  attempt integer NOT NULL CONSTRAINT payment_call_answers_attempt_check CHECK (attempt >= 1),
  state text NOT NULL CONSTRAINT payment_call_answers_state_check
    CHECK (state IN ('SUCCEEDED', 'DECLINED', 'PENDING', 'NOT_APPLIED')),
  -- the answer contradicts what had settled the call's row, which keeps the settlement
  conflict boolean NOT NULL,
  provider_reference text CONSTRAINT payment_call_answers_provider_reference_check
    CHECK (provider_reference ~ '^[\x21-\x7e]{1,255}$'),
  -- true only for the answers recorded before this table existed, copied below
  carried_over boolean NOT NULL DEFAULT false,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  compared_at timestamptz,
  PRIMARY KEY (operation_id, attempt)
);

-- the sweep's list: only the few answers nobody compared yet, oldest first
CREATE INDEX payment_call_answers_uncompared_idx
  ON platform.payment_call_answers (saved_at, operation_id) WHERE compared_at IS NULL;

-- The money calls answered before this table existed. The sweep looks at each once: one the domain had
-- dealt with, or already told a person about, is only marked. An old answer that contradicted a settled
-- row was never stored, so it cannot be copied.
INSERT INTO platform.payment_call_answers
  (operation_id, attempt, state, conflict, provider_reference, carried_over, saved_at)
SELECT c.operation_id, c.attempt, c.state, false, c.provider_reference, true,
       COALESCE(c.answered_at, c.updated_at)
  FROM platform.payment_provider_calls c
 WHERE c.operation IN ('authorize', 'adjustAuthorization', 'capture', 'refund', 'createPayout')
   AND (c.settled_by = 'ANSWER' OR c.state = 'NOT_APPLIED');

CREATE FUNCTION platform.payment_call_answers_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- the one change a row allows: compared_at, once
  IF TG_OP = 'UPDATE' AND OLD.compared_at IS NULL AND NEW.compared_at IS NOT NULL
     AND (to_jsonb(NEW) - 'compared_at') = (to_jsonb(OLD) - 'compared_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'platform.payment_call_answers keeps every answer; only compared_at is set, once'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_call_answers_guard';
END;
$$;

CREATE TRIGGER payment_call_answers_guard
  BEFORE UPDATE OR DELETE ON platform.payment_call_answers
  FOR EACH ROW EXECUTE FUNCTION platform.payment_call_answers_guard();
CREATE TRIGGER payment_call_answers_no_truncate
  BEFORE TRUNCATE ON platform.payment_call_answers
  FOR EACH STATEMENT EXECUTE FUNCTION platform.payment_call_answers_guard();

COMMENT ON TABLE platform.payment_call_answers IS 'CONFIDENTIAL: the payment provider''s own answer to each attempt of a money call, whether it contradicts what had settled the call, and when the owning domain compared it (ADR-0019 PC-9; G-COM-002-13). Written only by @fixora/platform-payments.';
COMMENT ON COLUMN platform.payment_call_answers.provider_reference IS 'CONFIDENTIAL: the provider''s opaque identifier the answer named; never logged.';
