import { type ParameterSpec, type PolicyDefinition, readVersion } from '@fixora/platform-policy';

import {
  type BlockValues,
  type BlockWindow,
  type DayPart,
  blockContextOf,
  blockWindows,
} from '../../domain/state-machines/booking-blocks.js';
import { MAX_WINDOWS_PER_REQUEST, type TimeWindow } from '../../domain/state-machines/windows.js';
import { BOOKING_BLOCKS_POLICY_NAME, bookingBlocksPolicy } from '../../policies/booking-blocks.js';
import { SCHEDULING_POLICY_NAME, schedulingPolicy } from '../../policies/scheduling.js';
import { schedulingContextOf } from '../commands/scheduling-context.js';
import { regionZoneOf } from '../commands/region-zone.js';
import { type FulfillmentRuntime, previewPolicy } from '../commands/runtime.js';
import type { PolicyValues } from '../ports/policy.js';

/**
 * `GetBookingOffer` (FIX-FUL-006 plan D-5, D-6): what a homeowner may book from a published result,
 * computed from the two policy versions active for the property's geography and nothing else. A
 * read: it previews (ADR-0010 PE-22, nothing recorded) and never writes.
 *
 * The offer never promises what `createServiceRequest` refuses. The command evaluates
 * `fulfillment.scheduling` over `schedulingContextOf(urgency, now, windows)` and
 * `fulfillment.booking-blocks` over `blockContextOf(windows, zone)`; the offer keeps exactly the
 * candidate blocks that the two definitions' own `evaluate` functions accept over the SAME context
 * builders, at the same instant, with the values of the SAME versions the previews named. Window
 * statistics are monotone (earliest, latest, shortest), so every subset of offered blocks is
 * accepted as a set. Every failure, absence or deny is `null`, with no reason (fail closed).
 */

/** The urgency a booking offers (OD-W4-12 A: standard only). Structural, not a value. */
export const OFFERED_URGENCY = 'STANDARD';

export interface BookingOfferInput {
  /** The trade the reviewer gave the published result (`readBookingCase`), or `null`: no offer. */
  readonly tradeCode: string | null;
  /** The PE-3 geography path the route read from Home Intelligence (S4). */
  readonly scope: unknown;
  /**
   * The property's service region (the route's property read): its zone comes through the declared
   * `RegionTimeZonePort`, the source the create command reads too; no region or no zone: no offer.
   */
  readonly serviceRegionId: string | null;
}

export interface OfferedWindowDto {
  readonly starts_at: string;
  readonly ends_at: string;
  readonly part_of_day: DayPart;
}

/** The offer without the property id (the route adds it: the route owns the property read). */
export interface BookingOfferDto {
  readonly trade_code: string;
  readonly urgency: string;
  readonly max_windows: number;
  readonly time_zone: string;
  readonly allowed_windows: readonly OfferedWindowDto[];
  /** OD-W4-08 open: no booking wording exists; always `null` (fail closed). */
  readonly notice: null;
}

/** The values of a version read against its definition: every declared parameter of its kind, or `undefined`. */
function typed<P extends ParameterSpec>(
  definition: PolicyDefinition<P>,
  version: string,
  values: PolicyValues,
): Readonly<Record<string, unknown>> | undefined {
  const reading = readVersion({ policy: definition.name, version, values }, definition);
  return reading.kind === 'resolved' ? reading.values : undefined;
}

type Judge = (window: TimeWindow) => boolean;

/** The two definitions' own judgement of ONE window at `now` (plan D-5). */
function judgeOf(input: {
  readonly now: Date;
  readonly zone: string;
  readonly scheduling: Readonly<Record<string, unknown>>;
  readonly blocks: Readonly<Record<string, unknown>>;
}): Judge {
  const evaluateScheduling = schedulingPolicy.evaluate as (
    context: unknown,
    values: unknown,
  ) => { readonly outcome: string };
  const evaluateBlocks = bookingBlocksPolicy.evaluate as (
    context: unknown,
    values: unknown,
  ) => { readonly outcome: string };
  return (window) =>
    evaluateScheduling(schedulingContextOf(OFFERED_URGENCY, input.now, [window]), input.scheduling)
      .outcome === 'allow' &&
    evaluateBlocks(blockContextOf([window], input.zone), input.blocks).outcome === 'allow';
}

