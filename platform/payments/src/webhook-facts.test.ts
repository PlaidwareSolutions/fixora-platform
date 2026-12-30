import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { isPaymentProviderFact } from './facts.js';
import { paymentWebhookData, verifiedPaymentWebhook } from './testing.js';
import { heldOperationIdOf, readPaymentWebhook } from './webhook-facts.js';

/**
 * FIX-COM-006 plan D-6 and D-9 without a database: a verified payment webhook becomes a minted fact,
 * or is refused. The join to the provider-call record (review A1) is proven against PostgreSQL in
 * `calls.integration.test.ts`; here a stub transaction finds no record, so a fact about an object
 * Fixora asked for is `HELD` and a dispute has no ask.
 */
const AT = new Date('2026-11-25T10:00:00.000Z');
/** The receipt's transaction, as the route hands it: a stub that finds no call record. */
const empty = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Transaction;

async function code(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    return isAppError(error) ? error.code : error instanceof TypeError ? 'TypeError' : 'other';
  }
  return undefined;
}

describe('readPaymentWebhook', () => {
  test('a verified dispute becomes a minted fact with no ask, the provider time and its origin', async () => {
    const data = paymentWebhookData({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: 'dp_1',
      amount: money(12_550n, 'USD'),
      occurredAt: AT,
    });
    const { eventId, fact } = await readPaymentWebhook(
      empty,
      await verifiedPaymentWebhook('evt_1', data),
      'acme',
    );
    expect(eventId).toBe('evt_1');
    expect(isPaymentProviderFact(fact)).toBe(true);
    expect(fact).toMatchObject({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      ask: { kind: 'NONE' },
      origin: { kind: 'PROVIDER_EVENT', source: 'payments.acme', eventId: 'evt_1' },
    });
    expect(fact.occurredAt).toEqual(AT);
    // P2-D3: a dispute whose provider stated no stage carries none
    expect('dispute' in fact).toBe(false);
  });

  test('G-COM-002-20: only a payout names a request in its own data, with the account, in a known form', async () => {
    let n = 0;
    const read = async (
      extra: Record<string, unknown>,
      subject: 'PAYOUT_PAID' | 'DISPUTE' | 'REFUND',
    ) =>
      code(async () =>
        readPaymentWebhook(
          empty,
          await verifiedPaymentWebhook(`evt_n${String((n += 1))}`, {
            ...paymentWebhookData({
              subject,
              outcome: 'CONFIRMED',
              providerReference: 'po_1',
              amount: money(100n, 'USD'),
              occurredAt: AT,
            }),
            ...extra,
          }),
          'acme',
        ),
      );
    const good = { named_request: 'UNCLEAR', provider_account: 'acct_1' };
    expect(await read(good, 'PAYOUT_PAID')).toBeUndefined();
    // part 3: whose account it came from, also when the payout's data names nothing
    expect(await read({ provider_account: 'acct_1' }, 'PAYOUT_PAID')).toBeUndefined();
    for (const [extra, subject] of [
      [good, 'DISPUTE'],
      [{ named_request: 'UNCLEAR' }, 'PAYOUT_PAID'],
      [{ provider_account: 'acct_1' }, 'REFUND'],
      [{ provider_account: 'a b' }, 'PAYOUT_PAID'],
      [{ ...good, named_request: 'x' }, 'PAYOUT_PAID'],
      [{ ...good, provider_account: 'a b' }, 'PAYOUT_PAID'],
    ] as const) {
      expect(await read(extra, subject)).toBe('WEBHOOK_PAYLOAD_INVALID');
    }
  });

  test('G-COM-002-20 part 3: a payout report says whose account it came from, whatever its data names', async () => {
    const accountOf = async (extra: Record<string, unknown>, subject: 'PAYOUT_PAID' | 'REFUND') => {
      const { named, payoutAccount } = await readPaymentWebhook(
        empty,
        await verifiedPaymentWebhook(`evt_account_${Object.keys(extra).join('_')}_${subject}`, {
          ...paymentWebhookData({
            subject,
            outcome: 'CONFIRMED',
            providerReference: 'po_1',
            amount: money(100n, 'USD'),
            occurredAt: AT,
          }),
          ...extra,
        }),
        'acme',
      );
      return { named, payoutAccount };
    };
    const account = 'acct_1';
    expect(await accountOf({ provider_account: account }, 'PAYOUT_PAID')).toEqual({
      named: null,
      payoutAccount: account,
    });
    expect(
      await accountOf({ named_request: 'UNCLEAR', provider_account: account }, 'PAYOUT_PAID'),
    ).toEqual({ named: { request: 'UNCLEAR', account }, payoutAccount: account });
    expect(await accountOf({}, 'REFUND')).toEqual({ named: null, payoutAccount: null });
  });

  test('FIX-COM-006 P2-D3: a dispute carries its stage and the disputed charge; nothing else may', async () => {
    const dispute = (
      extra: Record<string, unknown>,
      subject: 'DISPUTE' | 'CAPTURE' = 'DISPUTE',
    ) => ({
      ...paymentWebhookData({
        subject,
        outcome: 'CONFIRMED',
        providerReference: subject === 'DISPUTE' ? 'acct_1/dp_1' : 'ch_none',
        amount: money(12_550n, 'USD'),
        occurredAt: AT,
      }),
      ...extra,
    });
    let n = 0;
    const read = async (data: unknown) =>
      readPaymentWebhook(
        empty,
        await verifiedPaymentWebhook(`evt_d${String((n += 1))}`, data),
        'acme',
      );
    const { fact } = await read(
      paymentWebhookData({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: 'acct_1/dp_1',
        amount: money(12_550n, 'USD'),
        occurredAt: AT,
        dispute: { stage: 'FUNDS_WITHDRAWN', disputedReference: 'acct_1/ch_1' },
      }),
    );
    expect(fact.dispute).toEqual({ stage: 'FUNDS_WITHDRAWN', disputedReference: 'acct_1/ch_1' });
    expect(Object.isFrozen(fact.dispute)).toBe(true);
    expect((await read(dispute({ dispute_stage: 'CLOSED_LOST' }))).fact.dispute).toEqual({
      stage: 'CLOSED_LOST',
      disputedReference: null,
    });
    for (const bad of [
      dispute({ dispute_stage: 'WON' }),
      dispute({ dispute_stage: 7 }),
      dispute({ dispute_stage: 'OPENED', disputed_reference: 'ch 1' }),
      // a disputed charge with no stage states nothing readable
      dispute({ disputed_reference: 'acct_1/ch_1' }),
      // no other subject carries either
      dispute({ dispute_stage: 'OPENED' }, 'CAPTURE'),
      dispute({ disputed_reference: 'acct_1/ch_1' }, 'CAPTURE'),
    ]) {
      expect(await code(() => read(bad))).toBe('WEBHOOK_PAYLOAD_INVALID');
    }
  });

  test('a fact about an object Fixora asked for that joins no record is HELD (second review M3)', async () => {
    const data = paymentWebhookData({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_unknown',
      amount: money(1n, 'USD'),
      occurredAt: AT,
    });
    const { fact } = await readPaymentWebhook(
      empty,
      await verifiedPaymentWebhook('evt_2', data),
      'acme',
    );
    expect(fact.ask).toEqual({ kind: 'HELD' });
    expect(fact.needsConfirmation).toBe(false);
  });

  test('a confirmed payload without the amount is ambiguous: an UNKNOWN fact, not a refusal', async () => {
    const data = paymentWebhookData({
      subject: 'PAYOUT_PAID',
      outcome: 'CONFIRMED',
      providerReference: 'po_1',
      occurredAt: AT,
    });
    const { fact } = await readPaymentWebhook(
      empty,
      await verifiedPaymentWebhook('evt_3', data),
      'acme',
    );
    expect(fact.outcome).toBe('UNKNOWN');
    expect(fact.occurredAt).toEqual(AT);
  });

  test('a hand-built event is refused: only what the verifier produced is read (review C2)', async () => {
    const data = paymentWebhookData({ subject: 'DISPUTE', outcome: 'DECLINED', occurredAt: AT });
    expect(
      await code(() =>
        readPaymentWebhook(empty, { eventId: 'evt_4', eventType: 'x', payload: data }, 'acme'),
      ),
    ).toBe('TypeError');
    const verified = await verifiedPaymentWebhook('evt_4', data);
    expect(await code(() => readPaymentWebhook(empty, { ...verified }, 'acme'))).toBe('TypeError');
    expect(await code(() => readPaymentWebhook(empty, verified, 'Acme'))).toBe('TypeError');
    // review m6: a verified event is read once
    await readPaymentWebhook(empty, verified, 'acme');
    expect(await code(() => readPaymentWebhook(empty, verified, 'acme'))).toBe('TypeError');
  });

  test('a malformed payload is WEBHOOK_PAYLOAD_INVALID', async () => {
    const good = paymentWebhookData({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      amount: money(1n, 'USD'),
      occurredAt: AT,
    });
    for (const payload of [
      null,
      [],
      { ...good, subject: 'CHARGE' },
      { ...good, outcome: 'SUCCEEDED' },
      { ...good, outcome: 'UNKNOWN' },
      { ...good, amount: 1 },
      { ...good, amount: { amount_minor: 1.5, currency: 'USD' } },
      { ...good, amount: { amount_minor: 1, currency: 'EUR' } },
      { ...good, occurred_at: 'yesterday' },
      { ...good, occurred_at: null },
      { ...good, provider_reference: 'has space' },
      { ...good, operation_id: 'not-a-uuid' },
    ]) {
      const verified = await verifiedPaymentWebhook('evt_5', payload);
      expect(await code(() => readPaymentWebhook(empty, verified, 'acme'))).toBe(
        'WEBHOOK_PAYLOAD_INVALID',
      );
    }
  });
});

