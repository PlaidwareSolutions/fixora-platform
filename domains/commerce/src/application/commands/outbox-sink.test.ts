import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { PAYMENT_OPERATIONS, PAYOUT_OPERATIONS } from '../../domain/state-machines/transitions.js';
import type { Payment } from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import type { CommerceOutboxEventInput } from '../ports/ports.js';
import {
  BY_FACT,
  EVENT_OF_FACT,
  EVENT_OF_RECORD,
  NO_EVENT,
  PART_2,
  type SinkReaders,
  createOutboxTransitionSink,
  eventsOfChange,
} from './outbox-sink.js';

/**
 * FIX-COM-004 plan D-3: the one table from a transition record to its event is complete (every
 * operation of both machines is listed), a record it does not list, one Part 2 registers and one
 * announced by a fact that is missing are each a `TypeError`, so nothing moves unpublished. Over
 * stub readers and a transaction that refuses every statement.
 */
const PAYMENT_ID = '11111111-1111-4111-8111-111111111111';
const WORK_ORDER_ID = '22222222-2222-4222-8222-222222222222';
const PAYEE_ID = '33333333-3333-4333-8333-333333333333';
const USER = { type: 'user' as const, id: '44444444-4444-4444-8444-444444444444' };
const at = new Date('2026-11-27T10:00:00.000Z');

const tx = {
  query: () => Promise.reject(new Error('no statement is sent by the writer itself')),
} as unknown as Transaction;

function paymentIn(state: Payment['state']): Payment {
  return Object.freeze({
    id: PAYMENT_ID,
    workOrderId: WORK_ORDER_ID,
    payerUserId: USER.id,
    payeeOrganizationId: PAYEE_ID,
    provider: 'test-provider',
    providerPaymentReference: null,
    currency: 'USD',
    state,
    stateChangedAt: at,
    version: 2,
    createdAt: at,
    updatedAt: at,
  } as Payment);
}

function readersFor(payment: Payment): SinkReaders {
  return {
    payments: {
      loadPayment: () => Promise.resolve(payment),
      listAuthorizations: () => Promise.resolve([]),
      listCaptures: () => Promise.resolve([]),
      listRefunds: () => Promise.resolve([]),
    },
    reconciliation: { loadReconciliationItem: () => Promise.resolve(undefined) },
  };
}

const recordOf = (operation: string, aggregate = 'Payment'): TransitionRecord =>
  Object.freeze({
    aggregate,
    operation,
    aggregateId: PAYMENT_ID,
    versionRead: 1,
    from: 'X',
    to: 'Y',
  });