/** A preview of `policyName` asked with no windows: the version's name when it is usable here. */
async function usableVersion(
  runtime: FulfillmentRuntime,
  policyName: string,
  scope: unknown,
  context: unknown,
): Promise<string | undefined> {
  const answer = await previewPolicy(runtime, {
    policyName,
    // a stand-in subject: no request exists yet (the create names its future id the same way)
    request: { id: runtime.newId() },
    scope,
    context,
  });
  if (answer.kind !== 'DECIDED') return undefined;
  const { decision } = answer;
  // asked with no windows, a version whose window-independent checks all pass answers NO_WINDOWS
  const usable =
    decision.outcome === 'deny' &&
    decision.reasonCodes.length === 1 &&
    decision.reasonCodes[0] === 'NO_WINDOWS';
  return usable ? decision.policyVersion : undefined;
}

async function valuesOf(
  runtime: FulfillmentRuntime,
  policyName: string,
  policyVersion: string,
): Promise<PolicyValues | undefined> {
  const port = runtime.policy;
  if (port === undefined) return undefined;
  try {
    return await port.valuesOf({ policyName, policyVersion });
  } catch {
    return undefined;
  }
}

/** The blocks of a version, checked by the definition's kinds. */
function blockValuesOf(values: Readonly<Record<string, unknown>>): BlockValues {
  return {
    morningStartMinute: values.morningStartMinute as number,
    morningEndMinute: values.morningEndMinute as number,
    afternoonStartMinute: values.afternoonStartMinute as number,
    afternoonEndMinute: values.afternoonEndMinute as number,
    offeredWeekdays: values.offeredWeekdays as readonly string[],
  };
}

/**
 * The blocks a homeowner may book now, in time order, or `null`. `now` is the runtime clock read
 * once, the instant the comparison test hands the create command.
 */
export async function bookingOffer(
  runtime: FulfillmentRuntime,
  input: BookingOfferInput,
): Promise<BookingOfferDto | null> {
  const { tradeCode } = input;
  if (tradeCode === null) return null;
  const regionZone = await regionZoneOf(runtime, input.serviceRegionId);
  if (regionZone.kind !== 'ZONE') return null;
  const timeZone = regionZone.zone;
  const now = runtime.clock();
  const empty = schedulingContextOf(OFFERED_URGENCY, now, []);
  const schedulingVersion = await usableVersion(
    runtime,
    SCHEDULING_POLICY_NAME,
    input.scope,
    empty,
  );
  if (schedulingVersion === undefined) return null;
  const blocksVersion = await usableVersion(runtime, BOOKING_BLOCKS_POLICY_NAME, input.scope, {
    windows: [],
  });
  if (blocksVersion === undefined) return null;
  const schedulingRaw = await valuesOf(runtime, SCHEDULING_POLICY_NAME, schedulingVersion);
  const blocksRaw = await valuesOf(runtime, BOOKING_BLOCKS_POLICY_NAME, blocksVersion);
  if (schedulingRaw === undefined || blocksRaw === undefined) return null;
  const scheduling = typed(schedulingPolicy, schedulingVersion, schedulingRaw);
  const blocks = typed(bookingBlocksPolicy, blocksVersion, blocksRaw);
  if (scheduling === undefined || blocks === undefined) return null;
  // the trade list is data of the decided version, checked exactly as the command checks it
  const bookable = scheduling.bookableTradeCodes;
  if (!Array.isArray(bookable) || !bookable.includes(tradeCode)) return null;

  const horizonDays = scheduling.horizonDays as number;
  // local dates from today through the date of the horizon's last instant; the judge drops what lies
  // outside. The scheduling context bounds a start at 1,000,000 minutes ahead (a later start is always
  // TOO_FAR), which bounds the dates whatever the version says
  const horizonMinutes = Math.max(0, Math.min(horizonDays * 1440, 1_000_000));
  const candidates: readonly BlockWindow[] = blockWindows({
    from: now,
    through: new Date(now.getTime() + horizonMinutes * 60_000),
    zone: timeZone,
    values: blockValuesOf(blocks),
  });
  const judge = judgeOf({ now, zone: timeZone, scheduling, blocks });
  const offered = candidates.filter(judge);
  if (offered.length === 0) return null;
  return Object.freeze({
    trade_code: tradeCode,
    urgency: OFFERED_URGENCY,
    max_windows: Math.min(offered.length, MAX_WINDOWS_PER_REQUEST),
    time_zone: timeZone,
    allowed_windows: Object.freeze(
      offered.map((w) =>
        Object.freeze({
          starts_at: w.startsAt.toISOString(),
          ends_at: w.endsAt.toISOString(),
          part_of_day: w.part,
        }),
      ),
    ),
    notice: null,
  });
}
