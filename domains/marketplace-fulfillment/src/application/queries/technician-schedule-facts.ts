import type { AvailabilityWindowRecord, ServiceRequest } from '../../domain/aggregates/model.js';
import { SCHEDULING_POLICY_NAME, schedulingPolicy } from '../../policies/scheduling.js';
import { type FulfillmentRuntime, previewPolicy } from '../commands/runtime.js';
import { arrivalMinutesOf, schedulingAsk } from '../commands/scheduling-context.js';
import type { RegionTimeZonePort } from '../ports/region-time-zone.js';

/**
 * What a technician needs to place an arrival window (FIX-TECH-020 lead ruling; gaps G-TECH-020-1
 * and 2), read AFTER Fulfillment's read transaction closed (FIX-FUL-007 review M3). The job list
 * states both; the technician's single appointment read states the zone only (review m1):
 *
 * - `arrival_window_minutes`: the decided arrival length of the scheduling version that applies to
 *   the request's stored geography scope, asked exactly as the scheduling command asks it: the
 *   command's own context builder (`schedulingAsk` over the homeowner's stored windows at the
 *   request's submission time), Trust & Risk's PREVIEW (nothing recorded, ADR-0010 PE-22), then the
 *   decided-values read of the version the preview named (`valuesOf`, the command's
 *   `valuesOfDecision` source) read by the command's own `arrivalMinutesOf`. One preview per DISTINCT
 *   scope and one values read per distinct version, whatever the page length. `null` when the request
 *   holds no scope, the context is refused, no version is active, the source fails or the value is
 *   not a number: the command would refuse then too (`FULFILLMENT_BOOKING_POLICY_UNAVAILABLE` or
 *   `FULFILLMENT_POLICY_UNAVAILABLE`). It is also `null` when that version DENIES this request (its
 *   stored windows too soon, too far or too short: review M1), computed by the policy's own pure
 *   `evaluate`: no start could then be accepted, so none is offered.
 * - `time_zone`: the IANA zone of the request's service region through the declared port, one call
 *   per page or read; `null` when the request has no region, the port is absent or fails, or the
 *   region is unknown. Display only.
 */

export interface ScheduleFactsInput {
  readonly request: ServiceRequest;
  readonly windows: readonly AvailabilityWindowRecord[];
}

/** A stable text of a JSON value (keys sorted), so equal scopes group together. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

type Values = Awaited<ReturnType<NonNullable<FulfillmentRuntime['policy']>['valuesOf']>>;

/**
 * The version that applies to a scope and its decided values, resolved with ONE preview (the first
 * request of the scope whose stored windows the command could ask about) and one values read per
 * version. `undefined`: this request cannot be asked (its windows are refused by `windowStats`, or
 * the context schema refuses them, review note): the next request of the scope asks instead.
 */
async function versionValues(
  runtime: FulfillmentRuntime,
  entry: ScheduleFactsInput,
  versions: Map<string, Promise<Values | null>>,
): Promise<Values | null | undefined> {
  let ask;
  try {
    ask = schedulingAsk(entry.request, entry.windows, entry.request.requestedAt);
  } catch {
    return undefined;
  }
  if (ask === null) return null;
  const answer = await previewPolicy(runtime, {
    policyName: SCHEDULING_POLICY_NAME,
    request: entry.request,
    scope: ask.scope,
    context: ask.context,
  });
  if (answer.kind === 'CONTEXT_INVALID') return undefined;
  if (answer.kind !== 'DECIDED') return null;
  const port = runtime.policy;
  if (port === undefined) return null;
  const decision = answer.decision;
  const key = `${decision.policyName}@${decision.policyVersion}`;
  let read = versions.get(key);
  if (read === undefined) {
    read = port.valuesOf(decision).then(
      (values) => values,
      () => null,
    );
    versions.set(key, read);
  }
  return read;
}

/**
 * The arrival length for ONE request under the values of its scope's version (review M1): the
 * schedule command refuses a request whose stored windows the version denies (too soon, too far,
 * too short: fixed for the request, whatever start is chosen), so the length is stated only when the
 * version ALLOWS this request. The outcome is computed by the scheduling policy's own pure
 * `evaluate` over the command's own context (`schedulingAsk`): the same function Trust & Risk runs
 * for the preview and the command, never a second rule. Anything else is null.
 */
function arrivalFor(entry: ScheduleFactsInput, values: Values): number | null {
  let ask;
  try {
    ask = schedulingAsk(entry.request, entry.windows, entry.request.requestedAt);
  } catch {
    return null;
  }
  if (ask === null) return null;
  let outcome: string;
  try {
    outcome = (
      schedulingPolicy.evaluate as (context: unknown, values: unknown) => { outcome: string }
    )(ask.context, values).outcome;
  } catch {
    return null;
  }
  return outcome === 'allow' ? (arrivalMinutesOf(values) ?? null) : null;
}

/**
 * The arrival length per request id: one preview per distinct scope, one values read per version,
 * then the policy's own evaluation per request (pure, no call).
 */
export async function arrivalMinutesByRequest(
  runtime: FulfillmentRuntime,
  entries: readonly ScheduleFactsInput[],
): Promise<ReadonlyMap<string, number | null>> {
  const byScope = new Map<string, ScheduleFactsInput[]>();
  const out = new Map<string, number | null>();
  for (const entry of entries) {
    if (entry.request.geographyScope === null) {
      out.set(entry.request.id, null);
      continue;
    }
    const key = canonical(entry.request.geographyScope);
    const group = byScope.get(key);
    if (group === undefined) byScope.set(key, [entry]);
    else group.push(entry);
  }
  const versions = new Map<string, Promise<Values | null>>();
  for (const group of byScope.values()) {
    let values: Values | null = null;
    for (const entry of group) {
      const found = await versionValues(runtime, entry, versions);
      if (found !== undefined) {
        values = found;
        break;
      }
    }
    for (const entry of group) {
      out.set(entry.request.id, values === null ? null : arrivalFor(entry, values));
    }
  }
  return out;
}

/** The zone per service region id: one port call for every region asked; failure is "unknown". */
export async function timeZonesByRegion(
  port: RegionTimeZonePort | undefined,
  regionIds: readonly (string | null)[],
): Promise<ReadonlyMap<string, string>> {
  const ids = [...new Set(regionIds.filter((id): id is string => id !== null))];
  if (port === undefined || ids.length === 0) return new Map();
  try {
    return await port.timeZonesOf(ids);
  } catch {
    return new Map();
  }
}
