import { PROVIDER_ERRORS } from '@fixora/platform-adapters';
import { describe, expect, test } from 'vitest';

import type { MoneyCallStatus, PaymentGateway } from './ports.js';
import {
  type PortMethod,
  type PortOutcome,
  type PortSuiteHost,
  type PortUnderTest,
  PORT_SUITE_AMOUNTS,
  createScriptedPaymentProvider,
  paymentPortSuite,
  scriptedFailure,
  succeed,
} from './testing.js';

/**
 * The scripted fake against the shared port suite (FIX-COM-006 box 4, box 2). The Stripe adapter runs
 * the same suite in `platform/payments-stripe/src/port-suite.test.ts`.
 */
const occurredAt = new Date('2026-12-01T12:00:00.000Z');

function answerOf(method: PortMethod, outcome: PortOutcome): unknown {
  const status = outcome as MoneyCallStatus;
  const shown = (amount: unknown) => ({
    status,
    providerReference: 'ref_1',
    amount: status === 'SUCCEEDED' ? amount : null,
    occurredAt,
  });
  if (outcome === 'NOT_FOUND') return { found: false };
  switch (method) {
    case 'createCustomerReference':
      return { customerReference: 'cus_1', occurredAt };
    case 'createPaymentEntry':
      return {
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: 'entry_1',
        clientToken: 'token_1',
        accountReference: null,
        expiresAt: occurredAt,
      };
    case 'onboardPayee':
      return { payeeReference: 'acct_1', onboarding: null, occurredAt };
    case 'releaseAuthorization':
      return outcome === 'ALREADY_ENDED'
        ? {
            status: 'SUCCEEDED',
            providerReference: 'pi_1',
            amount: PORT_SUITE_AMOUNTS.releaseAuthorization,
            occurredAt,
            holdAlreadyEnded: true,
          }
        : { ...shown(PORT_SUITE_AMOUNTS.releaseAuthorization), providerReference: 'pi_1' };
    case 'getPayeeStatus':
      return { status: outcome, occurredAt };
    case 'getPaymentStatus':
      return { found: true, subject: 'CAPTURE', ...shown(PORT_SUITE_AMOUNTS.capture) };
    case 'getPayoutStatus':
      return { found: true, subject: 'PAYOUT_PAID', ...shown(PORT_SUITE_AMOUNTS.createPayout) };
    default:
      return shown(PORT_SUITE_AMOUNTS[method]);
  }
}

const references = {
  payee: 'acct_1',
  customer: 'cus_1',
  paymentMethod: 'pm_1',
  authorization: 'pi_1',
  capture: 'ch_1',
  payout: 'po_1',
};

function prepare(method: PortMethod, outcome: PortOutcome): PortUnderTest {
  const fake = createScriptedPaymentProvider();
  const failure = PROVIDER_ERRORS.find(({ code }) => code === outcome);
  fake.scripts[method].script(
    failure === undefined ? succeed(answerOf(method, outcome)) : scriptedFailure(failure, method),
  );
  return {
    gateway: fake.gateway,
    payouts: fake.payouts,
    sentOperationIds: () => fake.sentOperationIds(method),
  };
}

describe('the scripted fake passes the shared port suite', () => {
  for (const { name, run } of paymentPortSuite({ references, prepare })) test(name, run);
});

describe('the suite finds what it is for', () => {
  /** The cases that fail when the fake is changed in one way. */
  async function failing(change: (ports: PortUnderTest) => PortUnderTest): Promise<string[]> {
    const host: PortSuiteHost = {
      references,
      prepare: (method, outcome) => change(prepare(method, outcome)),
    };
    const failed: string[] = [];
    for (const { name, run } of paymentPortSuite(host)) {
      await run().catch(() => failed.push(name));
    }
    return failed;
  }
  const gatewayWith = (extra: object) => (ports: PortUnderTest) => ({
    ...ports,
    gateway: { ...ports.gateway, ...extra },
  });

  test('nothing changed: nothing fails', async () => {
    expect(await failing((ports) => ports)).toEqual([]);
  });

  test('a port method with no case', async () => {
    expect(await failing(gatewayWith({ releaseSomething: () => Promise.resolve() }))).toEqual([
      'every method of both ports has its cases in this suite',
    ]);
  });

  test('a method the provider does not have', async () => {
    const without = (ports: PortUnderTest) => {
      const kept = Object.entries(ports.gateway).filter(([name]) => name !== 'refund');
      return { ...ports, gateway: Object.fromEntries(kept) as unknown as PaymentGateway };
    };
    expect(await failing(without)).toContain(
      'every method of both ports has its cases in this suite',
    );
  });

  test('a success with another amount, a failure told as a success, a call sent twice', async () => {
    const other = {
      status: 'SUCCEEDED',
      providerReference: 'ref_1',
      amount: PORT_SUITE_AMOUNTS.platformFee,
      occurredAt,
    };
    // every outcome of the charge is now "succeeded", with the wrong amount
    expect(await failing(gatewayWith({ capture: () => Promise.resolve(other) }))).toEqual([
      'capture: SUCCEEDED',
      'capture: PENDING',
      'capture: DECLINED',
      'capture: PROVIDER_UNAVAILABLE',
      'capture: PROVIDER_REJECTED',
      'capture: PROVIDER_OUTCOME_UNKNOWN',
      'capture: PROVIDER_INVALID_RESPONSE',
    ]);
    const twice = (ports: PortUnderTest) => ({
      ...ports,
      sentOperationIds: () => ports.sentOperationIds().flatMap((one) => [one, one]),
    });
    expect(await failing(twice)).toContain('refund: SUCCEEDED');
  });
});
