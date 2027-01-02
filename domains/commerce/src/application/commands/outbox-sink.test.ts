import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { PAYMENT_OPERATIONS, PAYOUT_OPERATIONS } from '../../domain/state-machines/transitions.js';
import type { Payment, PaymentAuthorization, Payout } from '../../domain/aggregates/model.js';
import {
  PAYOUT_ELIGIBLE,
  PAYOUT_FAILED,
  PAYOUT_PAID,
  PAYOUT_HELD,
  PAYOUT_RELEASED,
} from '../../contracts/events.js';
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
    payoutRecords: { loadPayout: () => Promise.resolve(undefined) },
    payments: {
      loadPayment: () => Promise.resolve(payment),
      listAuthorizations: () => Promise.resolve([]),
      listCaptures: () => Promise.resolve([]),
      listRefunds: () => Promise.resolve([]),
      listDisputes: () => Promise.resolve([]),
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

  test('the pending asks announce nothing; a dispute is announced by its fact (Part 12)', () => {
    expect(EVENT_OF_RECORD['Payment:requestAuthorization']).toBe(NO_EVENT);
    expect(EVENT_OF_RECORD['Payment:requestCapture']).toBe(NO_EVENT);
    expect(EVENT_OF_RECORD['Payment:openDispute']).toEqual({ by: BY_FACT, fact: 'DISPUTE_OPENED' });
    // no move waits for a later part any more
    expect(Object.values(EVENT_OF_RECORD)).not.toContain(PART_2);
    // FIX-COM-002 Part 3 (P3-D9): the person's release ask announces nothing; the four payout
    // moves announce their v1 events; Part 5 (G-COM-002-8) adds PAYOUT_PAID
    expect(PAYOUT_OPERATIONS.map((op) => [op, EVENT_OF_RECORD[`Payout:${op}`]])).toEqual([
      ['markPayoutEligible', PAYOUT_ELIGIBLE],
      ['placePayoutHold', PAYOUT_HELD],
      ['requestPayoutRelease', NO_EVENT],
      // FIX-COM-002 Part 10: a retry is a pending ask; a released payout reported failed is FAILED
      ['retryPayoutRelease', NO_EVENT],
      ['confirmPayoutRelease', PAYOUT_RELEASED],
      ['failPayoutRelease', PAYOUT_FAILED],
      ['confirmPayoutPaid', PAYOUT_PAID],
      ['failReleasedPayout', PAYOUT_FAILED],
      ['failPaidPayout', PAYOUT_FAILED],
      ['confirmFailedPayoutPaid', PAYOUT_PAID],
    ]);
    expect(EVENT_OF_RECORD['Payment:confirmAuthorization']).toEqual({
      by: BY_FACT,
      fact: 'AUTHORIZATION_CONFIRMED',
    });
  });

  test('G-COM-004-1 step 3: a freed hold is announced with the whole amount held, and no fee', async () => {
    const hold = (sequenceNumber: number, minor: bigint) =>
      ({ sequenceNumber, amount: money(minor, 'USD') }) as PaymentAuthorization;
    const readers = readersFor(paymentIn('VOIDED'));
    const with2 = {
      ...readers,
      payments: {
        ...readers.payments,
        listAuthorizations: () => Promise.resolve([hold(2, 15_000n), hold(1, 10_000n)]),
      },
    };
    const run = (r: SinkReaders) =>
      eventsOfChange(r, tx, [recordOf('confirmAuthorizationRelease')], {
        operation: 'ReleaseAuthorization',
        actor: USER,
        facts: [],
      });
    expect(EVENT_OF_RECORD['Payment:requestAuthorizationRelease']).toBe(NO_EVENT);
    const [event] = await run(with2);
    expect(event).toMatchObject({
      event_type: 'fixora.commerce.payment_authorization_voided',
      event_version: 1,
    });
    expect(event?.payload).toEqual({
      payment_id: PAYMENT_ID,
      work_order_id: WORK_ORDER_ID,
      amount: { amount_minor: 15_000, currency: 'USD' },
      payment_state: 'VOIDED',
    });
    await expect(run(readers)).rejects.toThrow(TypeError);
  });

  test('each fact announces one registered event', () => {
    expect(
      Object.values(EVENT_OF_FACT)
        .map((e) => e.constant)
        .sort(),
    ).toEqual([
      // FIX-COM-002 Part 12: a dispute the provider reported, opened or closed
      'DISPUTE_OPENED',
      'DISPUTE_RESOLVED',
      // FIX-CON-013 Part 3
      'PAYEE_SETUP_REQUESTED',
      'PAYMENT_AUTHORIZED',
      'PAYMENT_CAPTURED',
      'PAYMENT_CAPTURE_FAILED',
      'PAYMENT_CREATED',
      'RECONCILIATION_EXCEPTION_CREATED',
      'REFUND_COMPLETED',
      'REFUND_REQUESTED',
    ]);
  });

  test('FIX-CON-013: a request for a payment setup is announced with the company and the instant, and nothing else', async () => {
    const [event, ...more] = await eventsOfChange(readersFor(paymentIn('CREATED')), tx, [], {
      operation: 'RecordPayeeSetupPerson',
      actor: USER,
      facts: [{ kind: 'PAYEE_SETUP_REQUESTED', payeeOrganizationId: PAYEE_ID, requestedAt: at }],
    });
    expect(more).toEqual([]);
    expect(event).toMatchObject({
      event_type: 'fixora.commerce.payee_setup_requested',
      event_version: 1,
      aggregate_type: 'Payee',
      aggregate_id: PAYEE_ID,
      actor_type: 'user',
      actor_id: USER.id,
      occurred_at: at,
    });
    expect(event?.payload).toEqual({
      payee_organization_id: PAYEE_ID,
      requested_at: at.toISOString(),
    });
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

  // FIX-COM-002 Part 12 registered DISPUTE_OPENED: the move arrives with the dispute it opened
  test('Payment:openDispute arriving without its dispute is a TypeError', async () => {
    await expect(
      eventsOfChange(readersFor(paymentIn('DISPUTED')), tx, [recordOf('openDispute')], {
        operation: 'RecordProviderEvent',
        actor: USER,
        facts: [],
      }),
    ).rejects.toThrow(/arrived without its DISPUTE_OPENED/);
  });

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
              holdEndsAt: null,
              holdEnded: false,
              holdChargedOrder: null,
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

describe('FIX-COM-002 Part 3 (P3-D9): a payout move announces its event from the payout as saved', () => {
  const PAYOUT_ID = '55555555-5555-4555-8555-555555555555';
  const payoutIn = (state: Payout['state']): Payout =>
    ({
      id: PAYOUT_ID,
      paymentId: PAYMENT_ID,
      payeeOrganizationId: PAYEE_ID,
      amount: money(9120n, 'USD'),
      state,
      stateChangedAt: at,
    }) as Payout;
  const readers = (payout: Payout | undefined): SinkReaders => ({
    ...readersFor(paymentIn('CAPTURED')),
    payoutRecords: { loadPayout: () => Promise.resolve(payout) },
  });
  const payoutRecord = (operation: string, to: string): TransitionRecord =>
    Object.freeze({
      aggregate: 'Payout',
      operation,
      aggregateId: PAYOUT_ID,
      versionRead: 1,
      from: 'X',
      to,
    });

  test.each([
    ['markPayoutEligible', 'ELIGIBLE', 'payout_eligible'],
    ['placePayoutHold', 'HOLD', 'payout_held'],
    ['confirmPayoutRelease', 'RELEASED', 'payout_released'],
    ['failPayoutRelease', 'FAILED', 'payout_failed'],
  ] as const)('%s announces %s', async (operation, state, name) => {
    const events = await eventsOfChange(
      readers(payoutIn(state)),
      tx,
      [payoutRecord(operation, state)],
      { operation: 'X', actor: USER, facts: [] },
    );
    expect(events).toEqual([
      expect.objectContaining({
        event_type: `fixora.commerce.${name}`,
        aggregate_type: 'Payout',
        aggregate_id: PAYOUT_ID,
        payload: {
          payout_id: PAYOUT_ID,
          payment_id: PAYMENT_ID,
          payee_organization_id: PAYEE_ID,
          amount: { amount_minor: 9120, currency: 'USD' },
          payout_state: state,
        },
      }),
    ]);
  });

  test('the release ask announces nothing; a payout not in the move state is a TypeError', async () => {
    expect(
      await eventsOfChange(
        readers(payoutIn('RELEASE_PENDING')),
        tx,
        [payoutRecord('requestPayoutRelease', 'RELEASE_PENDING')],
        { operation: 'X', actor: USER, facts: [] },
      ),
    ).toEqual([]);
    await expect(
      eventsOfChange(
        readers(payoutIn('HOLD')),
        tx,
        [payoutRecord('markPayoutEligible', 'ELIGIBLE')],
        {
          operation: 'X',
          actor: USER,
          facts: [],
        },
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      eventsOfChange(readers(undefined), tx, [payoutRecord('placePayoutHold', 'HOLD')], {
        operation: 'X',
        actor: USER,
        facts: [],
      }),
    ).rejects.toThrow(/payout is not in the transaction/);
  });
});
