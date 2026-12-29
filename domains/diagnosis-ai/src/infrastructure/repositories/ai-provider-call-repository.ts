import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  type AiProviderCallRepository,
  type AiProviderCallTotals,
  type NewAiProviderCall,
  type NewLabelReadCall,
  isWholeAmount,
} from '../../domain/value-objects/ai-cost.js';
import { AI_PURPOSES } from '../../domain/value-objects/ai-rollout.js';
import { assertThat, isDate, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, requireNumber, write } from './sql.js';

/**
 * The AI provider call repository (FIX-DIAG-012 plan D-1, D-2). Names only
 * `diagnosis.ai_provider_calls` and `diagnosis.label_read_calls` (FIX-DIAG-013), binds every value and
 * logs nothing. Append-only: one row per billed provider answer, with units and a cost and no case,
 * person or content, and one per label read about to be sent; both tables refuse an update, a delete
 * and a truncate. Malformed input is a `TypeError` before any statement.
 */

interface TotalsRow extends QueryRow {
  readonly calls: string;
  readonly unpriced: string;
  readonly input_units: string;
  readonly output_units: string;
  readonly cost_micro_usd: string;
  readonly label_cost_micro_usd: string;
  readonly unanswered: string;
  readonly unanswered_cost_micro_usd: string;
  readonly label_reads: string;
}

const nullableUuid = (value: unknown): value is string | null => value === null || isUuid(value);

