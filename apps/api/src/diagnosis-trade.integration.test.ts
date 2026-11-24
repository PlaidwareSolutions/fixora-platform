import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createDiagnosisBookingReader } from './composition/diagnosis.js';
import { readBookingCase } from './composition/diagnosis-booking.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import {
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  addProcessedMedia,
  mediaProcessingCase,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-DIAG-010 over HTTP and the real composition (plan section 3): the named reviewer gives the
 * published result its bookable trade, checked against the trades staff created in Supply through
 * FIX-SUP-006's route (the production trade-catalog adapter over Supply's facade on the decision
 * pool); the household and the reviewer read it back; the booking takes it and never the client's;
 * a result with no trade is not bookable. No scheduling version is active, so a booking whose trade
 * is right reaches the policy and stops there (`FULFILLMENT_BOOKING_POLICY_UNAVAILABLE`): nothing is
 * ever created.
 */
describe('FIX-DIAG-010: the reviewer names the bookable trade on a published result', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let fixtures!: DiagnosisActors;
  /** Another household with its own property (review item 4). */
  let other!: DiagnosisActors;
  const booking = () => createDiagnosisBookingReader({ database: a().decision });
  const principal = (kind: keyof DiagnosisActors['actors']): Principal => {
    const found = fixtures.actors[kind].principal;
    if (found === undefined) throw new Error(`no principal for ${kind}`);
    return found;
  };

  beforeAll(async () => {
    api = await startIdentityApi({
      fulfillmentReal: {},
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...FULFILLMENT_POLICY_DEFINITIONS,
      ]),
    });
    other = await setUpDiagnosisActors(a());
    fixtures = await setUpDiagnosisActors(a());
    // the pilot trades (founder round 20, D-2a), entered by staff as data through the route
    for (const tradeCode of ['HVAC', 'PLUMBING', 'ELECTRICAL']) {
      const created = await a().call({
        operationId: 'createTrade',
        method: 'POST',
        path: '/api/v1/manage/trades',
        principal: principal('reviewer'),
        key: randomUUID(),
        body: { trade_code: tradeCode },
      });
      expect([created.status, created.data.trade_code]).toEqual([201, tradeCode]);
    }
  });
  afterAll(async () => {
    await api?.close();
  });

  const rows = <T extends Record<string, unknown>>(sql: string, params: readonly unknown[]) =>
    a().admin.rows<T>(sql, params as never[]);
  const count = async (sql: string, params: readonly unknown[] = []): Promise<number> =>
    Number((await rows<{ n: string }>(sql, params))[0]?.n);
  const requests = () => count('SELECT count(*)::text AS n FROM fulfillment.service_requests');
  const trace = (caseId: string, who: Principal | undefined) =>
    a().call({
      operationId: 'getAITrace',
      method: 'GET',
      path: `/api/v1/manage/diagnostics/${caseId}/trace`,
      ...(who === undefined ? {} : { principal: who }),
    });
  const result = (caseId: string, who: Principal | undefined) =>
    a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `/api/v1/diagnostics/${caseId}/result`,
      ...(who === undefined ? {} : { principal: who }),
    });
  const book = (caseId: string, tradeCode?: string, propertyId = fixtures.propertyId) =>
    a().call({
      operationId: 'createServiceRequest',
      method: 'POST',
      path: '/api/v1/service-requests',
      principal: principal('owner'),
      key: randomUUID(),
      body: {
        property_id: propertyId,
        diagnostic_case_id: caseId,
        ...(tradeCode === undefined ? {} : { trade_code: tradeCode }),
        urgency: 'STANDARD',
        availability_windows: [
          {
            starts_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
            ends_at: new Date(Date.now() + 3 * 86_400_000 + 4 * 3_600_000).toISOString(),
          },
        ],
      },
    });

  test('a known trade is stored with the result, read back by the reviewer and the household, and is what booking takes', async () => {
    const { caseId, reviewId } = await publishedCase(a(), fixtures, undefined, 'HVAC');
    expect(
      await rows<{ trade_code: string | null }>(
        'SELECT trade_code FROM diagnosis.recommendations WHERE diagnostic_case_id = $1',
        [caseId],
      ),
    ).toEqual([{ trade_code: 'HVAC' }]);
    // the audit row names the trade (an opaque code), on the review
    const audit = await rows<{ after_summary: Record<string, unknown> }>(
      `SELECT after_summary FROM platform.audit_events
        WHERE action = 'diagnostic-review.conclude-with-result' AND resource_id = $1`,
      [reviewId],
    );
    expect(audit.map((r) => r.after_summary.trade_code)).toEqual(['HVAC']);

    // the reviewer's read-back
    const staffRead = await trace(caseId, principal('reviewer'));
    expect(staffRead.status).toBe(200);
    expect(staffRead.data.results).toEqual([
      expect.objectContaining({
        source_type: 'HUMAN_REVIEWED',
        human_review_id: reviewId,
        trade_code: 'HVAC',
      }),
    ]);
    // the household's read: the old keys plus the opaque code, no booking data
    const household = await result(caseId, principal('owner'));
    expect(household.status).toBe(200);
    expect(household.data.trade_code).toBe('HVAC');
    expect(Object.keys(household.data).sort()).toEqual([
      'diagnostic_case_id',
      'label',
      'presentation',
      'recommendations',
      'scope',
      'status',
      'technician_confirmed',
      'trade_code',
    ]);

    // the booking read (hand-off H-1) and the booking itself take the reviewer's trade
    expect(await readBookingCase(booking(), caseId, fixtures.propertyId)).toEqual({
      propertyId: fixtures.propertyId,
      status: 'CUSTOMER_DECISION',
      tradeCode: 'HVAC',
    });
    const before = await requests();
    // no client trade: the result's is used and the request reaches the scheduling policy
    const withoutTrade = await book(caseId);
    expect([withoutTrade.status, withoutTrade.code]).toEqual([
      422,
      'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE',
    ]);
    // the same trade sent by the client: compatible, the same path
    const sameTrade = await book(caseId, 'HVAC');
    expect([sameTrade.status, sameTrade.code]).toEqual([
      422,
      'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE',
    ]);
    // another trade is not what the result offers: refused before the policy is read
    const otherTrade = await book(caseId, 'PLUMBING');
    expect([otherTrade.status, otherTrade.code]).toEqual([422, 'FULFILLMENT_TRADE_NOT_BOOKABLE']);
    expect(await requests()).toBe(before);
  });

  test('a result with no trade publishes and is not bookable, whatever trade the client sends', async () => {
    const { caseId } = await publishedCase(a(), fixtures);
    const household = await result(caseId, principal('owner'));
    expect([household.status, household.data.trade_code]).toEqual([200, null]);
    expect((await readBookingCase(booking(), caseId, fixtures.propertyId))?.tradeCode).toBeNull();
    const before = await requests();
    for (const trade of [undefined, 'HVAC']) {
      const refused = await book(caseId, trade);
      expect([refused.status, refused.code], String(trade)).toEqual([
        422,
        'FULFILLMENT_TRADE_NOT_BOOKABLE',
      ]);
    }
    expect(await requests()).toBe(before);
  });

  test('an unknown code is refused with a stable code and writes nothing; the case can still be concluded', async () => {
    const before = await count('SELECT count(*)::text AS n FROM diagnosis.recommendations');
    await expect(publishedCase(a(), fixtures, undefined, 'ROOFING')).rejects.toThrow(
      'conclude answered 422',
    );
    expect(await count('SELECT count(*)::text AS n FROM diagnosis.recommendations')).toBe(before);
    const refusals = await rows<{ n: string }>(
      `SELECT count(*)::text AS n FROM diagnosis.human_reviews
        WHERE status = 'IN_PROGRESS' AND reviewer_user_id = $1`,
      [fixtures.actors.reviewer.userId],
    );
    // the review that was refused is still open under its reviewer: nothing was applied
    expect(Number(refusals[0]?.n)).toBeGreaterThanOrEqual(1);
  });

  test('authorization is unchanged: the household of another property, staff without the key and anonymous callers are refused as before', async () => {
    const { caseId } = await publishedCase(a(), fixtures, undefined, 'ELECTRICAL');
    // the result: a stranger and an unknown case get the same refusal
    const stranger = await result(caseId, principal('stranger'));
    const unknown = await result(randomUUID(), principal('stranger'));
    expect(stranger.status).toBe(unknown.status);
    expect(JSON.stringify(stranger.body.error)).toBe(JSON.stringify(unknown.body.error));
    expect((await result(caseId, undefined)).status).toBe(401);
    // the staff read: a homeowner and staff without the review key are refused, identically
    const owner = await trace(caseId, principal('owner'));
    const otherStaff = await trace(caseId, principal('staff'));
    expect([owner.status, otherStaff.status]).toEqual([403, 403]);
    expect(JSON.stringify(owner.body.error)).toBe(JSON.stringify(otherStaff.body.error));
    expect((await trace(caseId, undefined)).status).toBe(401);
  });

  /** A held case routed to review and started by the reviewer, not concluded. */
  async function startedReview(): Promise<{ reviewId: string; version: number }> {
    const held = await mediaProcessingCase(a(), fixtures, UNRESOLVED_POLICY());
    await addProcessedMedia(a(), held.caseId);
    const post = (operationId: string, path: string, body: unknown) =>
      a().call({ operationId, method: 'POST', path, principal: principal('reviewer'), body });
    const routed = await post(
      'routeHeldCaseToReview',
      `/api/v1/manage/diagnostics/${held.caseId}/route-to-review`,
      { expected_version: held.version },
    );
    const reviewId = String(routed.data.review_id);
    const started = await post(
      'startHumanReview',
      `/api/v1/manage/diagnostic-reviews/${reviewId}/start`,
      { expected_version: routed.data.version },
    );
    return { reviewId, version: Number(started.data.case_version) };
  }

  test('review item 5: on the conclude route a homeowner, staff without the key and anonymous callers are refused as before, and CompleteHumanReview refuses a trade', async () => {
    const { reviewId, version } = await startedReview();
    const before = await count('SELECT count(*)::text AS n FROM diagnosis.recommendations');
    const conclude = (who: Principal | undefined) =>
      a().call({
        operationId: 'concludeHeldCaseWithResult',
        method: 'POST',
        path: `/api/v1/manage/diagnostic-reviews/${reviewId}/conclude-with-result`,
        ...(who === undefined ? {} : { principal: who }),
        key: randomUUID(),
        body: { expected_version: version, recommendation_code: 'TEST_CODE', trade_code: 'HVAC' },
      });
    const owner = await conclude(principal('owner'));
    const otherStaff = await conclude(principal('staff'));
    expect([owner.status, otherStaff.status]).toEqual([403, 403]);
    expect(JSON.stringify(owner.body.error)).toBe(JSON.stringify(otherStaff.body.error));
    expect((await conclude(undefined)).status).toBe(401);
    // the ordinary completion writes no result, so its closed body refuses a trade
    const completed = await a().call({
      operationId: 'completeHumanReview',
      method: 'POST',
      path: `/api/v1/manage/diagnostic-reviews/${reviewId}/complete`,
      principal: principal('reviewer'),
      key: randomUUID(),
      body: { expected_version: version, outcome: 'RESULT_READY', trade_code: 'HVAC' },
    });
    expect([completed.status, completed.code]).toEqual([400, 'DIAGNOSIS_REQUEST_INVALID']);
    expect(await count('SELECT count(*)::text AS n FROM diagnosis.recommendations')).toBe(before);
    // and the named reviewer can still conclude it
    const done = await conclude(principal('reviewer'));
    expect(done.status).toBe(200);
  });

  test('review items 2 and 4: a foreign case on the own property is the same refusal as an unknown case, and its result is never read', async () => {
    const foreign = await publishedCase(a(), other, undefined, 'HVAC');
    const own = await publishedCase(a(), fixtures, undefined, 'HVAC');
    const ownNoTrade = await publishedCase(a(), fixtures);
    const before = await requests();
    // own property + another household's published, bookable case; own property + unknown case
    const foreignCase = await book(foreign.caseId);
    const foreignCaseTraded = await book(foreign.caseId, 'HVAC');
    const unknownCase = await book(randomUUID());
    for (const refused of [foreignCase, foreignCaseTraded, unknownCase]) {
      expect([refused.status, refused.code]).toEqual([
        404,
        'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
      ]);
      expect(JSON.stringify(refused.body.error)).toBe(JSON.stringify(unknownCase.body.error));
    }
    // the reverse: own case, another household's property, and an unknown property: refused by the
    // authorizer on the property before the handler runs, identically
    const foreignProperty = await book(own.caseId, undefined, other.propertyId);
    const unknownProperty = await book(own.caseId, undefined, randomUUID());
    for (const refused of [foreignProperty, unknownProperty]) {
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect(JSON.stringify(refused.body.error)).toBe(JSON.stringify(unknownProperty.body.error));
    }
    // legitimately different: the caller's own case whose result names no trade is their own
    // record, which they can read; it says "not bookable", not "not found"
    const notBookable = await book(ownNoTrade.caseId);
    expect([notBookable.status, notBookable.code]).toEqual([422, 'FULFILLMENT_TRADE_NOT_BOOKABLE']);
    expect(await requests()).toBe(before);

    // the reader answers nothing for the foreign case before any result row is read
    const statements: string[] = [];
    const decision = a().decision;
    const recording = createDiagnosisBookingReader({
      database: {
        ...decision,
        transaction: (work) =>
          decision.transaction((tx) =>
            work({
              ...tx,
              query: (sql: string, params?: readonly unknown[]) => {
                statements.push(sql);
                return tx.query(sql, params as never);
              },
            } as typeof tx),
          ),
      },
    });
    expect(await readBookingCase(recording, foreign.caseId, fixtures.propertyId)).toBeUndefined();
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.some((sql) => /recommendations|safety_checks|ai_analyses/.test(sql))).toBe(
      false,
    );
    expect(await readBookingCase(recording, foreign.caseId, other.propertyId)).toEqual({
      propertyId: other.propertyId,
      status: 'CUSTOMER_DECISION',
      tradeCode: 'HVAC',
    });
  });
});