describe('FIX-COM-004 D-3: the record table', () => {
  test('lists every operation of the Payment and Payout machines, and nothing else', () => {
    const expected = [
      ...PAYMENT_OPERATIONS.map((op) => `Payment:${op}`),
      ...PAYOUT_OPERATIONS.map((op) => `Payout:${op}`),
    ].sort();
    expect(Object.keys(EVENT_OF_RECORD).sort()).toEqual(expected);
  });

  test('the pending asks announce nothing; disputes and payouts wait for Part 2', () => {
    expect(EVENT_OF_RECORD['Payment:requestAuthorization']).toBe(NO_EVENT);
    expect(EVENT_OF_RECORD['Payment:requestCapture']).toBe(NO_EVENT);
    expect(EVENT_OF_RECORD['Payment:openDispute']).toBe(PART_2);
    for (const op of PAYOUT_OPERATIONS) expect(EVENT_OF_RECORD[`Payout:${op}`]).toBe(PART_2);
    expect(EVENT_OF_RECORD['Payment:confirmAuthorization']).toEqual({
      by: BY_FACT,
      fact: 'AUTHORIZATION_CONFIRMED',
    });
  });

  test('each fact announces one of the eight registered events', () => {
    expect(
      Object.values(EVENT_OF_FACT)
        .map((e) => e.constant)
        .sort(),
    ).toEqual([
      'PAYMENT_AUTHORIZED',
      'PAYMENT_CAPTURED',
      'PAYMENT_CAPTURE_FAILED',
      'PAYMENT_CREATED',
      'RECONCILIATION_EXCEPTION_CREATED',
      'REFUND_COMPLETED',
      'REFUND_REQUESTED',
    ]);
  });

  test('a record the table does not list is a TypeError', async () => {
    await expect(
      eventsOfChange(readersFor(paymentIn('AUTHORIZED')), tx, [recordOf('somethingNew')], {
        operation: 'X',
        actor: USER,
        facts: [],
      }),
    ).rejects.toThrow(/has no entry in the event table/);
  });

  test.each(['Payment:openDispute', 'Payout:placePayoutHold', 'Payout:confirmPayoutPaid'])(
    '%s is refused until Part 2 registers its event',
    async (key) => {
      const [aggregate, operation] = key.split(':') as [string, string];
      await expect(
        eventsOfChange(readersFor(paymentIn('CAPTURED')), tx, [recordOf(operation, aggregate)], {
          operation: 'X',
          actor: USER,
          facts: [],
        }),
      ).rejects.toThrow(/Part 2 registers/);
    },
  );

  test('a record announced by its fact, arriving without it, is a TypeError', async () => {
    await expect(
      eventsOfChange(readersFor(paymentIn('AUTHORIZED')), tx, [recordOf('confirmAuthorization')], {
        operation: 'AuthorizePayment',
        actor: USER,
        facts: [],
      }),
    ).rejects.toThrow(/arrived without its AUTHORIZATION_CONFIRMED/);
  });

  test('a pending ask writes nothing; a failed authorization announces itself from the saved row', async () => {
    const asked = await eventsOfChange(
      readersFor(paymentIn('AUTHORIZATION_PENDING')),
      tx,
      [recordOf('requestAuthorization')],
      { operation: 'AuthorizePayment', actor: USER, facts: [] },
    );
    expect(asked).toEqual([]);
    const failed = await eventsOfChange(
      readersFor(paymentIn('AUTH_FAILED')),
      tx,
      [recordOf('failAuthorization')],
      { operation: 'AuthorizePayment', actor: USER, facts: [] },
    );
    expect(failed).toEqual([
      expect.objectContaining({
        event_type: 'fixora.commerce.payment_authorization_failed',
        payload: {
          payment_id: PAYMENT_ID,
          work_order_id: WORK_ORDER_ID,
          payment_state: 'AUTH_FAILED',
        },
      }),
    ]);
  });

  test('a fact whose row is not in the state it announces is a TypeError, never a wrong event', async () => {
    await expect(
      eventsOfChange(readersFor(paymentIn('AUTHORIZED')), tx, [], {
        operation: 'CreatePayment',
        actor: USER,
        facts: [{ kind: 'PAYMENT_CREATED', paymentId: PAYMENT_ID }],
      }),
    ).rejects.toThrow(/created payment/);
  });

  test('the writer appends each event in the caller transaction and lets a failure through', async () => {
    const appended: CommerceOutboxEventInput[] = [];
    const sink = createOutboxTransitionSink({
      outbox: {
        append: (given, input) => {
          expect(given).toBe(tx);
          appended.push(input);
          return Promise.resolve(input);
        },
      },
      readers: readersFor(paymentIn('CREATED')),
    });
    expect(sink.kind).toBe('OUTBOX');
    await sink.record(tx, [], {
      operation: 'CreatePayment',
      actor: USER,
      facts: [{ kind: 'PAYMENT_CREATED', paymentId: PAYMENT_ID }],
    });
    expect(appended).toEqual([
      expect.objectContaining({
        event_type: 'fixora.commerce.payment_created',
        actor_type: 'user',
        actor_id: USER.id,
        occurred_at: at,
        payload: {
          payment_id: PAYMENT_ID,
          work_order_id: WORK_ORDER_ID,
          payee_organization_id: PAYEE_ID,
          currency: 'USD',
          payment_state: 'CREATED',
        },
      }),
    ]);
    const failing = createOutboxTransitionSink({
      outbox: { append: () => Promise.reject(new Error('append failed')) },
      readers: readersFor(paymentIn('CREATED')),
    });
    await expect(
      failing.record(tx, [], {
        operation: 'CreatePayment',
        actor: USER,
        facts: [{ kind: 'PAYMENT_CREATED', paymentId: PAYMENT_ID }],
      }),
    ).rejects.toThrow(/append failed/);
  });

  test('amounts go out as the M-7 wire object', async () => {
    const payment = paymentIn('AUTHORIZED');
    const readers: SinkReaders = {
      ...readersFor(payment),
      payments: {
        ...readersFor(payment).payments,
        listAuthorizations: () =>
          Promise.resolve([
            {
              id: '55555555-5555-4555-8555-555555555555',
              paymentId: PAYMENT_ID,
              sequenceNumber: 1,
              scopeVersionId: '66666666-6666-4666-8666-666666666666',
              amount: money(12_550n, 'USD'),
              providerReference: 'pi_1',
              authorizedAt: at,
              createdAt: at,
            },
          ]),
      },
    };
    const [event] = await eventsOfChange(readers, tx, [recordOf('confirmAuthorization')], {
      operation: 'AuthorizePayment',
      actor: USER,
      facts: [
        {
          kind: 'AUTHORIZATION_CONFIRMED',
          paymentId: PAYMENT_ID,
          paymentAuthorizationId: '55555555-5555-4555-8555-555555555555',
        },
      ],
    });
    expect(event?.payload.amount).toEqual({ amount_minor: 12_550, currency: 'USD' });
    // never the provider reference (section 18)
    expect(JSON.stringify(event?.payload)).not.toContain('pi_1');
  });
});
