import { definePolicy } from '@fixora/platform-policy';
import type { JsonValue } from '@fixora/shared-types';

/**
 * The homeowner's booking blocks (founder round 20, OD-W4-17: a morning and an afternoon block per
 * day; ADR-0010 PE-17, PE-25; FIX-FUL-006 plan D-1, D-2). Structure only: the hours of the two
 * blocks and the weekdays offered are parameters of a Trust & Risk policy version, scoped by
 * geography so they can differ per region; nothing here is one. With no active version no booking
 * offer is made and every booking is refused (fail closed).
 *
 * A separate policy, not a parameter of `fulfillment.scheduling`: that definition is frozen from its
 * first merge (`ARCH_POLICY_DEFINITION_SNAPSHOT`). Lead time, horizon, arrival length and the
 * bookable trades stay there; this policy decides only whether each window is exactly one block.
 *
 * The context carries each window's local wall-clock facts in the property's zone, computed by the
 * domain (`blockContextOf`): a weekday word and minute counts, no identifier, no instant, no zone
 * (PE-25; the policy stays pure, PE-23). Asked with no windows, a usable version answers
 * `NO_WINDOWS` (the booking offer's question "is a version with valid values active here?").
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['windows'],
  properties: {
    windows: {
      type: 'array',
      minItems: 0,
      maxItems: 20,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['weekday', 'startMinute', 'endMinute', 'wallClockExact'],
        properties: {
          weekday: { type: 'string', enum: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] },
          startMinute: { type: 'integer', minimum: 0, maximum: 1439 },
          endMinute: { type: 'integer', minimum: 0, maximum: 1000000 },
          wallClockExact: { type: 'boolean' },
        },
      },
    },
  },
};

const DAYS: readonly string[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

interface Facts {
  readonly weekday: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly wallClockExact: boolean;
}

/** The windows of a context already validated against `contextSchema`; `undefined` for anything else. */
function windowsOf(context: JsonValue): readonly Facts[] | undefined {
  if (typeof context !== 'object' || context === null || Array.isArray(context)) return undefined;
  const list = (context as Readonly<Record<string, JsonValue>>).windows;
  if (!Array.isArray(list)) return undefined;
  const out: Facts[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined;
    const record = item as Readonly<Record<string, JsonValue>>;
    const { weekday, startMinute, endMinute, wallClockExact } = record;
    if (
      typeof weekday !== 'string' ||
      typeof startMinute !== 'number' ||
      typeof endMinute !== 'number' ||
      typeof wallClockExact !== 'boolean'
    ) {
      return undefined;
    }
    out.push({ weekday, startMinute, endMinute, wallClockExact });
  }
  return out;
}

export const bookingBlocksPolicy = definePolicy({
  name: 'fulfillment.booking-blocks',
  owner: 'marketplace-fulfillment',
  description:
    'Whether each availability window a homeowner sends is exactly one offered block: the morning or the afternoon block of an offered weekday, in the local time of the property region.',
  parameters: {
    morningStartMinute: 'integer',
    morningEndMinute: 'integer',
    afternoonStartMinute: 'integer',
    afternoonEndMinute: 'integer',
    offeredWeekdays: 'string-list',
  },
  reasons: ['BLOCKS_MATCH', 'WINDOW_NOT_OFFERED', 'NO_WINDOWS', 'VALUES_INVALID'],
  evaluate: (context, values) => {
    const days = values.offeredWeekdays;
    if (
      values.morningStartMinute < 0 ||
      values.morningStartMinute >= values.morningEndMinute ||
      values.morningEndMinute > values.afternoonStartMinute ||
      values.afternoonStartMinute >= values.afternoonEndMinute ||
      values.afternoonEndMinute > 1440 ||
      days.length === 0 ||
      !days.every((day) => DAYS.includes(day)) ||
      new Set(days).size !== days.length
    ) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    const windows = windowsOf(context);
    if (windows === undefined) return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    if (windows.length === 0) return { outcome: 'deny', reasons: ['NO_WINDOWS'] };
    const isBlock = (w: Facts): boolean =>
      w.wallClockExact &&
      days.includes(w.weekday) &&
      ((w.startMinute === values.morningStartMinute && w.endMinute === values.morningEndMinute) ||
        (w.startMinute === values.afternoonStartMinute &&
          w.endMinute === values.afternoonEndMinute));
    return windows.every(isBlock)
      ? { outcome: 'allow', reasons: ['BLOCKS_MATCH'] }
      : { outcome: 'deny', reasons: ['WINDOW_NOT_OFFERED'] };
  },
});

/** The policy name the create command evaluates and the booking offer previews. */
export const BOOKING_BLOCKS_POLICY_NAME = 'fulfillment.booking-blocks';
