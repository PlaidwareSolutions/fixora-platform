import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { readBookingCase } from './composition/diagnosis-booking.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import {
  type DiagnosisActors,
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
  const book = (caseId: string, tradeCode?: string) =>
    a().call({
      operationId: 'createServiceRequest',
      method: 'POST',
      path: '/api/v1/service-requests',
      principal: principal('owner'),
      key: randomUUID(),
      body: {
        property_id: fixtures.propertyId,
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
    expect(await readBookingCase(a().diagnosis.application.queries, caseId)).toEqual({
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
    expect(
      (await readBookingCase(a().diagnosis.application.queries, caseId))?.tradeCode,
    ).toBeNull();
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
});
