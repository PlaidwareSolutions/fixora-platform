import type { Database } from '@fixora/platform-database';

import {
  AI_MONTHLY_COST_CEILING_MICRO_USD,
  monthBounds,
  monthOf,
} from '../../domain/value-objects/ai-cost.js';
import { type DiagnosisRuntime, requestInvalid } from '../commands/runtime.js';

/**
 * `GetAiCost` (FIX-DIAG-012 plan D-5): what the AI provider cost in one calendar month (UTC), from
 * the calls recorded in this environment's database, beside the monthly ceiling (OD-W2-12). A staff
 * read (`ai-rollout.read`, platform_admin only). Sums only: no case, no person, no call. The
 * ceiling is monitored, never enforced, so the answer states no verdict.
 */
export interface AiCostInput {
  /** `YYYY-MM`; absent, the current month. */
  readonly month?: string | null;
}

export interface AiCostResponse {
  readonly month: string;
  readonly period_start: string;
  /** Exclusive. */
  readonly period_end: string;
  readonly currency: 'USD';
  /** Billed provider answers of the month; a label read counts in the month its photo was sent. */
  readonly calls: number;
  /** Those with no price: their cost is unknown and is not in `cost_micro_usd`. */
  readonly unpriced_calls: number;
  readonly input_units: number;
  readonly output_units: number;
  /**
   * Label reads with no recorded answer (FIX-DIAG-013: a timeout, a cut-off answer, a stopped process,
   * or one still running), each in `cost_micro_usd` at the most it can have cost.
   */
  readonly unanswered_calls: number;
  /** Whole micro-US-dollars (1 USD = 1,000,000), each call rounded up. */
  readonly cost_micro_usd: number;
  /** The part of `cost_micro_usd` that reading equipment labels cost. */
  readonly label_reading_cost_micro_usd: number;
  /** The owner's monthly ceiling (OD-W2-12), monitored and never a hard stop. */
  readonly monthly_ceiling_micro_usd: number;
}

export async function getAiCost(
  runtime: DiagnosisRuntime,
  database: Database,
  input: AiCostInput = {},
): Promise<AiCostResponse> {
  const bounds = monthBounds(input.month ?? monthOf(runtime.clock()));
  if (bounds === undefined) throw requestInvalid(['month']);
  return database.transaction(async (tx) => {
    const totals = await runtime.providerCalls.totals(tx, bounds);
    return Object.freeze({
      month: bounds.month,
      period_start: bounds.from.toISOString(),
      period_end: bounds.to.toISOString(),
      currency: 'USD' as const,
      calls: totals.calls,
      unpriced_calls: totals.unpricedCalls,
      input_units: totals.inputUnits,
      output_units: totals.outputUnits,
      unanswered_calls: totals.unansweredCalls,
      cost_micro_usd: totals.costMicroUsd,
      label_reading_cost_micro_usd: totals.labelReadingCostMicroUsd,
      monthly_ceiling_micro_usd: AI_MONTHLY_COST_CEILING_MICRO_USD,
    });
  });
}
