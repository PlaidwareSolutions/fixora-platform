import { randomUUID } from 'node:crypto';

import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { AppError, defineError } from '@fixora/platform-errors';
import { noActiveVersionError } from '@fixora/platform-policy';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  composeFulfillmentApplication,
  eligibilityFreshnessContextSchema,
  matchingContextSchema,
  schedulingContextSchema,
} from '../../contracts/application.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { declineOffer } from '../../domain/state-machines/job-offer-operations.js';
import type { EligibilityFinding } from '../../domain/state-machines/eligibility.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { jobOfferRepository } from '../../infrastructure/repositories/job-offer-repository.js';
import { serviceRequestRepository } from '../../infrastructure/repositories/service-request-repository.js';
import { eligibilityFreshnessPolicy } from '../../policies/eligibility-freshness.js';
import { matchingPolicy } from '../../policies/matching.js';
import { schedulingPolicy } from '../../policies/scheduling.js';
import type { CandidateAssessment, CandidatePoolPort } from '../ports/candidate-pool.js';
import type { FulfillmentPolicyPort, PolicyRequest, PolicyValues } from '../ports/policy.js';
import type { TransitionSink } from '../ports/transition-sink.js';

/**
 * FIX-FUL-002 Part A against a real PostgreSQL. The policy port runs the REAL policy definitions
 * over fixture values (test data only: a production version is entered by an operator, ADR-0010
 * PE-21), so a decision here is the decision the real source would give. The pool port is a fake
 * the test scripts per technician.
 */
const NOW = new Date('2026-11-10T12:00:00Z');
const at = (iso: string) => new Date(iso);

const FIXTURE = {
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
} as const;

type Active = Partial<Record<keyof typeof FIXTURE, Record<string, unknown>>>;

const DEFINITIONS = {
  'fulfillment.matching': matchingPolicy,
  'fulfillment.scheduling': schedulingPolicy,
  'fulfillment.eligibility-freshness': eligibilityFreshnessPolicy,
} as const;

const CONTEXT_SCHEMAS = {
  'fulfillment.matching': matchingContextSchema,
  'fulfillment.scheduling': schedulingContextSchema,
  'fulfillment.eligibility-freshness': eligibilityFreshnessContextSchema,
} as const;

/** The closed JSON Schema subset of the committed context schemas: the real source refuses a context outside it. */
function violatesSchema(schema: Record<string, unknown>, value: unknown): boolean {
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
    if (rule.type === 'string') {
      return typeof v !== 'string' || (Array.isArray(rule.enum) && !rule.enum.includes(v));
    }
    return false;
  });
}
const CONTEXT_INVALID = defineError({
  code: 'POLICY_CONTEXT_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The policy context does not match its schema.',
  owner: 'FIX-RISK-002',
});

/** Key order does not matter (the stored jsonb reorders keys), as in the real source's comparison. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v,
  );

interface PolicyPortOptions {
  /** Only a version scoped exactly like this resolves; any other scope has no active version. */
  readonly matchScope?: unknown;
  readonly valuesFail?: boolean;
  /** Called on every evaluation, before it answers. */
  readonly onEvaluate?: (request: PolicyRequest) => Promise<void> | void;
}

function policyPort(
  active: Active,
  options: PolicyPortOptions = {},
): FulfillmentPolicyPort & { readonly requests: PolicyRequest[] } {
  const requests: PolicyRequest[] = [];
  return {
    requests,
    evaluate: async (request) => {
      requests.push(request);
      await options.onEvaluate?.(request);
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
        decisionId: randomUUID(),
        policyName: request.policyName,
        policyVersion: 'v1',
        outcome: result.outcome as 'allow' | 'deny' | 'review',
        reasonCodes: result.reasons,
      };
    },
    valuesOf: (decision) =>
      options.valuesFail === true
        ? Promise.reject(new Error('values unreadable'))
        : Promise.resolve(active[decision.policyName as keyof typeof FIXTURE] as PolicyValues),
  };
}

const ALL: Active = { ...FIXTURE };
const tech = (n: number) => `00000000-0000-4000-8000-00000000000${String(n)}`;
const HOMEOWNER_WINDOW = {
  startsAt: at('2026-11-12T09:00:00Z'),
  endsAt: at('2026-11-12T17:00:00Z'),
};
const SCOPE = { geography: {} };

