import type { AiCostResponse } from '@fixora/api-client';

import { dayText } from '../when';

/**
 * The words of the AI cost evidence on the AI versions screen (FIX-MGMT-007 Part 2, D-20 to D-22):
 * what the AI provider cost in one calendar month as this environment recorded it (FIX-DIAG-012),
 * beside the monthly ceiling the owner decided (OD-W2-12). The ceiling is monitored and never a
 * hard stop, so nothing here is a control. The figures are the server's sums; the only thing done
 * to them is to write whole micro-US-dollars as dollars, exactly and without rounding. An answer
 * that is not well formed is not shown (fail closed).
 */

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const MICRO_PER_USD = 1_000_000;

/**
 * Whole micro-US-dollars as dollars, exactly: at least two decimal places and as many more as the
 * amount has, never rounded ("$50.00", "$12.345678"). Undefined for anything that is not a whole,
 * non-negative amount.
 */
export function usd(micro: unknown): string | undefined {
  if (!isCount(micro)) return undefined;
  const whole = Math.trunc(micro / MICRO_PER_USD);
  const fraction = String(micro % MICRO_PER_USD).padStart(6, '0');
  const kept = fraction.slice(0, 2) + fraction.slice(2).replace(/0+$/, '');
  return `$${String(whole)}.${kept}`;
}

const MONTH = /^[2-9][0-9]{3}-(0[1-9]|1[0-2])$/;
/** An instant in UTC, as the server writes it: the page prints its day and says "UTC". */
const INSTANT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$/;

/** The bounds are of the month named: it starts on its first day and ends after it starts. */
const boundsOf = (month: string, start: string, end: string): boolean =>
  INSTANT.test(start) &&
  INSTANT.test(end) &&
  start.startsWith(`${month}-01T00:00:00`) &&
  start < end;

export interface CostRow {
  readonly key:
    'cost' | 'label' | 'ceiling' | 'calls' | 'unpriced' | 'unanswered' | 'input' | 'output';
  readonly label: string;
  readonly text: string;
}

export interface CostWords {
  /** The month the figures are of, in UTC. */
  readonly period: string;
  readonly rows: readonly CostRow[];
  /** Said when a recorded answer had no price: the cost is then a floor. */
  readonly floor: string | undefined;
  /** Said when the recorded cost is at or over a ceiling above zero. Nothing is said when under. */
  readonly reached: string | undefined;
}

export const COST_STANDING_TEXT =
  'The ceiling is monitored and is never a hard stop: no analysis is refused for cost, and nothing on this page changes it. This is the cost recorded in this environment only; an answer the provider billed but that was never recorded is not in it, so the provider’s invoice is the authority.';

export const COST_UNREAD_TEXT =
  'The AI cost of this month could not be read. Nothing else on this page depends on it.';

/**
 * A month's cost in words, or undefined when the answer is not well formed. Two things are said that
 * the server's answer does not say in words, both of the recorded figure only (an accepted reading
 * of FIX-DIAG-012 D-5, which sends no verdict; plan D-22): with an answer that had no price the
 * recorded cost reads "At least", and at or over the ceiling it is said to have reached it. The
 * recorded cost is never said to be under the ceiling: an answer with no price, or one never
 * recorded, could make that false. Each call's cost is rounded up to a whole micro-dollar by the
 * server, so the recorded figure can pass the provider's by under a micro-dollar a call; the
 * provider's invoice is the authority, and the page says so.
 */
export function costWords(answer: AiCostResponse): CostWords | undefined {
  const cost = usd(answer.cost_micro_usd);
  const ceiling = usd(answer.monthly_ceiling_micro_usd);
  const label = usd(answer.label_reading_cost_micro_usd);
  if (
    cost === undefined ||
    ceiling === undefined ||
    label === undefined ||
    answer.label_reading_cost_micro_usd > answer.cost_micro_usd ||
    !isCount(answer.unanswered_calls) ||
    (answer.currency as string) !== 'USD' ||
    typeof answer.month !== 'string' ||
    !MONTH.test(answer.month) ||
    typeof answer.period_start !== 'string' ||
    typeof answer.period_end !== 'string' ||
    !boundsOf(answer.month, answer.period_start, answer.period_end) ||
    !isCount(answer.calls) ||
    !isCount(answer.unpriced_calls) ||
    !isCount(answer.input_units) ||
    !isCount(answer.output_units) ||
    answer.unpriced_calls > answer.calls
  ) {
    return undefined;
  }
  const unpriced = answer.unpriced_calls;
  return {
    period: `${dayText(answer.period_start, 'UTC').replace(/ \d+,/, '')}: from ${dayText(answer.period_start, 'UTC')} up to, not including, ${dayText(answer.period_end, 'UTC')} (UTC)`,
    rows: [
      {
        key: 'cost',
        label: 'Recorded cost',
        text: unpriced > 0 ? `At least ${cost}` : cost,
      },
      { key: 'label', label: 'Of that, reading equipment labels', text: label },
      { key: 'ceiling', label: 'Monthly ceiling', text: ceiling },
      { key: 'calls', label: 'Provider answers recorded', text: String(answer.calls) },
      { key: 'unpriced', label: 'Of those, with no price', text: String(unpriced) },
      {
        key: 'unanswered',
        label: 'Label photos sent with no recorded answer, counted at the most each can cost',
        text: String(answer.unanswered_calls),
      },
      { key: 'input', label: 'Units the provider read', text: String(answer.input_units) },
      { key: 'output', label: 'Units the provider wrote', text: String(answer.output_units) },
    ],
    floor:
      unpriced > 0
        ? `${String(unpriced)} recorded ${unpriced === 1 ? 'answer has' : 'answers have'} no price, so ${unpriced === 1 ? 'its' : 'their'} cost is unknown and is not in the figure: the recorded cost is a floor.`
        : undefined,
    reached:
      answer.monthly_ceiling_micro_usd > 0 &&
      answer.cost_micro_usd >= answer.monthly_ceiling_micro_usd
        ? 'The recorded cost has reached the monthly ceiling.'
        : undefined,
  };
}
