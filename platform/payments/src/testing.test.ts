import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_ERRORS,
  PROVIDER_UNAVAILABLE,
  isProviderFailure,
  providerOutcome,
} from '@fixora/platform-adapters';
import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { PAYMENT_GATEWAY_METHODS, PAYOUT_PROVIDER_METHODS } from './ports.js';
import {
  readBoundStatus,
  readCaptureProcessingFee,
  readHold,
  readChargeDisputes,
  readAccountPayouts,
  readChargeRefunds,
  readPayeeStatus,
} from './reads.js';
import {
  PAYMENT_PORT_METHODS,
  SCRIPTED_PROVIDER,
  createScriptedPaymentProvider,
  fail,
  scriptedFailure,
  succeed,
} from './testing.js';

/**
 * Acceptance criterion "the fake scripts every outcome, including PROVIDER_OUTCOME_UNKNOWN, for every
 * method" (FIX-COM-006 Part 1): each of the twelve port methods is scripted with a success and each
 * of the four provider failure codes, and returns or rejects exactly as scripted.
 */
const CONTEXT = { correlationId: 'test-correlation', cancellation: NEVER_CANCELLED };
const AT = new Date('2026-11-25T10:00:00.000Z');

describe('the scripted fake of both ports', () => {
  test('it carries every method of both ports and the scripted provider label', () => {
    const fake = createScriptedPaymentProvider();
    expect(PAYMENT_PORT_METHODS).toEqual([...PAYMENT_GATEWAY_METHODS, ...PAYOUT_PROVIDER_METHODS]);
    expect(PAYMENT_PORT_METHODS).toHaveLength(20);
    for (const method of PAYMENT_GATEWAY_METHODS)
      expect(typeof fake.gateway[method]).toBe('function');
    for (const method of PAYOUT_PROVIDER_METHODS)
      expect(typeof fake.payouts[method]).toBe('function');
    expect(fake.gateway.provider).toBe(SCRIPTED_PROVIDER);
    expect(fake.payouts.provider).toBe(SCRIPTED_PROVIDER);
    expect(Object.isFrozen(fake.gateway)).toBe(true);
  });

  for (const method of PAYMENT_PORT_METHODS) {
    test(`${method}: a success and each of the four provider failures, in script order`, async () => {
      const fake = createScriptedPaymentProvider();
      const value = { scripted: method };
      fake.scripts[method].script(
        succeed(value),
        ...PROVIDER_ERRORS.map((definition) => scriptedFailure(definition, method)),
      );
      const port = (PAYMENT_GATEWAY_METHODS as readonly string[]).includes(method)
        ? (fake.gateway as unknown as Record<string, (i: unknown, c: unknown) => Promise<unknown>>)
        : (fake.payouts as unknown as Record<string, (i: unknown, c: unknown) => Promise<unknown>>);
      const call = port[method];
      if (call === undefined) throw new Error('missing method');
      const input = { operationId: randomUUID() };
      await expect(call(input, CONTEXT)).resolves.toBe(value);
      for (const definition of PROVIDER_ERRORS) {
        const error: unknown = await call(input, CONTEXT).catch((e: unknown) => e);
        expect(isProviderFailure(error) && isAppError(error) && error.code).toBe(definition.code);
        // PROVIDER_OUTCOME_UNKNOWN is among them and reads as unknown, never success
        if (definition.code === 'PROVIDER_OUTCOME_UNKNOWN')
          expect(providerOutcome(error)).toBe('unknown');
      }
      expect(fake.scripts[method].callCount).toBe(5);
    });
  }

  test('an under-scripted call fails loudly; operation ids are recorded per method', () => {
    const fake = createScriptedPaymentProvider();
    expect(() => fake.gateway.capture({ operationId: 'x' } as never, CONTEXT)).toThrow(TypeError);
    expect(fake.sentOperationIds('capture')).toEqual(['x']);
    expect(fake.sentOperationIds('refund')).toEqual([]);
  });
});

