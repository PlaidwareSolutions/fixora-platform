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
import { isPaymentProviderFact } from './facts.js';
import {
  paymentFactFromRead,
  readPayeeStatus,
  readPaymentStatus,
  readPayoutStatus,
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
 * method" (FIX-COM-006 Part 1): each of the eleven port methods is scripted with a success and each
 * of the four provider failure codes, and returns or rejects exactly as scripted.
 */
const CONTEXT = { correlationId: 'test-correlation', cancellation: NEVER_CANCELLED };
const AT = new Date('2026-11-25T10:00:00.000Z');

describe('the scripted fake of both ports', () => {
  test('it carries every method of both ports and the scripted provider label', () => {
    const fake = createScriptedPaymentProvider();
    expect(PAYMENT_PORT_METHODS).toEqual([...PAYMENT_GATEWAY_METHODS, ...PAYOUT_PROVIDER_METHODS]);
    expect(PAYMENT_PORT_METHODS).toHaveLength(11);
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

describe('status reads through the port (ADR-0019 PC-5)', () => {
  test('a found success becomes a read fact; nothing found or pending is no fact', async () => {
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
      succeed({ found: false }),
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'PENDING',
        providerReference: 're_1',
        amount: null,
        occurredAt: AT,
      }),
    );
    const read = await readPaymentStatus(
      fake.gateway,
      { subject: 'CAPTURE', providerReference: 'ch_1' },
      CONTEXT,
    );
    const fact = paymentFactFromRead(read);
    expect(isPaymentProviderFact(fact)).toBe(true);
    expect(fact).toMatchObject({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      origin: { kind: 'PROVIDER_READ', operationId: null },
    });
    expect(
      paymentFactFromRead(
        await readPaymentStatus(
          fake.gateway,
          { subject: 'CAPTURE', operationId: randomUUID() },
          CONTEXT,
        ),
      ),
    ).toBeNull();
    expect(
      paymentFactFromRead(
        await readPaymentStatus(
          fake.gateway,
          { subject: 'REFUND', providerReference: 're_1' },
          CONTEXT,
        ),
      ),
    ).toBeNull();
    expect(() => paymentFactFromRead({ provider: 'scripted', answer: { found: false } })).toThrow(
      TypeError,
    );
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
        (await readPayoutStatus(fake.payouts, { providerReference: 'po_1' }, CONTEXT).catch(
          (e: unknown) => e,
        )) as { code?: string }
      ).code;
    expect(await code()).toBe('PROVIDER_UNAVAILABLE');
    expect(await code()).toBe('PROVIDER_OUTCOME_UNKNOWN');
    // a payout read may not report a payment subject
    expect(await code()).toBe('PROVIDER_INVALID_RESPONSE');
    fake.scripts.getPayeeStatus.script(succeed({ status: 'ACTIVE', occurredAt: AT }));
    expect(
      (await readPayeeStatus(fake.payouts, { payeeReference: 'acct_1' }, CONTEXT)).status,
    ).toBe('ACTIVE');
  });
});
