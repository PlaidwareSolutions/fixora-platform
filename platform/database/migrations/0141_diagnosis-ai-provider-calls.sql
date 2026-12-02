-- 0141_diagnosis-ai-provider-calls.sql (FIX-DIAG-012)
-- owner: diagnosis-ai
--
-- The AI provider cost record (FIX-DIAG-012 plan decisions D-1, D-2; OD-W2-12: a $50 monthly
-- ceiling, monitored and never a hard stop; ADR-0016; ADR-0018 M-18: internal vendor spend in whole
-- micro-US-dollars). Expand only: one table, one index, three triggers on the existing
-- diagnosis.reject_update() and diagnosis.reject_delete(). Only SQL valid on PostgreSQL 16 and 18.
--
-- diagnosis.ai_provider_calls holds one row per provider answer that reported usage, usable or not:
-- the units the provider reported and the cost the adapter computed from the committed price list
-- (null when the list has no price for the call: an unpriced call is never counted as free). The AI
-- worker writes it through RecordAiProviderCall, beside the counter diagnosis.ai_cost_micro_usd it
-- already keeps. The id is the worker's id of the call: a repeated write of one id records nothing new.
--
-- The row holds no case, no person and no content: a cost is owed whatever became of the analysis,
-- and nothing here can be joined to a household. The three version ids are the versions the send ran
-- as (the active AI rollout), null where none was read (the scripted provider of a test). Append
-- only: no update, no delete, no truncate. Its retention class is the deferred
-- diagnosis-ai-provider-call (G-DIAG-RET-1).
CREATE TABLE diagnosis.ai_provider_calls (
  id uuid PRIMARY KEY,
  model_version_id uuid REFERENCES diagnosis.model_versions (id),
  prompt_version_id uuid REFERENCES diagnosis.prompt_versions (id),
  rule_version_id uuid REFERENCES diagnosis.rule_versions (id),
  input_units bigint NOT NULL CONSTRAINT ai_provider_calls_input_units_check
    CHECK (input_units >= 0),
  output_units bigint NOT NULL CONSTRAINT ai_provider_calls_output_units_check
    CHECK (output_units >= 0),
  -- whole micro-US-dollars (1 USD = 1,000,000), rounded up by the adapter; null is "no price"
  cost_micro_usd bigint CONSTRAINT ai_provider_calls_cost_micro_usd_check
    CHECK (cost_micro_usd >= 0),
  recorded_at timestamptz NOT NULL CONSTRAINT ai_provider_calls_recorded_at_check
    CHECK (isfinite(recorded_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- the versions of a send are the three of one rollout, or none
  CONSTRAINT ai_provider_calls_versions_check
    CHECK (num_nulls(model_version_id, prompt_version_id, rule_version_id) IN (0, 3))
);

-- the monthly read sums a range of recorded_at
CREATE INDEX ai_provider_calls_recorded_at_idx ON diagnosis.ai_provider_calls (recorded_at);

CREATE TRIGGER ai_provider_calls_reject_update BEFORE UPDATE ON diagnosis.ai_provider_calls
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_update();
CREATE TRIGGER ai_provider_calls_reject_delete BEFORE DELETE ON diagnosis.ai_provider_calls
  FOR EACH ROW EXECUTE FUNCTION diagnosis.reject_delete();
CREATE TRIGGER ai_provider_calls_reject_truncate BEFORE TRUNCATE ON diagnosis.ai_provider_calls
  FOR EACH STATEMENT EXECUTE FUNCTION diagnosis.reject_delete();

COMMENT ON TABLE diagnosis.ai_provider_calls IS
  'INTERNAL. The AI provider cost record (FIX-DIAG-012, OD-W2-12): one row per billed provider answer with the reported units and the cost in whole micro-US-dollars from the committed price list (null: no price). No case, no person, no content. Append only.';
COMMENT ON COLUMN diagnosis.ai_provider_calls.cost_micro_usd IS
  'Whole micro-US-dollars (1 USD = 1,000,000), rounded up per call (ADR-0018 M-18). Internal vendor spend, never customer money. Null when the price list has no price for the call.';