describe('FIX-FUL-002 Part A: requests, candidates and serial offers', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  // as the API pipeline or a job runs it: inside a unit of work (audit needs its correlation)
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ request_id: `req-${randomUUID()}`, correlation_id: randomUUID() }, () =>
      bare(work),
    );
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
    level: 'debug',
  });
  const user = (id = randomUUID()) => ({ type: 'user' as const, userId: id });
  const job = () => ({ type: 'system' as const, id: systemActorId('fulfillment.matching-job') });

  interface Harness {
    readonly app: ReturnType<typeof composeFulfillmentApplication>;
    readonly records: TransitionRecord[][];
    readonly policy: ReturnType<typeof policyPort>;
  }
  function harness(options: {
    active?: Active;
    pool?: CandidatePoolPort | undefined;
    noPool?: boolean;
    policyOptions?: PolicyPortOptions;
    clock?: () => Date;
  }): Harness {
    const records: TransitionRecord[][] = [];
    const sink: TransitionSink = {
      kind: 'PENDING',
      record: (_tx, list) => {
        records.push([...list]);
        return Promise.resolve();
      },
    };
    const policy = policyPort(options.active ?? ALL, options.policyOptions);
    const app = composeFulfillmentApplication({
      logger,
      database: db(),
      policy,
      ...(options.noPool === true ? {} : { pool: options.pool ?? pool(() => []) }),
      transitions: sink,
      clock: options.clock ?? (() => NOW),
    });
    return { app, records, policy };
  }

  function pool(make: (technicianId?: string) => CandidateAssessment[] | Error): CandidatePoolPort {
    return {
      assess: (request) => {
        const answer = make();
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve(
          answer.map((a) => ({
            ...a,
            finding: { ...a.finding, serviceRequestId: request.serviceRequestId },
          })),
        );
      },
      assessOne: (request, technicianId) => {
        const answer = make(technicianId);
        if (answer instanceof Error) return Promise.reject(answer);
        const found = answer.find((a) => a.finding.technicianId === technicianId);
        return Promise.resolve(
          found === undefined
            ? null
            : {
                ...found,
                finding: { ...found.finding, serviceRequestId: request.serviceRequestId },
              },
        );
      },
    };
  }

  const finding = (
    n: number,
    outcome: 'ELIGIBLE' | 'INELIGIBLE' = 'ELIGIBLE',
    evaluatedAt: Date = NOW,
  ): EligibilityFinding => ({
    technicianId: tech(n),
    serviceRequestId: randomUUID(),
    outcome,
    blocks: outcome === 'ELIGIBLE' ? [] : ['CREDENTIAL'],
    evaluatedAt,
  });
  const available = (startIso: string, endIso: string) => [
    { startsAt: at(startIso), endsAt: at(endIso) },
  ];
  const assess = (
    n: number,
    outcome: 'ELIGIBLE' | 'INELIGIBLE' = 'ELIGIBLE',
    window = available('2026-11-12T08:00:00Z', '2026-11-12T18:00:00Z'),
    evaluatedAt: Date = NOW,
  ): CandidateAssessment => ({ finding: finding(n, outcome, evaluatedAt), availability: window });

  async function create(h: Harness, requester = randomUUID(), scope: unknown = SCOPE) {
    const result = await inTx((tx) =>
      h.app.commands.createServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: [HOMEOWNER_WINDOW],
        postalCode: '77406',
        scope,
      }),
    );
    return { id: result.aggregateId, requester };
  }
  const matching = async (h: Harness, id: string) => {
    await inTx((tx) =>
      h.app.commands.startMatching(tx, { actor: job(), operationId: randomUUID(), requestId: id }),
    );
  };
  const generate = (h: Harness, id: string) =>
    inTx((tx) =>
      h.app.commands.generateMatchCandidates(tx, {
        actor: job(),
        operationId: randomUUID(),
        requestId: id,
      }),
    );
  const offer = (h: Harness, id: string) =>
    inTx((tx) =>
      h.app.commands.offerJob(tx, {
        actor: job(),
        operationId: randomUUID(),
        requestId: id,
      }),
    );
  const candidatesOf = (h: Harness, id: string) => h.app.queries.getMatchCandidates(id);
  const offersOf = (id: string) => inTx((tx) => jobOfferRepository.listOffersForRequest(tx, id));

  // ---- CreateServiceRequest ------------------------------------------------------------------

  test('with no active scheduling policy a booking is refused and nothing is written', async () => {
    const h = harness({ active: {} });
    const operationId = randomUUID();
    const error = await appRejection(
      inTx((tx) =>
        h.app.commands.createServiceRequest(tx, {
          actor: user(),
          operationId,
          propertyId: randomUUID(),
          diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
          urgency: 'STANDARD',
          windows: [HOMEOWNER_WINDOW],
          postalCode: '77406',
          scope: SCOPE,
        }),
      ),
    );
    expect(error.code).toBe('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE');
    const rows = await db().transaction((tx) =>
      tx.query('SELECT 1 FROM fulfillment.service_requests WHERE id = $1', [operationId]),
    );
    expect(rows.rows).toHaveLength(0);
  });

  test('a booking is created with its windows and a recorded policy decision', async () => {
    const h = harness({});
    const { id } = await create(h);
    const rows = await db().transaction(async (tx) => ({
      windows: await tx.query(
        'SELECT 1 FROM fulfillment.request_availability_windows WHERE service_request_id = $1',
        [id],
      ),
      decisions: await tx.query(
        'SELECT policy_name, policy_version FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
        [id],
      ),
    }));
    expect(rows.windows.rows).toHaveLength(1);
    expect(rows.decisions.rows).toEqual([
      { policy_name: 'fulfillment.scheduling', policy_version: 1 },
    ]);
    expect(h.records).toHaveLength(1);
  });

  test.each([
    [
      'a trade not on the bookable list',
      { tradeCode: 'ROOFING' },
      'FULFILLMENT_TRADE_NOT_BOOKABLE',
    ],
    ['a case that is not ready', { status: 'DRAFT' }, 'FULFILLMENT_TRADE_NOT_BOOKABLE'],
  ])('%s is refused', async (_name, diagnosis, code) => {
    const h = harness({});
    const error = await appRejection(
      inTx((tx) =>
        h.app.commands.createServiceRequest(tx, {
          actor: user(),
          operationId: randomUUID(),
          propertyId: randomUUID(),
          diagnosis: {
            caseId: randomUUID(),
            status: 'CUSTOMER_DECISION',
            tradeCode: 'PLUMBING',
            ...diagnosis,
          },
          urgency: 'STANDARD',
          windows: [HOMEOWNER_WINDOW],
          postalCode: '77406',
          scope: SCOPE,
        }),
      ),
    );
    expect(error.code).toBe(code);
  });

  test('urgent work and windows inside the lead time or past the horizon are refused', async () => {
    const h = harness({});
    const base = {
      actor: user(),
      propertyId: randomUUID(),
      diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
      postalCode: '77406',
      scope: SCOPE,
    };
    const run = (urgency: string, window: { startsAt: Date; endsAt: Date }) =>
      appRejection(
        inTx((tx) =>
          h.app.commands.createServiceRequest(tx, {
            ...base,
            operationId: randomUUID(),
            urgency,
            windows: [window],
          }),
        ),
      );
    expect((await run('URGENT', HOMEOWNER_WINDOW)).code).toBe('FULFILLMENT_URGENCY_NOT_SUPPORTED');
    const soon = await run('STANDARD', {
      startsAt: at('2026-11-11T11:00:00Z'),
      endsAt: at('2026-11-11T17:00:00Z'),
    });
    expect(soon.code).toBe('FULFILLMENT_WINDOWS_INVALID');
    expect(soon.details).toMatchObject({ reason: 'TOO_SOON' });
    const far = await run('STANDARD', {
      startsAt: at('2026-11-25T09:00:00Z'),
      endsAt: at('2026-11-25T17:00:00Z'),
    });
    expect(far.details).toMatchObject({ reason: 'TOO_FAR' });
    const short = await run('STANDARD', {
      startsAt: at('2026-11-12T09:00:00Z'),
      endsAt: at('2026-11-12T10:00:00Z'),
    });
    expect(short.details).toMatchObject({ reason: 'WINDOW_TOO_SHORT' });
  });

  test('a replay of the same operation id returns the request unchanged', async () => {
    const h = harness({});
    const requester = randomUUID();
    const operationId = randomUUID();
    const input = {
      actor: user(requester),
      operationId,
      propertyId: randomUUID(),
      diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
      urgency: 'STANDARD',
      windows: [HOMEOWNER_WINDOW],
      postalCode: '77406',
      scope: SCOPE,
    };
    const first = await inTx((tx) => h.app.commands.createServiceRequest(tx, input));
    const second = await inTx((tx) => h.app.commands.createServiceRequest(tx, input));
    expect(first.outcome).toBe('created');
    expect(second.outcome).toBe('unchanged');
    expect(second.aggregateId).toBe(first.aggregateId);
    await expect(
      inTx((tx) => h.app.commands.createServiceRequest(tx, { ...input, actor: user() })),
    ).rejects.toMatchObject({ code: 'FULFILLMENT_ACTOR_NOT_PERMITTED' });
  });

  test('an actor in the body shape is refused: only a user or the registered job is accepted', async () => {
    const h = harness({});
    const { id } = await create(h);
    await expect(
      inTx((tx) =>
        h.app.commands.startMatching(tx, {
          actor: { type: 'system', id: randomUUID() },
          operationId: randomUUID(),
          requestId: id,
        }),
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      inTx((tx) =>
        h.app.commands.startMatching(tx, {
          actor: { type: 'user' },
          operationId: randomUUID(),
          requestId: id,
        }),
      ),
    ).rejects.toThrow(TypeError);
    expect(SYSTEM_ACTORS.entries.some((e) => e.key === 'fulfillment.matching-job')).toBe(true);
  });

  // ---- GenerateMatchCandidates ---------------------------------------------------------------

  test('with no active matching policy the request goes to manual dispatch and no offer exists', async () => {
    const h = harness({
      active: { 'fulfillment.scheduling': FIXTURE['fulfillment.scheduling'] },
      pool: pool(() => [assess(1)]),
    });
    const { id } = await create(harness({}));
    await matching(h, id);
    const result = await generate(h, id);
    expect(result.data.routedTo).toBe('MANUAL_DISPATCH');
    expect(result.data.reason).toBe('NO_ACTIVE_POLICY');
    expect(await offersOf(id)).toHaveLength(0);
    expect(await candidatesOf(h, id)).toHaveLength(0);
  });

  test('eligible candidates are admitted soonest first; an ineligible technician never is', async () => {
    // tech 3 is ineligible with the best availability; tech 2 can arrive earlier than tech 1
    const assessments = [
      assess(1, 'ELIGIBLE', available('2026-11-12T13:00:00Z', '2026-11-12T18:00:00Z')),
      assess(2, 'ELIGIBLE', available('2026-11-12T09:00:00Z', '2026-11-12T18:00:00Z')),
      assess(3, 'INELIGIBLE', available('2026-11-12T08:00:00Z', '2026-11-12T18:00:00Z')),
    ];
    const h = harness({ pool: pool(() => assessments) });
    const { id } = await create(h);
    await matching(h, id);
    const result = await generate(h, id);
    expect(result.data.routedTo).toBe('OFFERING');
    expect(result.data.admitted).toBe(2);
    const admitted = await candidatesOf(h, id);
    expect(admitted.map((c) => [c.technician_id, c.rank])).toEqual([
      [tech(2), 1],
      [tech(1), 2],
    ]);
  });

  test('a finding older than the freshness policy allows routes the request to a person', async () => {
    const stale = new Date(NOW.getTime() - 600_000);
    const h = harness({ pool: pool(() => [assess(1, 'ELIGIBLE', undefined, stale)]) });
    const { id } = await create(h);
    await matching(h, id);
    const result = await generate(h, id);
    expect(result.data).toMatchObject({ routedTo: 'MANUAL_DISPATCH', reason: 'ELIGIBILITY_STALE' });
  });

  test('without an active freshness policy nothing proceeds', async () => {
    const h = harness({
      active: {
        'fulfillment.matching': FIXTURE['fulfillment.matching'],
        'fulfillment.scheduling': FIXTURE['fulfillment.scheduling'],
      },
      pool: pool(() => [assess(1)]),
    });
    const { id } = await create(h);
    await matching(h, id);
    const result = await generate(h, id);
    expect(result.data).toMatchObject({ routedTo: 'MANUAL_DISPATCH', reason: 'NO_ACTIVE_POLICY' });
  });

  test('a failing, absent or empty eligibility source fails closed into manual dispatch', async () => {
    const cases: [Harness, string][] = [
      [harness({ pool: pool(() => new Error('down')) }), 'ELIGIBILITY_UNDETERMINED'],
      [harness({ noPool: true }), 'ELIGIBILITY_UNDETERMINED'],
      [harness({ pool: pool(() => []) }), 'NO_ELIGIBLE_CANDIDATE'],
      [
        // eligible but nobody has any availability set (OD-W4-11 placeholder)
        harness({ pool: pool(() => [assess(1, 'ELIGIBLE', [])]) }),
        'NO_ELIGIBLE_CANDIDATE',
      ],
    ];
    for (const [h, reason] of cases) {
      const { id } = await create(h);
      await matching(h, id);
      expect((await generate(h, id)).data).toMatchObject({ routedTo: 'MANUAL_DISPATCH', reason });
      expect(await offersOf(id)).toHaveLength(0);
    }
  });

  // ---- OfferJob ------------------------------------------------------------------------------

  async function offeringRequest(h: Harness) {
    const { id, requester } = await create(h);
    await matching(h, id);
    await generate(h, id);
    return { id, requester };
  }
  const three = () => [
    assess(1, 'ELIGIBLE', available('2026-11-12T09:00:00Z', '2026-11-12T18:00:00Z')),
    assess(2, 'ELIGIBLE', available('2026-11-12T11:00:00Z', '2026-11-12T18:00:00Z')),
    assess(3, 'ELIGIBLE', available('2026-11-12T13:00:00Z', '2026-11-12T18:00:00Z')),
  ];

  test('offers go to one technician at a time, serially, then to a person after the policy count', async () => {
    const h = harness({ pool: pool(() => three()) });
    const { id } = await offeringRequest(h);

    const first = await offer(h, id);
    expect(first.data.offer?.state).toBe('OFFERED');
    // the expiry is the policy's value, not a constant
    const sent = (await offersOf(id))[0];
    expect(sent?.technicianId).toBe(tech(1));
    expect(sent?.expiresAt?.getTime()).toBe(NOW.getTime() + 120 * 60_000);

    // one open offer at a time
    await expect(offer(h, id)).rejects.toMatchObject({ code: 'FULFILLMENT_OPEN_OFFER_EXISTS' });

    // a decline frees the next candidate, in rank order
    for (const [position, expected] of [tech(2), tech(3)].entries()) {
      const open = (await offersOf(id)).find((o) => o.state === 'OFFERED');
      if (open === undefined) throw new Error('no open offer');
      await inTx(async (tx) => {
        const declined = declineOffer(open, {
          actor: { kind: 'TECHNICIAN', technicianId: open.technicianId },
          now: NOW,
        });
        await jobOfferRepository.saveJobOffer(tx, declined.change);
      });
      const next = await offer(h, id);
      expect(next.data.offer?.state, `offer ${String(position + 2)}`).toBe('OFFERED');
      expect((await offersOf(id)).find((o) => o.state === 'OFFERED')?.technicianId).toBe(expected);
    }

    // three tried: the policy's candidate count is reached and a person takes over
    const open = (await offersOf(id)).find((o) => o.state === 'OFFERED');
    if (open === undefined) throw new Error('no open offer');
    await inTx(async (tx) => {
      const declined = declineOffer(open, {
        actor: { kind: 'TECHNICIAN', technicianId: open.technicianId },
        now: NOW,
      });
      await jobOfferRepository.saveJobOffer(tx, declined.change);
    });
    const last = await offer(h, id);
    expect(last.data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'MAX_CANDIDATES_REACHED',
    });
    expect((await offersOf(id)).filter((o) => o.state === 'OFFERED')).toHaveLength(0);
  });

  test('a technician who is no longer eligible at offer time is not offered even if admitted', async () => {
    let flip = false;
    const h = harness({
      pool: pool(() => {
        const list = three();
        return flip
          ? list.map((a) => ({
              ...a,
              finding: finding(Number(a.finding.technicianId.slice(-1)), 'INELIGIBLE'),
            }))
          : list;
      }),
    });
    const { id } = await offeringRequest(h);
    flip = true;
    const result = await offer(h, id);
    expect(result.data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'NO_ELIGIBLE_CANDIDATE',
    });
    expect(await offersOf(id)).toHaveLength(0);
  });

  test('two simultaneous OfferJobs never leave two open offers', async () => {
    for (let round = 0; round < 5; round += 1) {
      const h = harness({ pool: pool(() => three()) });
      const { id } = await offeringRequest(h);
      const results = await Promise.allSettled([offer(h, id), offer(h, id)]);
      const open = (await offersOf(id)).filter(
        (o) => o.state === 'OFFERED' || o.state === 'CREATED',
      );
      expect(open.length).toBe(1);
      const losers = results.filter((r) => r.status === 'rejected');
      for (const loser of losers) {
        const code = loser.reason as { code?: string };
        expect([
          'VERSION_CONFLICT',
          'FULFILLMENT_OPEN_OFFER_EXISTS',
          'FULFILLMENT_WRITE_CONFLICT',
          'DATABASE_SERIALIZATION_FAILURE',
        ]).toContain(code.code);
      }
    }
  });

  test('two simultaneous GenerateMatchCandidates admit once', async () => {
    const h = harness({ pool: pool(() => three()) });
    const { id } = await create(h);
    await matching(h, id);
    await Promise.allSettled([generate(h, id), generate(h, id)]);
    expect(await candidatesOf(h, id)).toHaveLength(3);
  });

  // ---- Escalate and cancel ---------------------------------------------------------------------

  test('a staff user escalates a request to manual dispatch, withdrawing its open offer', async () => {
    const h = harness({ pool: pool(() => three()) });
    const { id } = await offeringRequest(h);
    await offer(h, id);
    const staff = randomUUID();
    const result = await inTx((tx) =>
      h.app.commands.escalateManualDispatch(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId: id,
        reasonCode: 'OPERATOR_DECISION',
      }),
    );
    expect(result.data.request.state).toBe('MANUAL_DISPATCH');
    expect((await offersOf(id)).map((o) => o.state)).toEqual(['WITHDRAWN']);
    const attempt = await db().transaction((tx) =>
      tx.query(
        'SELECT mode, actor_user_id FROM fulfillment.dispatch_attempts WHERE service_request_id = $1',
        [id],
      ),
    );
    expect(attempt.rows).toContainEqual({ mode: 'MANUAL', actor_user_id: staff });
    await expect(
      inTx((tx) =>
        h.app.commands.escalateManualDispatch(tx, {
          actor: user(staff),
          operationId: randomUUID(),
          requestId: id,
          reasonCode: 'not a code',
        }),
      ),
    ).rejects.toMatchObject({ code: 'FULFILLMENT_REQUEST_INVALID' });
  });

  test('only the requester cancels; the open offer is withdrawn; no consequence is applied', async () => {
    const h = harness({ pool: pool(() => three()) });
    const { id, requester } = await offeringRequest(h);
    await offer(h, id);
    await expect(
      inTx((tx) =>
        h.app.commands.cancelServiceRequest(tx, {
          actor: user(),
          operationId: randomUUID(),
          requestId: id,
          reasonCode: 'NO_LONGER_NEEDED',
        }),
      ),
    ).rejects.toMatchObject({ code: 'FULFILLMENT_ACTOR_NOT_PERMITTED' });
    await expect(
      inTx((tx) =>
        h.app.commands.cancelServiceRequest(tx, {
          actor: user(requester),
          operationId: randomUUID(),
          requestId: id,
          reasonCode: 'FREE TEXT',
        }),
      ),
    ).rejects.toMatchObject({ code: 'FULFILLMENT_REQUEST_INVALID' });
    const cancelled = await inTx((tx) =>
      h.app.commands.cancelServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        requestId: id,
        reasonCode: 'NO_LONGER_NEEDED',
      }),
    );
    expect(cancelled.data.request.state).toBe('CANCELLED');
    expect((await offersOf(id)).map((o) => o.state)).toEqual(['WITHDRAWN']);
    const decision = await db().transaction((tx) =>
      tx.query(
        "SELECT reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'REQUEST_CANCELLED'",
        [id],
      ),
    );
    expect(decision.rows).toEqual([{ reason_codes: ['NO_LONGER_NEEDED'] }]);
  });

  test('ListOpenDispatchExceptions shows manual-dispatch requests and offering requests with no open offer', async () => {
    const h = harness({ pool: pool(() => []) });
    const { id } = await create(h);
    await matching(h, id);
    await generate(h, id);
    const list = await h.app.queries.listOpenDispatchExceptions();
    const mine = list.find((e) => e.service_request_id === id);
    expect(mine).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'NO_ELIGIBLE_CANDIDATE' });
    expect(Object.keys(mine ?? {}).sort()).toEqual([
      'postal_code',
      'reason',
      'service_request_id',
      'state',
      'state_changed_at',
      'trade_code',
      'version',
    ]);
  });

  // ---- Fix round F1 to F9 ---------------------------------------------------------------------

  const MARKET_SCOPE = { geography: { country: 'US', state: 'US-TX', market: 'market-1' } };

  test('F1: matching and offering resolve the SAME policy scope the booking did (a market, no region)', async () => {
    const h = harness({ pool: pool(() => three()), policyOptions: { matchScope: MARKET_SCOPE } });
    const { id } = await create(h, randomUUID(), MARKET_SCOPE);
    await matching(h, id);
    expect((await generate(h, id)).data.routedTo).toBe('OFFERING');
    expect((await offer(h, id)).data.offer?.state).toBe('OFFERED');
    // every evaluation of the booking, the matching and the offer carried the stored market scope
    expect(h.policy.requests.length).toBeGreaterThanOrEqual(5);
    for (const request of h.policy.requests) expect(request.scope).toEqual(MARKET_SCOPE);
  });

  test('F1: where no policy version matches the stored scope the request goes to a person, never to a Global fallback', async () => {
    const booking = harness({ policyOptions: { matchScope: MARKET_SCOPE } });
    const { id } = await create(booking, randomUUID(), MARKET_SCOPE);
    const other = harness({
      pool: pool(() => three()),
      policyOptions: {
        matchScope: { geography: { country: 'US', state: 'US-TX', market: 'other' } },
      },
    });
    await matching(other, id);
    const result = await generate(other, id);
    expect(result.data).toMatchObject({ routedTo: 'MANUAL_DISPATCH', reason: 'NO_ACTIVE_POLICY' });
    for (const request of other.policy.requests) expect(request.scope).toEqual(MARKET_SCOPE);
    expect(await offersOf(id)).toHaveLength(0);
  });

  test('F1: a request with no stored scope fails closed into manual dispatch (never a default scope)', async () => {
    const h = harness({ pool: pool(() => three()) });
    const request = await inTx((tx) =>
      serviceRequestRepository.createServiceRequest(tx, {
        requestedAt: NOW,
        requesterUserId: randomUUID(),
        propertyId: randomUUID(),
        diagnosticCaseId: randomUUID(),
        tradeCode: 'PLUMBING',
        postalCode: '77406',
      }),
    );
    await matching(h, request.id);
    const result = await generate(h, request.id);
    expect(result.data).toMatchObject({ routedTo: 'MANUAL_DISPATCH', reason: 'GEOGRAPHY_UNKNOWN' });
    expect(h.policy.requests).toHaveLength(0);
  });

  test('F4: a finding exactly at the limit is fresh; a fraction of a second past it is stale (rounded toward refusal)', async () => {
    const atLimit = harness({
      pool: pool(() => [assess(1, 'ELIGIBLE', undefined, new Date(NOW.getTime() - 300_000))]),
    });
    const a = await create(atLimit);
    await matching(atLimit, a.id);
    expect((await generate(atLimit, a.id)).data.routedTo).toBe('OFFERING');

    const past = harness({
      pool: pool(() => [assess(1, 'ELIGIBLE', undefined, new Date(NOW.getTime() - 300_500))]),
    });
    const b = await create(past);
    await matching(past, b.id);
    expect((await generate(past, b.id)).data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'ELIGIBILITY_STALE',
    });
  });

  test('F5: caller-shaped booking input is refused with its own code, never the retryable unavailable code', async () => {
    const h = harness({});
    const run = (over: Record<string, unknown>) =>
      appRejection(
        inTx((tx) =>
          h.app.commands.createServiceRequest(tx, {
            actor: user(),
            operationId: randomUUID(),
            propertyId: randomUUID(),
            diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
            urgency: 'STANDARD',
            windows: [HOMEOWNER_WINDOW],
            postalCode: '77406',
            scope: SCOPE,
            ...over,
          }),
        ),
      );
    expect((await run({ urgency: 'RUSH' })).code).toBe('FULFILLMENT_URGENCY_NOT_SUPPORTED');
    const many = Array.from({ length: 21 }, () => HOMEOWNER_WINDOW);
    const tooMany = await run({ windows: many });
    expect(tooMany.code).toBe('FULFILLMENT_WINDOWS_INVALID');
    expect(tooMany.details).toMatchObject({ reason: 'TOO_MANY_WINDOWS' });
    expect((await run({ windows: [] })).details).toMatchObject({ reason: 'NO_WINDOWS' });
    const inverted = await run({
      windows: [{ startsAt: HOMEOWNER_WINDOW.endsAt, endsAt: HOMEOWNER_WINDOW.startsAt }],
    });
    expect(inverted.details).toMatchObject({ reason: 'WINDOW_ORDER' });
    // a window years out passes the schema bounds by clamping and is refused by the POLICY (TOO_FAR), not a 503
    const far = await run({
      windows: [{ startsAt: at('2031-01-01T09:00:00Z'), endsAt: at('2031-01-01T17:00:00Z') }],
    });
    expect(far.code).toBe('FULFILLMENT_WINDOWS_INVALID');
    expect(far.details).toMatchObject({ reason: 'TOO_FAR' });
    expect((await run({ scope: 'not an object' })).code).toBe('FULFILLMENT_REQUEST_INVALID');
  });

  test('F9: a trade that fell off the bookable list between booking and matching goes to a person, with no candidates', async () => {
    const booked = harness({});
    const { id } = await create(booked);
    const later = harness({
      pool: pool(() => three()),
      active: {
        ...ALL,
        'fulfillment.scheduling': {
          ...FIXTURE['fulfillment.scheduling'],
          bookableTradeCodes: ['HVAC'],
        },
      },
    });
    await matching(later, id);
    const result = await generate(later, id);
    expect(result.data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'TRADE_NO_LONGER_BOOKABLE',
    });
    expect(await candidatesOf(later, id)).toHaveLength(0);
  });

  test('F7: every policy evaluation of a command finishes before its first decision row is written (ADR-0011 S3)', async () => {
    let currentTx: Transaction | undefined;
    const rowsSeen: number[] = [];
    const h = harness({
      pool: pool(() => three()),
      policyOptions: {
        onEvaluate: async (request) => {
          if (currentTx === undefined) return;
          const rows = await currentTx.query(
            'SELECT 1 FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
            [request.subject.id],
          );
          rowsSeen.push(rows.rows.length);
        },
      },
    });
    const { id } = await create(h);
    await matching(h, id);
    await inTx(async (tx) => {
      currentTx = tx;
      await h.app.commands.generateMatchCandidates(tx, {
        actor: job(),
        operationId: randomUUID(),
        requestId: id,
      });
    });
    const afterGenerate = rowsSeen.length;
    await inTx(async (tx) => {
      currentTx = tx;
      await h.app.commands.offerJob(tx, { actor: job(), operationId: randomUUID(), requestId: id });
    });
    currentTx = undefined;
    // the booking's own decision row is committed before these transactions; only rows written by
    // THIS command would raise the count, so the count never moves during a command's evaluations
    const counts = [rowsSeen.slice(0, afterGenerate), rowsSeen.slice(afterGenerate)];
    for (const c of counts) {
      expect(c.length).toBeGreaterThanOrEqual(2);
      expect(new Set(c).size).toBe(1);
    }
  });

  test('OfferJob refuses a stale finding: the request goes to a person and no offer is made', async () => {
    let stale = false;
    const h = harness({
      pool: pool(() =>
        three().map((a) => ({
          ...a,
          finding: { ...a.finding, evaluatedAt: stale ? new Date(NOW.getTime() - 900_000) : NOW },
        })),
      ),
    });
    const { id } = await offeringRequest(h);
    stale = true;
    const result = await offer(h, id);
    expect(result.data).toMatchObject({ routedTo: 'MANUAL_DISPATCH', reason: 'ELIGIBILITY_STALE' });
    expect(await offersOf(id)).toHaveLength(0);
  });

  test('OfferJob with no active freshness policy, or unreadable policy values, refuses rather than proceeds', async () => {
    const booked = harness({ pool: pool(() => three()) });
    const a = await offeringRequest(booked);
    const noFreshness = harness({
      pool: pool(() => three()),
      active: {
        'fulfillment.matching': FIXTURE['fulfillment.matching'],
        'fulfillment.scheduling': FIXTURE['fulfillment.scheduling'],
      },
    });
    expect((await offer(noFreshness, a.id)).data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'NO_ACTIVE_POLICY',
    });
    expect(await offersOf(a.id)).toHaveLength(0);

    const b = await offeringRequest(harness({ pool: pool(() => three()) }));
    const unreadable = harness({ pool: pool(() => three()), policyOptions: { valuesFail: true } });
    expect((await offer(unreadable, b.id)).data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'POLICY_UNAVAILABLE',
    });
    expect(await offersOf(b.id)).toHaveLength(0);
  });
});
