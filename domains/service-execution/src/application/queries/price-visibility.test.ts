import { describe, expect, it } from 'vitest';

import type { CurrentScopeDto, ScopeHistoryDto } from '../../domain/aggregates/dto.js';
import {
  HOMEOWNER_ID,
  REQUEST_ID,
  STAFF_ID,
  confirmedScope,
  draftScope,
  workOrder,
} from '../../domain/state-machines/fixtures.test-support.js';
import type { ServiceRuntime } from '../commands/runtime.js';
import {
  householdSeesPrice,
  withDecisionRights,
  viewerScopeOptions,
  withPriceVisibility,
  withoutPricesCurrent,
  withoutPricesHistory,
} from './queries.js';

/**
 * FIX-TECH-021 review MAJOR-1 (OD-SVC-006-03 option C, founder round 21): only the request's
 * creator in the household reads the price; the work order's technician and staff are not household
 * viewers. Review MINOR-2 (M5): a household or staff viewer is never offered a priced command.
 */
const runtimeWith = (request: () => Promise<unknown>): ServiceRuntime =>
  ({
    fulfillment: { request, assignment: () => Promise.resolve(null) },
  }) as unknown as ServiceRuntime;
const creatorRuntime = runtimeWith(() =>
  Promise.resolve({
    serviceRequestId: REQUEST_ID,
    propertyId: REQUEST_ID,
    requesterUserId: HOMEOWNER_ID,
  }),
);
const OTHER = '00000000-0000-4000-8000-000000000099';
const PRICE = {
  total: { amount_minor: 100, currency: 'USD' },
  lines: [{ kind: 'LABOR' as const, amount: { amount_minor: 100, currency: 'USD' } }],
};
const version = {
  id: REQUEST_ID,
  work_order_id: REQUEST_ID,
  version_number: 1,
  based_on_scope_version_id: null,
  work_description: 'Words.',
  created_at: '2026-11-24T10:00:00.000Z',
  price: PRICE,
};

describe('householdSeesPrice', () => {
  const wo = workOrder('IN_PROGRESS');

  it('the creator sees the price; another household reader does not; technician and staff are not household readers', async () => {
    expect(
      await householdSeesPrice(creatorRuntime, { kind: 'HOMEOWNER', userId: HOMEOWNER_ID }, wo),
    ).toBe(true);
    expect(await householdSeesPrice(creatorRuntime, { kind: 'HOMEOWNER', userId: OTHER }, wo)).toBe(
      false,
    );
    expect(
      await householdSeesPrice(creatorRuntime, { kind: 'TECHNICIAN', userId: OTHER }, wo),
    ).toBe(true);
    expect(await householdSeesPrice(creatorRuntime, { kind: 'STAFF', userId: STAFF_ID }, wo)).toBe(
      true,
    );
  });

  it('an unknown request or a failed read withholds the price, never shows it', async () => {
    const viewer = { kind: 'HOMEOWNER' as const, userId: HOMEOWNER_ID };
    expect(
      await householdSeesPrice(
        runtimeWith(() => Promise.resolve(null)),
        viewer,
        wo,
      ),
    ).toBe(false);
    expect(
      await householdSeesPrice(
        runtimeWith(() => Promise.reject(new Error('down'))),
        viewer,
        wo,
      ),
    ).toBe(false);
    expect(await householdSeesPrice({} as ServiceRuntime, viewer, wo)).toBe(false);
  });

  it('the withheld reads keep every word and change, and only drop the prices', async () => {
    const current = { current: version, other: 1 } as unknown as CurrentScopeDto;
    const history = { versions: [version, version], changes: [1] } as unknown as ScopeHistoryDto;
    expect(withoutPricesCurrent(current)).toEqual({
      current: { ...version, price: null },
      other: 1,
    });
    expect(withoutPricesHistory(history)).toEqual({
      versions: [
        { ...version, price: null },
        { ...version, price: null },
      ],
      changes: [1],
    });
    const read = (userId: string) => ({
      dto: current,
      viewer: { kind: 'HOMEOWNER' as const, userId },
      workOrder: wo,
    });
    expect(
      await withPriceVisibility(creatorRuntime, read(HOMEOWNER_ID), withoutPricesCurrent),
    ).toBe(current);
    expect(
      (await withPriceVisibility(creatorRuntime, read(OTHER), withoutPricesCurrent)).current?.price,
    ).toBeNull();
  });
});

describe('viewerScopeOptions (review MINOR-2, M5)', () => {
  it('only the technician viewer is offered a command; a household or staff viewer never is, priced or not', () => {
    for (const [state, scope] of [
      ['TECH_REVIEW', draftScope()],
      ['IN_PROGRESS', confirmedScope()],
    ] as const) {
      const tech = viewerScopeOptions('TECHNICIAN', workOrder(state), scope, undefined);
      expect(tech.options.canConfirmWithPrice || tech.changeOptions.canRequestChangeWithPrice).toBe(
        true,
      );
      for (const kind of ['HOMEOWNER', 'STAFF'] as const) {
        const other = viewerScopeOptions(kind, workOrder(state), scope, undefined);
        expect(Object.values(other.options).concat(Object.values(other.changeOptions))).toEqual([
          false,
          false,
          false,
          false,
          false,
          false,
        ]);
      }
    }
  });
});

describe('withDecisionRights (re-review MINOR-A, mutation V4)', () => {
  const wo = workOrder('SCOPE_CHANGE_PENDING');
  const pending = {
    scope_change_id: REQUEST_ID,
    version: 1,
    requested_at: '2026-11-24T10:00:00.000Z',
    base_scope_version_id: REQUEST_ID,
    base_work_description: 'Before.',
    proposed_scope_version_id: REQUEST_ID,
    proposed_work_description: 'After.',
    base_price: PRICE,
    proposed_price: PRICE,
    price_change: { amount_minor: 0, currency: 'USD' },
  };
  const read = (userId: string, canApprove: boolean) =>
    ({
      status: {
        work_order_id: REQUEST_ID,
        work_order_state: 'SCOPE_CHANGE_PENDING',
        pending,
        last_decision: null,
      },
      viewer: { kind: 'HOMEOWNER' as const, userId },
      workOrder: wo,
      options: { canApprove, canReject: canApprove },
    }) as unknown as Parameters<typeof withDecisionRights>[1];

  it('a household reader who did not create the request reads no price and may not decide', async () => {
    const answer = await withDecisionRights(creatorRuntime, read(OTHER, true));
    expect(answer.pending).toEqual({
      ...pending,
      base_price: null,
      proposed_price: null,
      price_change: null,
    });
    expect([answer.can_approve_scope_change, answer.can_reject_scope_change]).toEqual([
      false,
      false,
    ]);
  });

  it('the creator reads the prices; a creator fact that cannot be read is the retryable port error', async () => {
    expect((await withDecisionRights(creatorRuntime, read(HOMEOWNER_ID, false))).pending).toEqual(
      pending,
    );
    await expect(
      withDecisionRights(
        runtimeWith(() => Promise.reject(new Error('down'))),
        read(HOMEOWNER_ID, true),
      ),
    ).rejects.toMatchObject({ code: 'SERVICE_PORT_UNAVAILABLE' });
  });
});
