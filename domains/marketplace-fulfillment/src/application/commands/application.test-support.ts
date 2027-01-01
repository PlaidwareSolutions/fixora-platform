import { randomUUID } from 'node:crypto';

import { AppError, defineError } from '@fixora/platform-errors';
import { noActiveVersionError } from '@fixora/platform-policy';

import {
  bookingBlocksContextSchema,
  eligibilityFreshnessContextSchema,
  matchingContextSchema,
  schedulingContextSchema,
} from '../../contracts/application.js';
import { bookingBlocksPolicy } from '../../policies/booking-blocks.js';
import {
  contextSchema as unreachedHomeownerContextSchema,
  unreachedHomeownerPolicy,
} from '../../policies/unreached-homeowner.js';
import { eligibilityFreshnessPolicy } from '../../policies/eligibility-freshness.js';
import { matchingPolicy } from '../../policies/matching.js';
import { schedulingPolicy } from '../../policies/scheduling.js';
import type {
  FulfillmentPolicyPort,
  PolicyPreviewRequest,
  PolicyRequest,
  PolicyValues,
} from '../ports/policy.js';
import type { JobPartiesPort } from '../ports/job-parties.js';
import type { AssignmentWork } from '../../domain/value-objects/visit-work.js';

/**
 * Test-only fixtures shared by the Fulfillment application suites (Parts A and B): the policy port
 * runs the REAL policy definitions over fixture values (test data only: a production version is
 * entered by an operator, ADR-0010 PE-21), so a decision here is the decision the real source would
 * give. Not part of the build.
 */
export const NOW = new Date('2026-11-10T12:00:00Z');
export const at = (iso: string) => new Date(iso);

export const FIXTURE = {
  'fulfillment.matching': {
    offerExpiryMinutes: 120,
    maxSimultaneousOffers: 1,
    maxCandidatesTried: 3,
    orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
  },
  'fulfillment.scheduling': {
    bookableTradeCodes: ['PLUMBING'],
    arrivalWindowMinutes: 120,
    leadDays: 1,
    horizonDays: 14,
    maxReschedulesPerSide: 2,
  },
  'fulfillment.eligibility-freshness': { eligibilityFindingMaxAgeSeconds: 300 },
  // FIX-FUL-006: TEST DATA in the shape OD-W4-17 decided (a morning and an afternoon block); the
  // numbers are the owner-accepted starting values, used here only as fixture data
  'fulfillment.booking-blocks': {
    morningStartMinute: 480,
    morningEndMinute: 720,
    afternoonStartMinute: 720,
    afternoonEndMinute: 1020,
    offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
  },
  // G-FUL-002-1, Q7a: TEST DATA; nobody has decided these numbers
  'fulfillment.unreached-homeowner': {
    minimumAttempts: 2,
    minimumMinutesBetween: 30,
    minimumHoursSinceFirst: 24,
    placeholder: true,
  },
} as const;

export type Active = Partial<Record<keyof typeof FIXTURE, Record<string, unknown>>>;

export const DEFINITIONS = {
  'fulfillment.matching': matchingPolicy,
  'fulfillment.scheduling': schedulingPolicy,
  'fulfillment.eligibility-freshness': eligibilityFreshnessPolicy,
  'fulfillment.booking-blocks': bookingBlocksPolicy,
  'fulfillment.unreached-homeowner': unreachedHomeownerPolicy,
} as const;

export const CONTEXT_SCHEMAS = {
  'fulfillment.matching': matchingContextSchema,
  'fulfillment.scheduling': schedulingContextSchema,
  'fulfillment.eligibility-freshness': eligibilityFreshnessContextSchema,
  'fulfillment.booking-blocks': bookingBlocksContextSchema,
  'fulfillment.unreached-homeowner': unreachedHomeownerContextSchema,
} as const;

/** The closed JSON Schema subset of the committed context schemas: the real source refuses a context outside it. */
export function violatesSchema(schema: Record<string, unknown>, value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return true;
  const properties = schema.properties as Record<string, Record<string, unknown>>;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !(key in properties))) return true;
  if ((schema.required as string[]).some((key) => !(key in record))) return true;
  return Object.entries(record).some(([key, v]) => {
    const rule = properties[key] ?? {};
    if (rule.type === 'integer') {
      if (typeof v !== 'number' || !Number.isInteger(v)) return true;
      if (typeof rule.minimum === 'number' && v < rule.minimum) return true;
      if (typeof rule.maximum === 'number' && v > rule.maximum) return true;
      return false;
    }
    if (rule.type === 'array') {
      return !Array.isArray(v) || (typeof rule.maxItems === 'number' && v.length > rule.maxItems);
    }
    if (rule.type === 'string') {
      return typeof v !== 'string' || (Array.isArray(rule.enum) && !rule.enum.includes(v));
    }
    return false;
  });
}
export const CONTEXT_INVALID = defineError({
  code: 'POLICY_CONTEXT_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The policy context does not match its schema.',
  owner: 'FIX-RISK-002',
});

/** Key order does not matter (the stored jsonb reorders keys), as in the real source's comparison. */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v,
  );

export interface PolicyPortOptions {
  /** Only a version scoped exactly like this resolves; any other scope has no active version. */
  readonly matchScope?: unknown;
  readonly valuesFail?: boolean;
  /** The version label the decision names (`v<n>`); `v1` when absent. Read at every evaluation. */
  readonly version?: () => string;
  /** Called on every evaluation, before it answers. */
  readonly onEvaluate?: (request: PolicyRequest) => Promise<void> | void;
  /** FIX-FUL-007: compose a port without `preview` (an older adapter): the allowance must fail closed. */
  readonly noPreview?: boolean;
  /** FIX-TECH-020: called on every decided-values read (a test counts them). */
  readonly onValuesOf?: () => void;
}