describe('status reads through registered ports, bound to an operation (ADR-0019 PC-5; review C3)', () => {
  test('the query reaches the provider as given, with the subject; an answer about another subject is invalid', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: 'ch_1',
        amount: money(100n, 'USD'),
        occurredAt: AT,
      }),
      succeed({
        found: true,
        subject: 'AUTHORIZATION',
        status: 'SUCCEEDED',
        providerReference: 'pi_1',
        amount: money(100n, 'USD'),
        occurredAt: AT,
      }),
    );
    const id = randomUUID();
    const read = await readBoundStatus(fake.providers, 'CAPTURE', { operationId: id }, CONTEXT);
    expect(read).toMatchObject({ found: true, subject: 'CAPTURE' });
    expect(fake.sentInputs('getPaymentStatus')).toEqual([{ operationId: id, subject: 'CAPTURE' }]);
    const other = await readBoundStatus(
      fake.providers,
      'AUTHORIZATION_ADJUSTMENT',
      { operationId: id },
      CONTEXT,
    ).catch((e: unknown) => e);
    expect((other as { code?: string }).code).toBe('PROVIDER_INVALID_RESPONSE');
  });

  test("G-COM-002-6: a recorded capture's fee is read by its reference, or it is not known yet", async () => {
    const fake = createScriptedPaymentProvider();
    const found = {
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: 'acct_1/pi_1',
      amount: money(1_000n, 'USD'),
      occurredAt: AT,
    };
    const query = { providerReference: 'acct_1/pi_1' };
    fake.scripts.getPaymentStatus.script(
      succeed({ ...found, processingFee: money(59n, 'USD') }),
      // no fee yet; not found; still pending; another reference: each is "not known yet"
      succeed(found),
      succeed({ found: false }),
      succeed({ ...found, status: 'PENDING', amount: null }),
      succeed({ ...found, providerReference: 'acct_1/pi_2', processingFee: money(59n, 'USD') }),
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
    );
    expect(await readCaptureProcessingFee(fake.providers, query, CONTEXT)).toEqual({
      amount: money(1_000n, 'USD'),
      processingFee: money(59n, 'USD'),
    });
    expect(fake.sentInputs('getPaymentStatus')).toEqual([
      { subject: 'CAPTURE', providerReference: 'acct_1/pi_1' },
    ]);
    for (let i = 0; i < 4; i += 1) {
      expect(await readCaptureProcessingFee(fake.providers, query, CONTEXT)).toBeNull();
    }
    // a provider failure is the read's failure, never "no fee"
    const failed = await readCaptureProcessingFee(fake.providers, query, CONTEXT).catch(
      (e: unknown) => e,
    );
    expect(isProviderFailure(failed)).toBe(true);
    // refused before any call: no reference, or unregistered ports
    const before = fake.scripts.getPaymentStatus.callCount;
    await expect(
      readCaptureProcessingFee(fake.providers, {} as never, CONTEXT),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      readCaptureProcessingFee(
        { provider: 'x', gateway: fake.gateway, payouts: fake.payouts },
        query,
        CONTEXT,
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(before);
  });

  test('G-COM-006-1: a hold is read by its reference: until when it is kept, and that it ended', async () => {
    const fake = createScriptedPaymentProvider();
    const query = { providerReference: 'acct_1/pi_1' };
    const found = {
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: 'acct_1/pi_1',
      amount: money(1_000n, 'USD'),
      occurredAt: AT,
    };
    const cases = [
      [
        { found: false, holdStands: true, holdEndsAt: AT },
        { shown: 'HELD', endsAt: AT },
      ],
      [
        { found: false, holdStands: true },
        { shown: 'HELD', endsAt: null },
      ],
      [found, { shown: 'CHARGED' }],
      [{ ...found, status: 'DECLINED', amount: null }, { shown: 'ENDED' }],
      // neither that it stands nor that it ended
      [{ found: false }, { shown: 'NOT_SHOWN' }],
      [{ found: false, holdEndsAt: AT }, { shown: 'NOT_SHOWN' }],
      [{ ...found, status: 'PENDING', amount: null }, { shown: 'NOT_SHOWN' }],
      [
        { ...found, status: 'DECLINED', amount: null, providerReference: 'acct_1/pi_2' },
        { shown: 'NOT_SHOWN' },
      ],
    ] as const;
    for (const [answer, reading] of cases) {
      fake.scripts.getPaymentStatus.script(succeed(answer));
      expect(await readHold(fake.providers, query, CONTEXT)).toEqual(reading);
    }
    expect(fake.sentInputs('getPaymentStatus')[0]).toEqual({ subject: 'CAPTURE', ...query });
    fake.scripts.getPaymentStatus.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
      succeed({ found: false, holdStands: true, holdEndsAt: 'soon' }),
    );
    for (let i = 0; i < 2; i += 1) {
      const failed = await readHold(fake.providers, query, CONTEXT).catch((e: unknown) => e);
      expect(isProviderFailure(failed)).toBe(true);
    }
    const before = fake.scripts.getPaymentStatus.callCount;
    await expect(readHold(fake.providers, {} as never, CONTEXT)).rejects.toBeInstanceOf(TypeError);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(before);
  });

  test('a read is bound to an operation id or a reference; anything else is refused before any call', () => {
    const fake = createScriptedPaymentProvider();
    expect(() => readBoundStatus(fake.providers, 'CAPTURE', {} as never, CONTEXT)).toThrow(
      TypeError,
    );
    expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
  });

  test('a read failure is the provider failure; a stray throw is unknown; a bad answer is invalid', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.getPayoutStatus.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPayoutStatus'),
      fail(new Error('socket hang up')),
      succeed({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: 'ch_1',
        amount: null,
        occurredAt: AT,
      }),
    );
    const code = async () =>
      (
        (await readBoundStatus(
          fake.providers,
          'PAYOUT_PAID',
          { providerReference: 'po_1' },
          CONTEXT,
        ).catch((e: unknown) => e)) as { code?: string }
      ).code;
    expect(await code()).toBe('PROVIDER_UNAVAILABLE');
    expect(await code()).toBe('PROVIDER_OUTCOME_UNKNOWN');
    // a payout read may not report a payment subject
    expect(await code()).toBe('PROVIDER_INVALID_RESPONSE');
    fake.scripts.getPayeeStatus.script(succeed({ status: 'ACTIVE', occurredAt: AT }));
    expect(
      (await readPayeeStatus(fake.providers, { payeeReference: 'acct_1' }, CONTEXT)).status,
    ).toBe('ACTIVE');
  });

  test('G-COM-005-19: a list of payouts is taken only whole, well formed and with each payout once', async () => {
    const fake = createScriptedPaymentProvider();
    const query = { payeeReference: 'acct_1', notBefore: new Date('2026-12-01T12:00:00.000Z') };
    const paid = {
      providerReference: 'acct_1/po_1',
      status: 'SUCCEEDED',
      amount: money(500n, 'USD'),
      occurredAt: query.notBefore,
      operationId: null,
    };
    fake.scripts.listPayouts.script(
      succeed({ complete: true, payouts: [{ ...paid, extra: 'dropped' }] }),
      succeed({ complete: false, payouts: [paid] }),
    );
    expect(await readAccountPayouts(fake.providers, query, CONTEXT)).toEqual({
      complete: true,
      payouts: [paid],
    });
    expect(await readAccountPayouts(fake.providers, query, CONTEXT)).toEqual({ complete: false });
    expect(fake.sentInputs('listPayouts')).toEqual([query, query]);
    for (const answer of [
      {},
      { complete: true },
      { complete: 'yes', payouts: [paid] },
      { complete: true, payouts: [paid, paid] },
      { complete: true, payouts: [{ ...paid, status: 'paid' }] },
      { complete: true, payouts: [{ ...paid, amount: 500 }] },
      { complete: true, payouts: [{ ...paid, occurredAt: null }] },
      { complete: true, payouts: [{ ...paid, operationId: undefined }] },
      { complete: true, payouts: [{ ...paid, providerReference: null }] },
    ]) {
      fake.scripts.listPayouts.script(succeed(answer));
      await expect(readAccountPayouts(fake.providers, query, CONTEXT)).rejects.toMatchObject({
        code: 'PROVIDER_INVALID_RESPONSE',
      });
    }
    for (const wrong of [{}, { payeeReference: 'acct_1' }, { ...query, payeeReference: '' }]) {
      await expect(
        readAccountPayouts(fake.providers, wrong as never, CONTEXT),
      ).rejects.toBeInstanceOf(TypeError);
    }
  });

  test('G-COM-005-13: a list of refunds is taken only whole, well formed and with each refund once', async () => {
    const fake = createScriptedPaymentProvider();
    const query = { captureReference: 'acct_1/pi_1' };
    const paid = {
      providerReference: 'acct_1/re_1',
      status: 'SUCCEEDED',
      amount: money(500n, 'USD'),
    };
    fake.scripts.listRefunds.script(
      succeed({ complete: true, refunds: [{ ...paid, extra: 'dropped' }] }),
      succeed({ complete: false, refunds: [paid] }),
    );
    expect(await readChargeRefunds(fake.providers, query, CONTEXT)).toEqual({
      complete: true,
      refunds: [paid],
    });
    expect(await readChargeRefunds(fake.providers, query, CONTEXT)).toEqual({ complete: false });
    expect(fake.sentInputs('listRefunds')).toEqual([query, query]);
    for (const answer of [
      {},
      { complete: true },
      { complete: 'yes', refunds: [paid] },
      { complete: true, refunds: [paid, paid] },
      { complete: true, refunds: [{ ...paid, status: 'succeeded' }] },
      { complete: true, refunds: [{ ...paid, amount: null }] },
      { complete: true, refunds: [{ status: 'SUCCEEDED', amount: paid.amount }] },
    ]) {
      fake.scripts.listRefunds.script(succeed(answer));
      await expect(readChargeRefunds(fake.providers, query, CONTEXT)).rejects.toMatchObject({
        code: 'PROVIDER_INVALID_RESPONSE',
      });
    }
    // G-COM-005-41: the fee beside them is read whole or not at all, and its absence says nothing
    const fee = { taken: money(2100n, 'USD'), returned: money(300n, 'USD') };
    fake.scripts.listRefunds.script(
      succeed({ complete: true, refunds: [paid], platformFee: { ...fee, extra: 'dropped' } }),
      succeed({ complete: true, refunds: [paid], platformFee: null }),
    );
    expect(await readChargeRefunds(fake.providers, query, CONTEXT)).toEqual({
      complete: true,
      refunds: [paid],
      platformFee: fee,
    });
    expect(await readChargeRefunds(fake.providers, query, CONTEXT)).toEqual({
      complete: true,
      refunds: [paid],
    });
    for (const platformFee of [
      {},
      { taken: fee.taken },
      { ...fee, returned: money(2101n, 'USD') },
      { ...fee, returned: money(-1n, 'USD') },
      { ...fee, returned: 300 },
    ]) {
      fake.scripts.listRefunds.script(succeed({ complete: true, refunds: [paid], platformFee }));
      await expect(readChargeRefunds(fake.providers, query, CONTEXT)).rejects.toMatchObject({
        code: 'PROVIDER_INVALID_RESPONSE',
      });
    }
    fake.scripts.listRefunds.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listRefunds'));
    await expect(readChargeRefunds(fake.providers, query, CONTEXT)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
    await expect(readChargeRefunds(fake.providers, {} as never, CONTEXT)).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  test('G-COM-005-5: a list of disputes is taken only whole, well formed and with each dispute once', async () => {
    const fake = createScriptedPaymentProvider();
    const query = { disputedReference: 'acct_1/pi_1' };
    const amount = money(700n, 'USD');
    const won = { providerReference: 'acct_1/dp_1', standing: 'WON', amount };
    fake.scripts.listDisputes.script(
      succeed({ complete: true, disputes: [{ ...won, extra: 'dropped' }] }),
      succeed({ complete: false, disputes: [won] }),
    );
    expect(await readChargeDisputes(fake.providers, query, CONTEXT)).toEqual({
      complete: true,
      disputes: [won],
    });
    expect(await readChargeDisputes(fake.providers, query, CONTEXT)).toEqual({ complete: false });
    expect(fake.sentInputs('listDisputes')).toEqual([query, query]);
    for (const answer of [
      {},
      { complete: true },
      { complete: 'yes', disputes: [won] },
      { complete: true, disputes: [won, won] },
      { complete: true, disputes: [{ ...won, standing: 'won' }] },
      { complete: true, disputes: [{ standing: 'WON', amount }] },
      // how much is disputed is part of the answer: it says what the bank gave back
      { complete: true, disputes: [{ ...won, amount: undefined }] },
      { complete: true, disputes: [{ ...won, amount: 700 }] },
      { complete: true, disputes: [{ ...won, amount: money(0n, 'USD') }] },
    ]) {
      fake.scripts.listDisputes.script(succeed(answer));
      await expect(readChargeDisputes(fake.providers, query, CONTEXT)).rejects.toMatchObject({
        code: 'PROVIDER_INVALID_RESPONSE',
      });
    }
    fake.scripts.listDisputes.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listDisputes'));
    await expect(readChargeDisputes(fake.providers, query, CONTEXT)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
    await expect(readChargeDisputes(fake.providers, {} as never, CONTEXT)).rejects.toBeInstanceOf(
      TypeError,
    );
  });
});
