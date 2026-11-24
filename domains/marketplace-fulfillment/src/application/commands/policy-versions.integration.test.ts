import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import {
  type Active,
  CONTEXT_INVALID,
  FIXTURE,
  HOMEOWNER_WINDOW,
  NOW,
  BOOKED_BLOCKS,
  FIXTURE_REGION,
} from './application.test-support.js';
import { SYSTEM_MATCHING } from './part-b.test-support.js';
import { proofWorld } from './proving.test-support.js';

/**
 * FIX-FUL-005 (plan D-5): the policy decision, its VERSION and its reason codes are retained, a new
 * version is the one used from then on (and the older rows keep the older number), and every way the
 * policy can fail to answer ends with the request in front of a person: no candidate, no offer.
 * Fixture values are test data only (ADR-0010 PE-21); no value here is a founder's.
 */
interface DecisionRow extends Record<string, unknown> {
  readonly policy_name: string | null;
  readonly policy_version: number | null;
  readonly decision_code: string;
  readonly reason_codes: string[];
}

describe('FIX-FUL-005: policy versions, decisions and reason codes', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  const { inTx, user } = world;

  const decisionsOf = async (requestId: string): Promise<readonly DecisionRow[]> =>
    (
      await db().transaction((tx) =>
        tx.query<DecisionRow>(
          `SELECT policy_name, policy_version, decision_code, reason_codes
             FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1
            ORDER BY evaluated_at, created_at, id`,
          [requestId],
        ),
      )
    ).rows;
  const job = () => SYSTEM_MATCHING();
  const offerJob = (app: ReturnType<typeof world.build>['app'], requestId: string) =>
    inTx((tx) => app.commands.offerJob(tx, { actor: job(), operationId: randomUUID(), requestId }));
  const offersOf = (requestId: string) => world.offersOf(requestId);
  const stateOf = async (requestId: string) => (await world.loadRequest(requestId)).state;
  const create = (app: ReturnType<typeof world.build>['app']) =>
    inTx((tx) =>
      app.commands.createServiceRequest(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: BOOKED_BLOCKS,
        postalCode: '77406',
        scope: { geography: {} },
        serviceRegionId: FIXTURE_REGION,
      }),
    );

  test('a booking keeps the policy name, the version number, the outcome and the reason codes', async () => {
    const { app } = world.build({ policyOptions: { version: () => 'v7' } });
    const created = await create(app);
    // FIX-FUL-006: two decisions of one transaction share their times; compared by policy name
    const byName = <T extends { policy_name: unknown }>(rows: readonly T[]) =>
      [...rows].sort((x, y) => String(x.policy_name).localeCompare(String(y.policy_name)));
    expect(byName(await decisionsOf(created.aggregateId))).toEqual(
      byName([
        {
          policy_name: 'fulfillment.scheduling',
          policy_version: 7,
          decision_code: 'ALLOW',
          reason_codes: ['BOOKING_ALLOWED'],
        },
        // FIX-FUL-006: the booking-blocks version the same booking was judged by
        {
          policy_name: 'fulfillment.booking-blocks',
          policy_version: 7,
          decision_code: 'ALLOW',
          reason_codes: ['BLOCKS_MATCH'],
        },
      ]),
    );
  });

  test('a new version is the one used from then on; the older rows keep the older number and the older values', async () => {
    const values = {
      'fulfillment.matching': { ...FIXTURE['fulfillment.matching'] },
      'fulfillment.scheduling': { ...FIXTURE['fulfillment.scheduling'] },
      'fulfillment.eligibility-freshness': { ...FIXTURE['fulfillment.eligibility-freshness'] },
    } as unknown as Active;
    let version = 'v1';
    const { app } = world.build({ active: values, policyOptions: { version: () => version } });
    const t = world.technician();
    const first = await world.seedOffering([t.technicianId], { offers: false });
    await offerJob(app, first.requestId);
    // version 2 shortens the offer's life (an operator's new version, here only fixture data)
    version = 'v2';
    Object.assign(values['fulfillment.matching'] ?? {}, { offerExpiryMinutes: 30 });
    const second = await world.seedOffering([t.technicianId], { offers: false });
    await offerJob(app, second.requestId);

    const minutes = async (requestId: string) => {
      const [offer] = await offersOf(requestId);
      return ((offer?.expiresAt?.getTime() ?? 0) - (offer?.offeredAt?.getTime() ?? 0)) / 60_000;
    };
    expect(await minutes(first.requestId)).toBe(120);
    expect(await minutes(second.requestId)).toBe(30);
    const versions = async (requestId: string) =>
      (await decisionsOf(requestId))
        .filter((d) => d.policy_name === 'fulfillment.matching')
        .map((d) => d.policy_version);
    expect(await versions(first.requestId)).toEqual([1]);
    expect(await versions(second.requestId)).toEqual([2]);
  });

  test('a deny outcome is kept with its closed reason and ends in manual dispatch with no further offer', async () => {
    const values = {
      'fulfillment.matching': { ...FIXTURE['fulfillment.matching'], maxCandidatesTried: 1 },
      'fulfillment.scheduling': { ...FIXTURE['fulfillment.scheduling'] },
      'fulfillment.eligibility-freshness': { ...FIXTURE['fulfillment.eligibility-freshness'] },
    } as unknown as Active;
    const { app } = world.build({ active: values, policyOptions: { version: () => 'v4' } });
    const one = world.technician();
    const two = world.technician();
    const seeded = await world.seedOffering([one.technicianId, two.technicianId], {
      offers: false,
    });
    await offerJob(app, seeded.requestId);
    const [open] = await offersOf(seeded.requestId);
    await inTx((tx) =>
      app.commands.declineJobOffer(tx, {
        actor: user(one.userId),
        operationId: randomUUID(),
        offerId: open?.id ?? '',
      }),
    );
    await offerJob(app, seeded.requestId);
    expect(await stateOf(seeded.requestId)).toBe('MANUAL_DISPATCH');
    expect(await offersOf(seeded.requestId)).toHaveLength(1); // the second candidate is never offered
    expect(await decisionsOf(seeded.requestId)).toContainEqual({
      policy_name: 'fulfillment.matching',
      policy_version: 4,
      decision_code: 'DENY',
      reason_codes: ['MAX_CANDIDATES_REACHED'],
    });
  });

  const manualWith = async (
    options: Parameters<typeof world.build>[0],
    expectDecision: (rows: readonly DecisionRow[]) => void,
  ) => {
    const { app } = world.build(options);
    const t = world.technician();
    const seeded = await world.seedOffering([t.technicianId], { offers: false });
    await offerJob(app, seeded.requestId);
    expect(await stateOf(seeded.requestId)).toBe('MANUAL_DISPATCH');
    expect(await offersOf(seeded.requestId)).toEqual([]);
    expectDecision(await decisionsOf(seeded.requestId));
  };

  test('no version in force for the stored scope: manual dispatch, a decision with no policy name, never a Global fallback', async () => {
    await manualWith(
      { policyOptions: { matchScope: { geography: { market: 'ELSEWHERE' } } } },
      (rows) => {
        expect(rows.some((r) => r.reason_codes.includes('NO_ACTIVE_POLICY'))).toBe(true);
        expect(rows.every((r) => r.policy_name === null || r.policy_version !== null)).toBe(true);
      },
    );
  });

  test('no active matching version at all: manual dispatch with the closed reason', async () => {
    const rest: Active = {
      'fulfillment.scheduling': { ...FIXTURE['fulfillment.scheduling'] },
      'fulfillment.eligibility-freshness': { ...FIXTURE['fulfillment.eligibility-freshness'] },
    };
    await manualWith({ active: rest }, (rows) => {
      expect(rows.some((r) => r.reason_codes.includes('NO_ACTIVE_POLICY'))).toBe(true);
    });
  });

  test('the policy source is unreachable: manual dispatch with POLICY_UNAVAILABLE', async () => {
    await manualWith(
      {
        policyOptions: {
          onEvaluate: () => {
            throw new Error('policy source down');
          },
        },
      },
      (rows) => {
        expect(rows.some((r) => r.reason_codes.includes('POLICY_UNAVAILABLE'))).toBe(true);
      },
    );
  });

  test('the decided values cannot be read: manual dispatch, never a default value', async () => {
    await manualWith({ policyOptions: { valuesFail: true } }, (rows) => {
      expect(rows.some((r) => r.reason_codes.includes('POLICY_UNAVAILABLE'))).toBe(true);
    });
  });

  test('a context the policy schema refuses is the caller bug, not a candidate: manual dispatch', async () => {
    await manualWith(
      {
        policyOptions: {
          onEvaluate: () => {
            throw new AppError(CONTEXT_INVALID);
          },
        },
      },
      () => undefined,
    );
  });

  test('an eligibility answer older than the freshness version allows is refused with the version recorded', async () => {
    const t = world.technician();
    world.poolCandidates.length = 0;
    world.poolCandidates.push(t.technicianId);
    const stale = world.build({
      // the command reads the clock ten minutes after the finding was stamped
      clock: () => new Date(NOW.getTime() + 10 * 60_000),
      policyOptions: { version: () => 'v5' },
    }).app;
    const seeded = await world.seedOffering([t.technicianId], { offers: false });
    await offerJob(stale, seeded.requestId);
    expect(await stateOf(seeded.requestId)).toBe('MANUAL_DISPATCH');
    expect(await offersOf(seeded.requestId)).toEqual([]);
    expect(await decisionsOf(seeded.requestId)).toContainEqual({
      policy_name: 'fulfillment.eligibility-freshness',
      policy_version: 5,
      decision_code: 'DENY',
      reason_codes: ['FINDING_STALE'],
    });
  });
});