/**
 * Review item 3 (ADR-0011 P1): the booking handler holds its request connection while it reads
 * Diagnosis. The request pool has two connections and the test holds one of them open in a pending
 * transaction, so the booking's own transaction takes the last one: a Diagnosis read on the request
 * pool could never be served and the booking would hang to the request deadline; on the decision
 * pool it answers at once. The refusal paths that end before Home Intelligence's area read are used
 * (that read is outside this requirement, hand-off H-5 in the plan).
 */
describe('FIX-DIAG-010 review item 3: the booking reads Diagnosis on the decision pool', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const DEADLINE_MS = 4000;

  beforeAll(async () => {
    api = await startIdentityApi({
      requestTimeoutMs: DEADLINE_MS,
      requestPool: { max: 2 },
      fulfillmentReal: {},
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...FULFILLMENT_POLICY_DEFINITIONS,
      ]),
    });
  }, 60_000);
  afterAll(async () => {
    await api?.close();
  });

  test('with the request pool saturated but for the booking own connection, a not-bookable or unknown case answers its refusal well before the deadline', async () => {
    const fixtures = await setUpDiagnosisActors(a());
    const owner = fixtures.actors.owner.principal;
    if (owner === undefined) throw new Error('no owner');
    const { caseId } = await publishedCase(a(), fixtures);
    const book = (diagnosticCaseId: string) =>
      a().call({
        operationId: 'createServiceRequest',
        method: 'POST',
        path: '/api/v1/service-requests',
        principal: owner,
        key: randomUUID(),
        body: {
          property_id: fixtures.propertyId,
          diagnostic_case_id: diagnosticCaseId,
          urgency: 'STANDARD',
          availability_windows: [
            { starts_at: '2030-01-01T09:00:00Z', ends_at: '2030-01-01T13:00:00Z' },
          ],
        },
      });
    for (const [diagnosticCaseId, expected] of [
      [caseId, [422, 'FULFILLMENT_TRADE_NOT_BOOKABLE']],
      [randomUUID(), [404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND']],
    ] as const) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holding!: () => void;
      const taken = new Promise<void>((resolve) => {
        holding = resolve;
      });
      const holder = a().database.transaction(async () => {
        holding();
        await held;
      });
      await taken;
      try {
        const started = performance.now();
        const answered = await book(diagnosticCaseId);
        expect([answered.status, answered.code]).toEqual(expected);
        expect(performance.now() - started).toBeLessThan(DEADLINE_MS / 2);
      } finally {
        release();
        await holder;
      }
    }
  }, 60_000);
});
