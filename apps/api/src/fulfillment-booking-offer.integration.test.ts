import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-FUL-006 over HTTP and the real composition (plan D-4 to D-8, test matrix): the booking offer
 * of a published result, its fail-closed absence, the identical refusals, the caller's own requests
 * of a case, a booking of an offered block, and the property read on the decision pool (FIX-DIAG-010
 * hand-off H-5). The trade is created by staff through FIX-SUP-006's route; the property's ZIP is
 * covered through the geography staff route, so the property has a market and its zone. The policy
 * versions are TEST DATA in the decided shapes (OD-W4-04 values, OD-W4-17 starting values), authored
 * through Trust & Risk's own commands.
 */
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
/** Fixture coverage in the 997xx test range: never a pilot ZIP code. */
const ZIP = '99706';
const DEADLINE_MS = 6000;

describe('FIX-FUL-006: the booking offer and the case requests over HTTP', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let fixtures!: DiagnosisActors;
  let propertyId = '';
  let regionId = '';
  const principal = (kind: keyof DiagnosisActors['actors']): Principal => {
    const found = fixtures.actors[kind].principal;
    if (found === undefined) throw new Error(`no principal for ${kind}`);
    return found;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const manage = (operationId: string, method: 'GET' | 'POST', path: string, body?: unknown) =>
    a().call({
      operationId,
      method,
      path: `/api/v1/manage${path}`,
      principal: principal('reviewer'),
      ...(method === 'POST' ? { key: randomUUID(), body } : {}),
    });

  async function activate(policyName: string, values: Record<string, unknown>): Promise<void> {
    const risk = a().risk.commands;
    const created = await inTx((tx) =>
      risk.createPolicyVersion(tx, {
        policyName,
        scope: {},
        values,
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'fixture version for the FIX-FUL-006 proof',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    await inTx((tx) =>
      risk.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: 'fixture version for the FIX-FUL-006 proof',
        actor: approver,
      }),
    );
  }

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
    fixtures = await setUpDiagnosisActors(a());
    // the trade, entered by staff through FIX-SUP-006's route (no SQL)
    const trade = await manage('createTrade', 'POST', '/trades', { trade_code: 'PLUMBING' });
    expect([201, 409]).toContain(trade.status);
    // the fixture ZIP covered by the seeded region, so the property resolves to its market and zone
    const markets = await manage('listMarkets', 'GET', '/markets');
    const region = (
      markets.data.markets as {
        service_regions: { service_region_id: string; version: number; postal_codes: string[] }[];
      }[]
    )[0]?.service_regions[0];
    if (region === undefined) throw new Error('no seeded region');
    regionId = region.service_region_id;
    const covered = await manage(
      'updateServiceRegionCoverage',
      'POST',
      `/service-regions/${regionId}/coverage`,
      {
        expected_version: region.version,
        postal_codes: [...new Set([...region.postal_codes, ZIP])],
      },
    );
    expect(covered.status).toBe(200);
    const owner = fixtures.actors.owner.principal;
    if (owner === undefined) throw new Error('no owner');
    const created = await createPropertyCall(a(), owner, fixtures.householdId, {
      address: { ...ADDRESS, postal_code: ZIP },
    });
    expect(created.status).toBe(201);
    propertyId = String(created.data.property_id);
    await grantHousehold(a(), propertyId, fixtures.householdId);
  }, 120_000);
  afterAll(async () => {
    await api?.close();
  });

  const here = (): DiagnosisActors => ({ ...fixtures, propertyId });
  const offer = (caseId: string, who: Principal, onProperty = propertyId) =>
    a().call({
      operationId: 'getBookingOffer',
      method: 'GET',
      path: `/api/v1/booking/offer?property_id=${onProperty}&diagnostic_case_id=${caseId}`,
      principal: who,
    });
  const requestsOf = (caseId: string, who: Principal, onProperty = propertyId) =>
    a().call({
      operationId: 'listCaseServiceRequests',
      method: 'GET',
      path: `/api/v1/booking/service-requests?property_id=${onProperty}&diagnostic_case_id=${caseId}`,
      principal: who,
    });
  const book = (
    caseId: string,
    window: { starts_at: string; ends_at: string },
    more: { key?: string; known?: unknown } = {},
  ) =>
    a().call({
      operationId: 'createServiceRequest',
      method: 'POST',
      path: '/api/v1/service-requests',
      principal: principal('owner'),
      key: more.key ?? randomUUID(),
      body: {
        property_id: propertyId,
        diagnostic_case_id: caseId,
        urgency: 'STANDARD',
        availability_windows: [window],
        ...(more.known === undefined ? {} : { known_request_ids: more.known }),
      },
    });
  interface Offer {
    property_id: string;
    trade_code: string;
    time_zone: string;
    max_windows: number;
    notice: null;
    allowed_windows: { starts_at: string; ends_at: string; part_of_day: string }[];
  }
  const offered = (data: Record<string, unknown>): Offer | null =>
    data.booking_offer as Offer | null;

  let tradeCase = '';
  let noTradeCase = '';

  test('AC-1: no active version, no offer; the case has no request yet', async () => {
    tradeCase = (await publishedCase(a(), here(), undefined, 'PLUMBING')).caseId;
    noTradeCase = (await publishedCase(a(), here())).caseId;
    const answer = await offer(tradeCase, principal('owner'));
    expect([answer.status, answer.data]).toEqual([200, { booking_offer: null }]);
    const listed = await requestsOf(tradeCase, principal('owner'));
    expect([listed.status, listed.data]).toEqual([200, { service_requests: [] }]);
  });

  test('AC-1, AC-3: with the versions active, the blocks in the property zone; a booking of one is accepted and listed', async () => {
    await activate('fulfillment.scheduling', {
      bookableTradeCodes: ['PLUMBING'],
      arrivalWindowMinutes: 120,
      leadDays: 1,
      horizonDays: 14,
      maxReschedulesPerSide: 2,
    });
    await activate('fulfillment.booking-blocks', {
      morningStartMinute: 480,
      morningEndMinute: 720,
      afternoonStartMinute: 720,
      afternoonEndMinute: 1020,
      offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    });
    const answer = await offer(tradeCase, principal('owner'));
    expect(answer.status).toBe(200);
    const o = offered(answer.data);
    expect(o).toMatchObject({
      property_id: propertyId,
      trade_code: 'PLUMBING',
      urgency: 'STANDARD',
      time_zone: 'America/Chicago',
      notice: null,
    });
    if (o === null) throw new Error('no offer');
    expect(Object.keys(answer.data.booking_offer as object).sort()).toEqual(
      [
        'allowed_windows',
        'max_windows',
        'notice',
        'property_id',
        'time_zone',
        'trade_code',
        'urgency',
      ].sort(),
    );
    expect(o.allowed_windows.length).toBeGreaterThan(0);
    expect(o.max_windows).toBe(Math.min(20, o.allowed_windows.length));
    const local = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      hour: 'numeric',
      hourCycle: 'h23',
    });
    for (const w of o.allowed_windows) {
      const [start, end] = [local.format(new Date(w.starts_at)), local.format(new Date(w.ends_at))];
      expect([start, end]).toEqual(w.part_of_day === 'MORNING' ? ['08', '12'] : ['12', '17']);
    }
    const first = o.allowed_windows[0];
    if (first === undefined) throw new Error('no block');
    // a block shifted by a minute is not one the offer lists
    const shifted = await book(tradeCase, {
      starts_at: new Date(Date.parse(first.starts_at) + 60_000).toISOString(),
      ends_at: new Date(Date.parse(first.ends_at) + 60_000).toISOString(),
    });
    expect([
      shifted.status,
      shifted.code,
      (shifted.body.error as { details?: { reason?: string } } | undefined)?.details?.reason,
    ]).toEqual([422, 'FULFILLMENT_WINDOWS_INVALID', 'WINDOW_NOT_OFFERED']);
  });

  test('review M1: a failing zone source is no offer and a published, retryable refusal of the booking; nothing is written', async () => {
    const o = offered((await offer(tradeCase, principal('owner'))).data);
    const block = o?.allowed_windows[2];
    if (block === undefined) throw new Error('no block');
    const before = (await requestsOf(tradeCase, principal('owner'))).data;
    a().zones.fail(new Error('home intelligence down'));
    try {
      expect((await offer(tradeCase, principal('owner'))).data).toEqual({ booking_offer: null });
      const refused = await book(tradeCase, { starts_at: block.starts_at, ends_at: block.ends_at });
      expect([refused.status, refused.code]).toEqual([503, 'FULFILLMENT_PORT_UNAVAILABLE']);
    } finally {
      a().zones.fail(undefined);
    }
    expect((await requestsOf(tradeCase, principal('owner'))).data).toEqual(before);
  });

  test('a result whose reviewer named no trade offers nothing', async () => {
    const answer = await offer(noTradeCase, principal('owner'));
    expect([answer.status, answer.data]).toEqual([200, { booking_offer: null }]);
  });

  test('lesson 1: an unknown property, another household and a caller without the permission are refused alike', async () => {
    const bodies: string[] = [];
    const strip = (data: unknown) =>
      JSON.stringify(data, (k, v: unknown) => (k === 'meta' ? undefined : v));
    for (const [who, onProperty] of [
      [principal('stranger'), propertyId],
      [principal('owner'), randomUUID()],
      [principal('staff'), propertyId],
    ] as const) {
      for (const call of [offer, requestsOf]) {
        const answer = await call(tradeCase, who, onProperty);
        expect([answer.status, answer.code]).toEqual([403, 'AUTH_FORBIDDEN']);
        bodies.push(strip(answer.body));
      }
    }
    expect(new Set(bodies).size).toBe(1);
    // under the caller's own property, an unknown case and a case of another property answer alike
    const stranger = await createPropertyCall(a(), principal('owner'), fixtures.householdId, {
      address: { ...ADDRESS, postal_code: ZIP },
    });
    const otherOwnProperty = String(stranger.data.property_id);
    await grantHousehold(a(), otherOwnProperty, fixtures.householdId);
    for (const [caseId, onProperty] of [
      [randomUUID(), propertyId],
      [tradeCase, otherOwnProperty],
    ] as const) {
      expect((await offer(caseId, principal('owner'), onProperty)).data).toEqual({
        booking_offer: null,
      });
      expect((await requestsOf(caseId, principal('owner'), onProperty)).data).toEqual({
        service_requests: [],
      });
    }
  });

  test('H-5: with the request pool saturated but for the booking own connection, an offered block is booked well before the deadline', async () => {
    const o = offered((await offer(tradeCase, principal('owner'))).data);
    const block = o?.allowed_windows[1];
    if (block === undefined) throw new Error('no block');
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
      const booked = await book(tradeCase, { starts_at: block.starts_at, ends_at: block.ends_at });
      expect(booked.status).toBe(201);
      expect(performance.now() - started).toBeLessThan(DEADLINE_MS / 2);
    } finally {
      release();
      await holder;
    }
  }, 60_000);

  test('a booking whose answer was lost: the same send replays it, other times are refused until the open request is named', async () => {
    const caseId = (await publishedCase(a(), here(), undefined, 'PLUMBING')).caseId;
    const o = offered((await offer(caseId, principal('owner'))).data);
    const [x, y] = (o?.allowed_windows ?? []).map(({ starts_at, ends_at }) => ({
      starts_at,
      ends_at,
    }));
    if (x === undefined || y === undefined) throw new Error('no blocks');
    const key = randomUUID();
    const first = await book(caseId, x, { key });
    expect(first.status).toBe(201);
    const { id } = first.data.request as { id: string };
    // the very same send: the stored answer, no second request
    const again = await book(caseId, x, { key });
    expect([again.status, again.data]).toEqual([201, first.data]);
    // other times are another request: a client that names nothing is refused as well
    const other = await book(caseId, y);
    expect([other.status, other.code]).toEqual([409, 'FULFILLMENT_OPEN_REQUEST_EXISTS']);
    expect((other.body.error as { details: unknown }).details).toEqual({ open_request_ids: [id] });
    const ids = async () =>
      (
        (await requestsOf(caseId, principal('owner'))).data.service_requests as { id: string }[]
      ).map((one) => one.id);
    expect(await ids()).toEqual([id]);
    for (const known of ['x', ['x'], null, [1]]) {
      const bad = await book(caseId, y, { known });
      expect([bad.status, bad.code]).toEqual([400, 'FULFILLMENT_REQUEST_INVALID']);
    }
    const second = await book(caseId, y, { known: [id] });
    expect(second.status).toBe(201);
    expect(await ids()).toEqual([(second.data.request as { id: string }).id, id]);
  });

  test('after the whole request is cancelled, the same result is offered and booked again with other times, naming nothing', async () => {
    const caseId = (await publishedCase(a(), here(), undefined, 'PLUMBING')).caseId;
    const o = offered((await offer(caseId, principal('owner'))).data);
    const [x, y] = (o?.allowed_windows ?? []).map(({ starts_at, ends_at }) => ({
      starts_at,
      ends_at,
    }));
    if (x === undefined || y === undefined) throw new Error('no blocks');
    const first = await book(caseId, x);
    expect(first.status).toBe(201);
    const { id } = first.data.request as { id: string };
    const cancelled = await a().call({
      operationId: 'cancelServiceRequest',
      method: 'POST',
      path: `/api/v1/service-requests/${id}/cancel`,
      principal: principal('owner'),
      key: randomUUID(),
      body: { reason_code: 'SCHEDULING_CONFLICT' },
    });
    expect(cancelled.status).toBe(200);
    expect(offered((await offer(caseId, principal('owner'))).data)?.allowed_windows).toContainEqual(
      expect.objectContaining(y),
    );
    const second = await book(caseId, y);
    expect(second.status).toBe(201);
    expect((second.data.request as { id: string }).id).not.toBe(id);
  });

  test('amendment of 2026-11-26 (FIX-VS-004 finding 1): a home created before its ZIP was covered has no offer; once a coverage change covers it, it has one', async () => {
    /** A second fixture ZIP in the 997xx test range, uncovered until this test covers it. */
    const LATE_ZIP = '99707';
    const owner = principal('owner');
    const created = await createPropertyCall(a(), owner, fixtures.householdId, {
      address: { ...ADDRESS, postal_code: LATE_ZIP },
    });
    expect(created.status).toBe(201);
    const lateHome = String(created.data.property_id);
    expect(created.data.geography).toMatchObject({ market_id: null, service_region_id: null });
    await grantHousehold(a(), lateHome, fixtures.householdId);
    const lateCase = (
      await publishedCase(a(), { ...fixtures, propertyId: lateHome }, undefined, 'PLUMBING')
    ).caseId;
    // the versions are active (AC-1, AC-3 above): only the missing market keeps the offer away
    expect((await offer(lateCase, owner, lateHome)).data).toEqual({ booking_offer: null });
    const markets = await manage('listMarkets', 'GET', '/markets');
    const region = (
      markets.data.markets as {
        service_regions: { service_region_id: string; version: number; postal_codes: string[] }[];
      }[]
    )[0]?.service_regions.find((item) => item.service_region_id === regionId);
    if (region === undefined) throw new Error('no region');
    const covered = await manage(
      'updateServiceRegionCoverage',
      'POST',
      `/service-regions/${regionId}/coverage`,
      {
        expected_version: region.version,
        postal_codes: [...new Set([...region.postal_codes, LATE_ZIP])],
      },
    );
    expect(covered.status).toBe(200);
    const answer = await offer(lateCase, owner, lateHome);
    expect(answer.status).toBe(200);
    const o = offered(answer.data);
    expect(o).toMatchObject({
      property_id: lateHome,
      trade_code: 'PLUMBING',
      time_zone: 'America/Chicago',
    });
    expect(o?.allowed_windows.length).toBeGreaterThan(0);
  }, 60_000);
});
