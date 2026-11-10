import { definePolicy } from '@fixora/platform-policy';

import { integerField, stringField } from './context-reader.js';

/**
 * The booking rules (founder round 12, OD-W4-04 A and OD-W4-12 A; ADR-0010 PE-17, PE-25; FIX-FUL-002
 * plan section 6): which trades are bookable (standard urgency only), the length of the arrival
 * window, how far ahead and how far out a homeowner window may start (a rolling clock from the
 * submission time: lead ruling 2026-11-10), and how often each side may reschedule. Structure only:
 * every number and the trade list is a parameter of a Trust & Risk policy version. With no active
 * version the booking is refused (fail closed).
 *
 * The context carries an urgency word and minute counts: no identifier, no address, no name
 * (PE-25; a context string must be an enumeration, so the trade code cannot be one). Whether the
 * request's trade is on `bookableTradeCodes` is therefore decided by the command against the values
 * of the decided version (`readDecidedPolicyValues`); the policy refuses a version that lists no
 * trade at all. The reschedule count is optional because only a reschedule supplies it.
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'urgency',
    'windowCount',
    'earliestStartMinutesAhead',
    'latestStartMinutesAhead',
    'shortestWindowMinutes',
  ],
  properties: {
    urgency: { type: 'string', enum: ['STANDARD', 'URGENT', 'EMERGENCY'] },
    windowCount: { type: 'integer', minimum: 0, maximum: 100 },
    earliestStartMinutesAhead: { type: 'integer', minimum: -1000000, maximum: 1000000 },
    latestStartMinutesAhead: { type: 'integer', minimum: -1000000, maximum: 1000000 },
    shortestWindowMinutes: { type: 'integer', minimum: 0, maximum: 1000000 },
    rescheduleCountBySide: { type: 'integer', minimum: 0, maximum: 1000 },
  },
};

export const schedulingPolicy = definePolicy({
  name: 'fulfillment.scheduling',
  owner: 'marketplace-fulfillment',
  description:
    'Whether a booking is allowed: the trade is bookable, the urgency is standard, the homeowner windows lie inside the lead time and horizon and hold an arrival window, and the reschedule allowance is not used up.',
  parameters: {
    bookableTradeCodes: 'string-list',
    arrivalWindowMinutes: 'integer',
    leadDays: 'integer',
    horizonDays: 'integer',
    maxReschedulesPerSide: 'integer',
  },
  reasons: [
    'BOOKING_ALLOWED',
    'TRADE_NOT_BOOKABLE',
    'URGENCY_NOT_SUPPORTED',
    'NO_WINDOWS',
    'TOO_SOON',
    'TOO_FAR',
    'WINDOW_TOO_SHORT',
    'RESCHEDULE_LIMIT_REACHED',
    'VALUES_INVALID',
  ],
  evaluate: (context, values) => {
    if (
      values.arrivalWindowMinutes < 1 ||
      values.leadDays < 0 ||
      values.horizonDays < values.leadDays ||
      values.maxReschedulesPerSide < 0
    ) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    const windows = integerField(context, 'windowCount');
    const earliest = integerField(context, 'earliestStartMinutesAhead');
    const latest = integerField(context, 'latestStartMinutesAhead');
    const shortest = integerField(context, 'shortestWindowMinutes');
    if (
      windows === undefined ||
      earliest === undefined ||
      latest === undefined ||
      shortest === undefined
    ) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    if (values.bookableTradeCodes.length === 0) {
      return { outcome: 'deny', reasons: ['TRADE_NOT_BOOKABLE'] };
    }
    if (stringField(context, 'urgency') !== 'STANDARD') {
      return { outcome: 'deny', reasons: ['URGENCY_NOT_SUPPORTED'] };
    }
    if (windows < 1) return { outcome: 'deny', reasons: ['NO_WINDOWS'] };
    if (earliest < values.leadDays * 1440) return { outcome: 'deny', reasons: ['TOO_SOON'] };
    if (latest > values.horizonDays * 1440) return { outcome: 'deny', reasons: ['TOO_FAR'] };
    if (shortest < values.arrivalWindowMinutes) {
      return { outcome: 'deny', reasons: ['WINDOW_TOO_SHORT'] };
    }
    const rescheduled = integerField(context, 'rescheduleCountBySide');
    if (rescheduled !== undefined && rescheduled >= values.maxReschedulesPerSide) {
      return { outcome: 'deny', reasons: ['RESCHEDULE_LIMIT_REACHED'] };
    }
    return { outcome: 'allow', reasons: ['BOOKING_ALLOWED'] };
  },
});

/** The policy name the booking commands evaluate. */
export const SCHEDULING_POLICY_NAME = 'fulfillment.scheduling';