describe('heldOperationIdOf (FIX-COM-004 Part 2, plan P2-D3)', () => {
  const capture = (operationId: string | null) =>
    paymentWebhookData({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_held',
      amount: money(1n, 'USD'),
      occurredAt: AT,
      operationId,
    });

  test('a held fact answers the operation id the provider echoed', async () => {
    const echoed = '00000000-0000-4000-8000-00000000a1b2';
    const { fact } = await readPaymentWebhook(
      empty,
      await verifiedPaymentWebhook('evt_h1', capture(echoed)),
      'acme',
    );
    expect(fact.ask).toEqual({ kind: 'HELD' });
    expect(heldOperationIdOf(fact)).toBe(echoed);
  });

  test('a held fact without an echoed id, and a dispute, answer null', async () => {
    const { fact } = await readPaymentWebhook(
      empty,
      await verifiedPaymentWebhook('evt_h2', capture(null)),
      'acme',
    );
    expect(heldOperationIdOf(fact)).toBeNull();
    const dispute = await readPaymentWebhook(
      empty,
      await verifiedPaymentWebhook(
        'evt_h3',
        paymentWebhookData({
          subject: 'DISPUTE',
          outcome: 'CONFIRMED',
          amount: money(1n, 'USD'),
          occurredAt: AT,
        }),
      ),
      'acme',
    );
    expect(heldOperationIdOf(dispute.fact)).toBeNull();
  });

  test('an object that is not a minted fact is refused', () => {
    expect(() => heldOperationIdOf({ ask: { kind: 'HELD' } } as never)).toThrow(TypeError);
  });
});