export function policyPort(
  active: Active,
  options: PolicyPortOptions = {},
): FulfillmentPolicyPort & {
  readonly requests: PolicyRequest[];
  readonly previews: PolicyPreviewRequest[];
} {
  const requests: PolicyRequest[] = [];
  const previews: PolicyPreviewRequest[] = [];
  /** The fixture source's resolution and evaluation, shared by `evaluate` and `preview` (as in Trust & Risk). */
  const decide = (request: PolicyPreviewRequest) => {
    const name = request.policyName as keyof typeof FIXTURE;
    // the real source validates the context against the committed schema BEFORE anything else
    if (violatesSchema(CONTEXT_SCHEMAS[name], request.context)) {
      throw new AppError(CONTEXT_INVALID);
    }
    const values = active[name];
    if (
      values === undefined ||
      (options.matchScope !== undefined &&
        canonical(request.scope) !== canonical(options.matchScope))
    ) {
      throw noActiveVersionError();
    }
    const definition = DEFINITIONS[name];
    const result = (
      definition.evaluate as (c: unknown, v: unknown) => { outcome: string; reasons: string[] }
    )(request.context, values);
    return {
      policyName: request.policyName,
      policyVersion: options.version?.() ?? 'v1',
      outcome: result.outcome as 'allow' | 'deny' | 'review',
      reasonCodes: result.reasons,
    };
  };
  const preview = (request: PolicyPreviewRequest) => {
    previews.push(request);
    return Promise.resolve().then(() => decide(request));
  };
  return {
    requests,
    previews,
    evaluate: async (request) => {
      requests.push(request);
      await options.onEvaluate?.(request);
      return { decisionId: randomUUID(), ...decide(request) };
    },
    ...(options.noPreview === true ? {} : { preview }),
    valuesOf: (decision) => {
      options.onValuesOf?.();
      return options.valuesFail === true
        ? Promise.reject(new Error('values unreadable'))
        : Promise.resolve(active[decision.policyName as keyof typeof FIXTURE] as PolicyValues);
    },
  };
}

export const ALL: Active = { ...FIXTURE };
export const tech = (n: number) => `00000000-0000-4000-8000-00000000000${String(n)}`;
export const HOMEOWNER_WINDOW = {
  startsAt: at('2026-11-12T09:00:00Z'),
  endsAt: at('2026-11-12T17:00:00Z'),
};
export const SCOPE = { geography: {} };

/**
 * FIX-FUL-006: the zone of the fixture property and the two blocks of Thursday 2026-11-12 under the
 * fixture booking-blocks version (8 am to 12 pm and 12 pm to 5 pm in UTC, test data). A request made
 * through `createServiceRequest` must carry blocks; together they span the old fixture day, so the
 * existing timelines (technician availability, arrival order) hold. `HOMEOWNER_WINDOW` stays for
 * rows the suites seed directly.
 */
export const FIXTURE_ZONE = 'UTC';
/** The fixture property's service region (its zone is `FIXTURE_ZONE`) and a region in Chicago. */
export const FIXTURE_REGION = '00000000-0000-4000-8000-0000000000f6';
export const CHICAGO_REGION = '00000000-0000-4000-8000-0000000000c6';
/** The fixture zone port (FIX-TECH-020's `RegionTimeZonePort`): only the two fixture regions are known. */
export const FIXTURE_REGION_ZONES = Object.freeze({
  timeZonesOf: (ids: readonly string[]): Promise<ReadonlyMap<string, string>> => {
    const known = new Map([
      [FIXTURE_REGION, FIXTURE_ZONE],
      [CHICAGO_REGION, 'America/Chicago'],
    ]);
    return Promise.resolve(
      new Map(ids.flatMap((id) => (known.has(id) ? [[id, known.get(id) ?? '']] : []))),
    );
  },
});
export const MORNING_BLOCK = {
  startsAt: at('2026-11-12T08:00:00Z'),
  endsAt: at('2026-11-12T12:00:00Z'),
};
export const AFTERNOON_BLOCK = {
  startsAt: at('2026-11-12T12:00:00Z'),
  endsAt: at('2026-11-12T17:00:00Z'),
};
export const BOOKED_BLOCKS = [MORNING_BLOCK, AFTERNOON_BLOCK];

/**
 * FIX-FUL-007: the route's per-row scope in the domain suites (every row authorised, every action
 * permission held) and the household viewer with both homeowner action permissions.
 */
export const EVERY_ROW = (): Promise<
  ReadonlySet<'RESCHEDULE' | 'CANCEL' | 'MARK_EN_ROUTE' | 'MARK_ARRIVED'>
> => Promise.resolve(new Set(['RESCHEDULE', 'CANCEL', 'MARK_EN_ROUTE', 'MARK_ARRIVED'] as const));
export const householdViewer = (userId: string) => ({
  userId,
  permitted: new Set(['RESCHEDULE', 'CANCEL'] as const),
});

/** Nobody has a home, a company or a technician row: every person is a stranger to every job. */
export const strangersOnly: JobPartiesPort = {
  technician: () => Promise.resolve(null),
  isTechnicianOfContractor: () => Promise.resolve(false),
  organizationIdsOfUser: () => Promise.resolve([]),
  propertyIdsOfUser: () => Promise.resolve([]),
  activeTechniciansAmong: () => Promise.resolve([]),
};

/** What the route hands over for a request without a work order. */
export const NO_WORK = (): Promise<readonly AssignmentWork[]> => Promise.resolve([]);