export const aiProviderCallRepository: AiProviderCallRepository = Object.freeze({
  async record(tx: Transaction, call: NewAiProviderCall): Promise<{ readonly recorded: boolean }> {
    const operation = 'recordAiProviderCall';
    assertTransaction(tx, operation);
    assertThat(isUuid(call.id), operation, 'id', 'a lowercase uuid');
    assertThat(AI_PURPOSES.includes(call.purpose), operation, 'purpose', 'a purpose');
    for (const field of ['modelVersionId', 'promptVersionId', 'ruleVersionId'] as const) {
      assertThat(nullableUuid(call[field]), operation, field, 'a lowercase uuid or null');
    }
    assertThat(isWholeAmount(call.inputUnits), operation, 'inputUnits', 'a whole number from 0');
    assertThat(isWholeAmount(call.outputUnits), operation, 'outputUnits', 'a whole number from 0');
    assertThat(
      call.costMicroUsd === null || isWholeAmount(call.costMicroUsd),
      operation,
      'costMicroUsd',
      'a whole number from 0 or null',
    );
    assertThat(isDate(call.recordedAt), operation, 'recordedAt', 'a valid Date');
    const result = await write(
      tx,
      `INSERT INTO diagnosis.ai_provider_calls
         (id, purpose, model_version_id, prompt_version_id, rule_version_id, input_units,
          output_units, cost_micro_usd, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO NOTHING`,
      [
        call.id,
        call.purpose,
        call.modelVersionId,
        call.promptVersionId,
        call.ruleVersionId,
        call.inputUnits,
        call.outputUnits,
        call.costMicroUsd,
        call.recordedAt,
      ],
    );
    return Object.freeze({ recorded: result.rowCount === 1 });
  },

  async startLabelRead(tx: Transaction, call: NewLabelReadCall): Promise<void> {
    const operation = 'startLabelRead';
    assertTransaction(tx, operation);
    for (const field of ['id', 'modelVersionId', 'promptVersionId', 'ruleVersionId'] as const) {
      assertThat(isUuid(call[field]), operation, field, 'a lowercase uuid');
    }
    assertThat(
      isWholeAmount(call.costCeilingMicroUsd) && call.costCeilingMicroUsd > 0,
      operation,
      'costCeilingMicroUsd',
      'a whole number above 0',
    );
    assertThat(isDate(call.startedAt), operation, 'startedAt', 'a valid Date');
    await write(
      tx,
      `INSERT INTO diagnosis.label_read_calls
         (id, model_version_id, prompt_version_id, rule_version_id, cost_ceiling_micro_usd,
          started_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        call.id,
        call.modelVersionId,
        call.promptVersionId,
        call.ruleVersionId,
        call.costCeilingMicroUsd,
        call.startedAt,
      ],
    );
  },

  async lockLabelSpend(tx: Transaction): Promise<void> {
    assertTransaction(tx, 'lockLabelSpend');
    await tx.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('diagnosis.label-read-spend', 0))",
      [],
    );
  },

  async totals(tx: Transaction, period: { readonly from: Date; readonly to: Date }) {
    const operation = 'aiProviderCallTotals';
    assertTransaction(tx, operation);
    assertThat(isDate(period.from), operation, 'from', 'a valid Date');
    assertThat(isDate(period.to), operation, 'to', 'a valid Date');
    assertThat(period.from < period.to, operation, 'to', 'later than from');
    // one aggregate row, always: a period with no call sums to zero. A label read counts once, in the
    // month its row was written before the photo was sent, also when its answer comes after midnight:
    // the month's limit was held against that month
    const row = (
      await tx.query<TotalsRow>(
        `SELECT answered.*, waiting.*,
                (SELECT count(*) FROM diagnosis.label_read_calls s
                  WHERE s.started_at >= $1 AND s.started_at < $2) AS label_reads
           FROM (SELECT count(*) AS calls,
                        count(*) FILTER (WHERE cost_micro_usd IS NULL) AS unpriced,
                        coalesce(sum(input_units), 0) AS input_units,
                        coalesce(sum(output_units), 0) AS output_units,
                        coalesce(sum(cost_micro_usd), 0) AS cost_micro_usd,
                        coalesce(sum(cost_micro_usd) FILTER (WHERE purpose = 'LABEL_READING'), 0)
                          AS label_cost_micro_usd
                   FROM (SELECT c.*
                           FROM diagnosis.ai_provider_calls c
                          WHERE c.recorded_at >= $1 AND c.recorded_at < $2
                            AND NOT EXISTS (SELECT 1 FROM diagnosis.label_read_calls s
                                            WHERE s.id = c.id)
                          UNION ALL
                         SELECT c.*
                           FROM diagnosis.label_read_calls s
                           JOIN diagnosis.ai_provider_calls c ON c.id = s.id
                          WHERE s.started_at >= $1 AND s.started_at < $2) counted) answered
          CROSS JOIN
                (SELECT count(*) AS unanswered,
                        coalesce(sum(s.cost_ceiling_micro_usd), 0) AS unanswered_cost_micro_usd
                   FROM diagnosis.label_read_calls s
                  WHERE s.started_at >= $1 AND s.started_at < $2
                    AND NOT EXISTS (SELECT 1 FROM diagnosis.ai_provider_calls c
                                    WHERE c.id = s.id)) waiting`,
        [period.from, period.to],
      )
    ).rows[0];
    if (row === undefined) throw new Error('aiProviderCallTotals: the aggregate returned no row');
    const unansweredCost = requireNumber(row.unanswered_cost_micro_usd);
    const totals: AiProviderCallTotals = {
      calls: requireNumber(row.calls),
      unpricedCalls: requireNumber(row.unpriced),
      inputUnits: requireNumber(row.input_units),
      outputUnits: requireNumber(row.output_units),
      costMicroUsd: requireNumber(row.cost_micro_usd) + unansweredCost,
      unansweredCalls: requireNumber(row.unanswered),
      labelReads: requireNumber(row.label_reads),
      labelReadingCostMicroUsd: requireNumber(row.label_cost_micro_usd) + unansweredCost,
    };
    // a sum past 2^53 would be shown inexactly: refuse to answer it rather than round money
    for (const value of Object.values(totals)) {
      if (!Number.isSafeInteger(value)) throw new TypeError(`${operation}: a total is not exact`);
    }
    return Object.freeze(totals);
  },
});
