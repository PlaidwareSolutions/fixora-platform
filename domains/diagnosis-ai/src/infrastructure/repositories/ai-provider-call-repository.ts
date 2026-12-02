import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  type AiProviderCallRepository,
  type AiProviderCallTotals,
  type NewAiProviderCall,
  isWholeAmount,
} from '../../domain/value-objects/ai-cost.js';
import { assertThat, isDate, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, requireNumber, write } from './sql.js';

/**
 * The AI provider call repository (FIX-DIAG-012 plan D-1, D-2). Names only
 * `diagnosis.ai_provider_calls`, binds every value and logs nothing. Append-only: one row per billed
 * provider answer, with units and a cost and no case, person or content; the table refuses an update,
 * a delete and a truncate. Malformed input is a `TypeError` before any statement.
 */

interface TotalsRow extends QueryRow {
  readonly calls: string;
  readonly unpriced: string;
  readonly input_units: string;
  readonly output_units: string;
  readonly cost_micro_usd: string;
}

const nullableUuid = (value: unknown): value is string | null => value === null || isUuid(value);

export const aiProviderCallRepository: AiProviderCallRepository = Object.freeze({
  async record(tx: Transaction, call: NewAiProviderCall): Promise<{ readonly recorded: boolean }> {
    const operation = 'recordAiProviderCall';
    assertTransaction(tx, operation);
    assertThat(isUuid(call.id), operation, 'id', 'a lowercase uuid');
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
         (id, model_version_id, prompt_version_id, rule_version_id, input_units, output_units,
          cost_micro_usd, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO NOTHING`,
      [
        call.id,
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

  async totals(tx: Transaction, period: { readonly from: Date; readonly to: Date }) {
    const operation = 'aiProviderCallTotals';
    assertTransaction(tx, operation);
    assertThat(isDate(period.from), operation, 'from', 'a valid Date');
    assertThat(isDate(period.to), operation, 'to', 'a valid Date');
    assertThat(period.from < period.to, operation, 'to', 'later than from');
    // one aggregate row, always: a period with no call sums to zero
    const row = (
      await tx.query<TotalsRow>(
        `SELECT count(*) AS calls,
                count(*) FILTER (WHERE cost_micro_usd IS NULL) AS unpriced,
                coalesce(sum(input_units), 0) AS input_units,
                coalesce(sum(output_units), 0) AS output_units,
                coalesce(sum(cost_micro_usd), 0) AS cost_micro_usd
           FROM diagnosis.ai_provider_calls
          WHERE recorded_at >= $1 AND recorded_at < $2`,
        [period.from, period.to],
      )
    ).rows[0];
    if (row === undefined) throw new Error('aiProviderCallTotals: the aggregate returned no row');
    const totals: AiProviderCallTotals = {
      calls: requireNumber(row.calls),
      unpricedCalls: requireNumber(row.unpriced),
      inputUnits: requireNumber(row.input_units),
      outputUnits: requireNumber(row.output_units),
      costMicroUsd: requireNumber(row.cost_micro_usd),
    };
    // a sum past 2^53 would be shown inexactly: refuse to answer it rather than round money
    for (const value of Object.values(totals)) {
      if (!Number.isSafeInteger(value)) throw new TypeError(`${operation}: a total is not exact`);
    }
    return Object.freeze(totals);
  },
});
