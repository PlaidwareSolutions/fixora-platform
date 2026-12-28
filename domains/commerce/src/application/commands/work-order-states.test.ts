import { money } from '@fixora/money';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { workOrderStates } from '../../domain/state-machines/spec-states.test-support.js';
import type { ApprovedScopeView } from '../ports/ports.js';
import { WORK_ORDER_STATES_WORK_COMPLETED } from './assignment-standing.js';
import {
  WORK_ORDER_STATES_KNOWN,
  WORK_ORDER_STATES_REFUSING_CHARGE,
  approvedPriceFrom,
} from './runtime.js';

/**
 * FIX-COM-004 review MAJOR-1 (G-COM-004-1 remedy a): the approved price, which CreatePayment,
 * AuthorizePayment, AdjustAuthorization and CapturePayment all read through `approvedPriceFrom`,
 * is refused for a cancelled work order and for a state Commerce does not know; every other state
 * of Service Execution section 5 passes (capture after completion is the decided path, OD-W6-03).
 */
const viewIn = (workOrderState: string): ApprovedScopeView => ({
  workOrderId: '11111111-1111-4111-8111-111111111111',
  serviceRequestId: '22222222-2222-4222-8222-222222222222',
  assignmentId: '44444444-4444-4444-8444-444444444444',
  workOrderState,
  workStart: 'STARTED',
  current: { scopeVersionId: '33333333-3333-4333-8333-333333333333', total: money(12_550n, 'USD') },
  changePending: false,
});

function reasonOf(state: string): string | undefined {
  try {
    approvedPriceFrom(viewIn(state));
    return undefined;
  } catch (error) {
    if (!isAppError(error)) throw error;
    expect(error.code).toBe('COMMERCE_APPROVED_PRICE_UNAVAILABLE');
    return (error.details as { reason?: string } | undefined)?.reason;
  }
}

describe('FIX-COM-004 review MAJOR-1: the work-order state of the approved price', () => {
  test('Commerce knows exactly the work-order states of Service Execution section 5', () => {
    expect([...WORK_ORDER_STATES_KNOWN].sort()).toEqual([...workOrderStates()].sort());
  });

  test('G-COM-002-22: the states after the completion are states Commerce knows, and none of them is before it', () => {
    expect([...WORK_ORDER_STATES_WORK_COMPLETED]).toEqual([
      'COMPLETED',
      'CUSTOMER_REVIEW',
      'CLOSED',
    ]);
    for (const state of WORK_ORDER_STATES_WORK_COMPLETED) {
      expect(WORK_ORDER_STATES_KNOWN.has(state)).toBe(true);
    }
  });

  test('CANCELLED and CLOSED refuse a charge (OD-COM-004-01, owner 2026-11-28)', () => {
    expect([...WORK_ORDER_STATES_REFUSING_CHARGE].sort()).toEqual(['CANCELLED', 'CLOSED']);
    expect(reasonOf('CANCELLED')).toBe('WORK_ORDER_CANCELLED');
    expect(reasonOf('CLOSED')).toBe('WORK_ORDER_CLOSED');
  });

  test.each(['COMPLETED', 'CUSTOMER_REVIEW'])('%s passes: capture after completion', (state) => {
    expect(reasonOf(state)).toBeUndefined();
  });

  test.each([...WORK_ORDER_STATES_KNOWN].filter((s) => s !== 'CANCELLED' && s !== 'CLOSED'))(
    '%s passes to the price rules',
    (state) => {
      expect(reasonOf(state)).toBeUndefined();
    },
  );

  test.each(['', 'SUPERSEDED', 'cancelled', 'NOT_A_STATE'])(
    'an unknown or unreadable state %j refuses (fail closed)',
    (state) => {
      expect(reasonOf(state)).toBe('WORK_ORDER_STATE_UNKNOWN');
    },
  );

  test('a missing state refuses too', () => {
    const full = viewIn('IN_PROGRESS');
    const rest = {
      workOrderId: full.workOrderId,
      serviceRequestId: full.serviceRequestId,
      assignmentId: full.assignmentId,
      current: full.current,
      changePending: full.changePending,
    };
    expect(() => approvedPriceFrom(rest as unknown as ApprovedScopeView)).toThrow(
      expect.objectContaining({ details: { reason: 'WORK_ORDER_STATE_UNKNOWN' } }) as Error,
    );
  });

  test('a cancelled work order refuses before the scope and the price are read', () => {
    const view = { ...viewIn('CANCELLED'), current: null };
    expect(() => approvedPriceFrom(view)).toThrow(
      expect.objectContaining({ details: { reason: 'WORK_ORDER_CANCELLED' } }) as Error,
    );
  });
});
