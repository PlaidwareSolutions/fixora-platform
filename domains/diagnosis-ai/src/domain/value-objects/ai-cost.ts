import type { Transaction } from '@fixora/platform-database';

/**
 * The AI provider cost record (FIX-DIAG-012). Internal vendor spend in whole micro-US-dollars
 * (ADR-0018 M-18: 1 USD = 1,000,000; never customer money), read per calendar month in UTC beside
 * the monthly ceiling the owner decided.
 */

/**
 * The monthly AI spend ceiling: $50 (OD-W2-12; ADR-0016; FIX-DIAG-007 plan P2-9). It is monitored,
 * never a hard stop: nothing in the platform refuses or delays a provider call because of it. A
 * changed ceiling is a new owner decision and a change to this constant in one reviewed commit.
 */
export const AI_MONTHLY_COST_CEILING_MICRO_USD = 50_000_000;

/** One billed provider answer, as the AI worker reports it. */
export interface NewAiProviderCall {
  /** The caller's id of the call: a redelivered write of the same call records nothing new. */
  readonly id: string;
  /** The versions the send ran as (the active rollout), or null where none was read. */
  readonly modelVersionId: string | null;
  readonly promptVersionId: string | null;
  readonly ruleVersionId: string | null;
  /** The provider's reported units (tokens). */
  readonly inputUnits: number;
  readonly outputUnits: number;
  /** Whole micro-US-dollars from the committed price list; null when the call has no price. */
  readonly costMicroUsd: number | null;
  readonly recordedAt: Date;
}

/** The stored calls of one period, summed. */
export interface AiProviderCallTotals {
  readonly calls: number;
  readonly unpricedCalls: number;
  readonly inputUnits: number;
  readonly outputUnits: number;
  readonly costMicroUsd: number;
}

export interface AiProviderCallRepository {
  /** Appends the call once per id; `recorded` is false when the id was already stored. */
  record(tx: Transaction, call: NewAiProviderCall): Promise<{ readonly recorded: boolean }>;
  /** The calls recorded in `[from, to)`. A period with no call answers zeros. */
  totals(
    tx: Transaction,
    period: { readonly from: Date; readonly to: Date },
  ): Promise<AiProviderCallTotals>;
}

/** Units and costs are whole, non-negative and exactly representable. */
export const isWholeAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const MONTH = /^([2-9][0-9]{3})-(0[1-9]|1[0-2])$/;

/** A calendar month `YYYY-MM` (from the year 2000) as its UTC bounds, or undefined when malformed. */
export function monthBounds(
  month: unknown,
): { readonly month: string; readonly from: Date; readonly to: Date } | undefined {
  if (typeof month !== 'string') return undefined;
  const match = MONTH.exec(month);
  if (match === null) return undefined;
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  return Object.freeze({
    month,
    from: new Date(Date.UTC(year, index, 1)),
    to: new Date(Date.UTC(year, index + 1, 1)),
  });
}

/** The calendar month, in UTC, an instant falls in. */
export function monthOf(instant: Date): string {
  return instant.toISOString().slice(0, 7);
}