describe('a webhook amount of zero or below (FIX-COM-004 Part 2 review MINOR-1, re-review MINOR-C)', () => {
  const read = async (eventId: string, minor: bigint, outcome: 'CONFIRMED' | 'DECLINED') =>
    (
      await readPaymentWebhook(
        empty,
        await verifiedPaymentWebhook(
          eventId,
          paymentWebhookData({
            subject: 'AUTHORIZATION',
            outcome,
            providerReference: 'pi_zero',
            amount: money(minor, 'USD'),
            occurredAt: AT,
          }),
        ),
        'acme',
      )
    ).fact;

  test('a confirmation is an UNKNOWN fact with no amount, never a refusal retried forever', async () => {
    for (const minor of [0n, -5n]) {
      const fact = await read(`evt_zero_c_${String(minor)}`, minor, 'CONFIRMED');
      expect(fact.outcome).toBe('UNKNOWN');
      expect(fact.amount).toBeNull();
      expect(fact.occurredAt).toEqual(AT);
    }
  });

  test('a decline stays a decline with its amount dropped (providers report declines with zero)', async () => {
    for (const minor of [0n, -5n]) {
      const fact = await read(`evt_zero_d_${String(minor)}`, minor, 'DECLINED');
      expect(fact.outcome).toBe('DECLINED');
      expect(fact.amount).toBeNull();
    }
  });
});
