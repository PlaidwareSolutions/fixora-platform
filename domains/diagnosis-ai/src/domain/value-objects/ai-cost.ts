import type { Transaction } from '@fixora/platform-database';

import type { AiPurpose } from './ai-rollout.js';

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
  /** `LABEL_READING` always has a cost (FIX-DIAG-013). */
  readonly purpose: AiPurpose;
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

/**
 * One label read about to be sent (FIX-DIAG-013), stored before the photo leaves: the call is owed even
 * if no answer ever comes. No photo, value, person or property.
 */
export interface NewLabelReadCall {
  /** The provider's answer is recorded as `NewAiProviderCall` with this id. */
  readonly id: string;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  /** The most this call can cost, in whole micro-US-dollars, above zero. */
  readonly costCeilingMicroUsd: number;
  readonly startedAt: Date;
}

/** The stored calls of one period, summed. */
export interface AiProviderCallTotals {
  readonly calls: number;
  readonly unpricedCalls: number;
  readonly inputUnits: number;
  readonly outputUnits: number;
  /** With each unanswered label read at its ceiling. */
  readonly costMicroUsd: number;
  /** Label reads that were sent, or about to be, with no recorded answer. */
  readonly unansweredCalls: number;
  /** Every label read that was sent, or about to be, answered or not. */
  readonly labelReads: number;
  /** The part of `costMicroUsd` that label reading cost. */
  readonly labelReadingCostMicroUsd: number;
}

export interface AiProviderCallRepository {
  /** Appends the call once per id; `recorded` is false when the id was already stored. */
  record(tx: Transaction, call: NewAiProviderCall): Promise<{ readonly recorded: boolean }>;
  /** Appends one label read before it is sent. */
  startLabelRead(tx: Transaction, call: NewLabelReadCall): Promise<void>;
  /** Serialises the reads that check a month's label cost and then start one, until the transaction ends. */
  lockLabelSpend(tx: Transaction): Promise<void>;
  /** The calls recorded in `[from, to)`, a month or a day. A period with no call answers zeros. */
  totals(
    tx: Transaction,
    period: { readonly from: Date; readonly to: Date },
  ): Promise<AiProviderCallTotals>;
}

/** Units and costs are whole, non-negative and exactly representable. */
export const isWholeAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const MONTH = /^([2-9][0-9]{3})-(0[1-9]|1[0-2])$/;

export interface MonthBounds {
  readonly month: string;
  readonly from: Date;
  readonly to: Date;
}

const boundsOf = (year: number, index: number): Omit<MonthBounds, 'month'> => ({
  from: new Date(Date.UTC(year, index, 1)),
  to: new Date(Date.UTC(year, index + 1, 1)),
});

/** A calendar month `YYYY-MM` (from the year 2000) as its UTC bounds, or undefined when malformed. */
export function monthBounds(month: unknown): MonthBounds | undefined {
  if (typeof month !== 'string') return undefined;
  const match = MONTH.exec(month);
  if (match === null) return undefined;
  return Object.freeze({ month, ...boundsOf(Number(match[1]), Number(match[2]) - 1) });
}

/** The calendar month, in UTC, an instant falls in. */
export function monthOf(instant: Date): string {
  return instant.toISOString().slice(0, 7);
}

/** The bounds of that month. */
export function monthBoundsAt(instant: Date): MonthBounds {
  return Object.freeze({
    month: monthOf(instant),
    ...boundsOf(instant.getUTCFullYear(), instant.getUTCMonth()),
  });
}

/** The UTC calendar day an instant falls in. */
export function dayBoundsAt(instant: Date): { readonly from: Date; readonly to: Date } {
  const day = (offset: number): Date =>
    new Date(
      Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate() + offset),
    );
  return Object.freeze({ from: day(0), to: day(1) });
}
