import type { ServiceRequest } from '../../domain/aggregates/model.js';
import {
  type TimeWindow,
  earliestArrival,
  overlaps,
  refuseAppointmentWindow,
  windowStats,
} from '../../domain/state-machines/windows.js';
import type { PolicyValues } from '../ports/policy.js';

/**
 * What the scheduling commands ask the `fulfillment.scheduling` policy, built in ONE place for the
 * commands and for the visit allowance that tells a viewer what the commands would accept (FIX-FUL-007
 * review m2). Pure: no clock, no database.
 */
export interface SchedulingAsk {
  /** The geography scope stored with the request at booking (never re-derived, F1). */
  readonly scope: Readonly<Record<string, unknown>>;
  readonly context: Readonly<Record<string, unknown>>;
}

/**
 * The scope and context of a scheduling evaluation: urgency `STANDARD`, the statistics of `windows`
 * measured from `at`, and the side's reschedule count when a reschedule asks. `null` when the request
 * holds no scope (the commands then refuse `FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`). An empty,
 * oversized or disordered set of windows is a `TypeError` (`windowStats`).
 */
export function schedulingAsk(
  request: Pick<ServiceRequest, 'geographyScope'>,
  windows: readonly TimeWindow[],
  at: Date,
  rescheduleCount?: number,
): SchedulingAsk | null {
  if (request.geographyScope === null) return null;
  return Object.freeze({
    scope: request.geographyScope,
    context: Object.freeze({
      urgency: 'STANDARD',
      ...windowStats(at, windows),
      ...(rescheduleCount === undefined ? {} : { rescheduleCountBySide: rescheduleCount }),
    }),
  });
}

/**
 * FIX-FUL-006 plan D-5: the `fulfillment.scheduling` context of a booking, the urgency asked and the
 * statistics of `windows` measured from `at`. The ONE builder of the create command's evaluation and
 * of the booking offer's local judgement of each block. An empty set is the offer's question "is a
 * usable version active?" (the policy answers `NO_WINDOWS` when every window-independent check
 * passes); otherwise `windowStats` applies (a disordered or oversized set is a `TypeError`).
 */
export function schedulingContextOf(
  urgency: string,
  at: Date,
  windows: readonly TimeWindow[],
): Readonly<Record<string, unknown>> {
  if (windows.length === 0) {
    return Object.freeze({
      urgency,
      windowCount: 0,
      earliestStartMinutesAhead: 0,
      latestStartMinutesAhead: 0,
      shortestWindowMinutes: 0,
    });
  }
  return Object.freeze({ urgency, ...windowStats(at, windows) });
}

/** The decided arrival-window length, or `undefined` when the version does not hold a number. */
export function arrivalMinutesOf(values: PolicyValues): number | undefined {
  const arrival: unknown = values.arrivalWindowMinutes;
  return typeof arrival === 'number' ? arrival : undefined;
}

/**
 * Whether `window` overlaps one of the technician's live appointments other than `except` (the
 * overlap pre-check of the scheduling commands, under the calendar lock; the database constraint is
 * the backstop).
 */
export function calendarClash(
  window: TimeWindow,
  live: readonly {
    readonly id: string;
    readonly windowStartsAt: Date | null;
    readonly windowEndsAt: Date | null;
  }[],
  except: readonly string[],
): boolean {
  return live.some(
    (a) =>
      !except.includes(a.id) &&
      a.windowStartsAt !== null &&
      a.windowEndsAt !== null &&
      overlaps(window, { startsAt: a.windowStartsAt, endsAt: a.windowEndsAt }),
  );
}

/**
 * FIX-FUL-007 M2: whether ANY window exists that the TECHNICIAN reschedule of `appointmentId` would
 * accept at `now`: exactly the policy's arrival length, starting at or after `now`, inside one
 * homeowner window and one declared availability window, and clashing with no other live appointment
 * of the technician. The candidate is found with the domain's `earliestArrival` and then judged by the
 * command's own predicates (`refuseAppointmentWindow`, `calendarClash`), so the answer can only be
 * "yes" for a window the command itself would take at the same `now`.
 */
export function technicianWindowExists(input: {
  readonly appointmentId: string;
  readonly arrivalMinutes: number;
  readonly now: Date;
  readonly homeowner: readonly TimeWindow[];
  readonly technician: readonly TimeWindow[];
  readonly live: readonly {
    readonly id: string;
    readonly windowStartsAt: Date | null;
    readonly windowEndsAt: Date | null;
  }[];
}): boolean {
  const busy = input.live
    .filter((a) => a.id !== input.appointmentId)
    .flatMap((a) =>
      a.windowStartsAt === null || a.windowEndsAt === null
        ? []
        : [{ startsAt: a.windowStartsAt, endsAt: a.windowEndsAt }],
    );
  const start = earliestArrival({
    homeowner: input.homeowner,
    technician: input.technician,
    busy,
    notBefore: input.now,
    arrivalMinutes: input.arrivalMinutes,
  });
  if (start === null) return false;
  const window = {
    startsAt: start,
    endsAt: new Date(start.getTime() + input.arrivalMinutes * 60_000),
  };
  return (
    refuseAppointmentWindow({
      window,
      arrivalMinutes: input.arrivalMinutes,
      now: input.now,
      homeowner: input.homeowner,
      technician: input.technician,
    }) === null && !calendarClash(window, input.live, [input.appointmentId])
  );
}
