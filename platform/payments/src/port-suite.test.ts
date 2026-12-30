import { PROVIDER_ERRORS } from '@fixora/platform-adapters';
import { describe, expect, test } from 'vitest';

import { type MoneyCallStatus, type PaymentGateway, isMutatingOperation } from './ports.js';
import {
  type PortMethod,
  type PortOutcome,
  type PortSuiteHost,
  type PortUnderTest,
  PORT_SUITE_AMOUNTS,
  PORT_SUITE_OPERATION_ID,
  PORT_SUITE_OTHER_AMOUNT,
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
  const other = outcome === 'OTHER_AMOUNT';
  const status = other ? 'SUCCEEDED' : (outcome as MoneyCallStatus);
  const shown = (amount: unknown) => ({
    status,
    providerReference: references[ACTED[method] ?? 'capture'],
    amount: status === 'SUCCEEDED' ? (other ? PORT_SUITE_OTHER_AMOUNT : amount) : null,
    occurredAt,
  });
  const listed = (reference: string) =>
    [reference, `${reference}_second`]
      .slice(0, { NOT_FOUND: 0, FOUND: 1 }[outcome as string] ?? 2)
      .map((one) => ({ reference: one, occurredAt }));
  switch (method) {
    case 'listDisputes':
      return {
        complete: true,
        disputes: listed(references.dispute).map(({ reference }, n) => ({
          providerReference: reference,
          standing: n === 0 ? 'WON' : 'OPEN',
          amount: PORT_SUITE_AMOUNTS.refund,
        })),
      };
    case 'listRefunds':
      return {
        complete: true,
        refunds: listed(references.refund).map(({ reference }, n) => ({
          providerReference: reference,
          status: n === 0 ? 'SUCCEEDED' : 'PENDING',
          amount: PORT_SUITE_AMOUNTS.refund,
        })),
      };
    case 'listPayouts':
      return {
        complete: true,
        payouts: listed(references.payout).map(({ reference }, n) => ({
          providerReference: reference,
          status: n === 0 ? 'SUCCEEDED' : 'PENDING',
          amount: PORT_SUITE_AMOUNTS.createPayout,
          occurredAt,
          operationId: n === 0 ? PORT_SUITE_OPERATION_ID : null,
        })),
      };
    case 'listHolds':
      return {
        complete: true,
        holds: listed(references.authorization).map(({ reference }, n) => ({
          providerReference: reference,
          operationId: null,
          gone: n === 0,
        })),
      };
    case 'findCustomerReferences':
      return listed(references.customer);
    case 'findPayees':
      return listed(references.payee);
    default:
      if (outcome === 'NOT_FOUND') return { found: false };
  }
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
    case 'createOnboardingAddress':
      return { url: 'https://provider.example/setup/1', expiresAt: occurredAt };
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

/** Which object each money method acts on or reads. */
const ACTED: Partial<Record<PortMethod, keyof typeof references>> = {
  authorize: 'authorization',
  adjustAuthorization: 'authorization',
  replaceAuthorization: 'replacement',
  capture: 'capture',
  refund: 'refund',
  getPaymentStatus: 'capture',
  createPayout: 'payout',
  getPayoutStatus: 'payout',
};

const references = {
  payee: 'acct_1',
  customer: 'cus_1',
  paymentMethod: 'pm_1',
  authorization: 'pi_1',
  replacement: 'pi_2',
  capture: 'ch_1',
  refund: 're_1',
  payout: 'po_1',
  dispute: 'dp_1',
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
    // the fake keeps the id of every input; a search's is what it looks for, not what it acts under
    sentOperationIds: () => (isMutatingOperation(method) ? fake.sentOperationIds(method) : []),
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

  const payoutsWith = (extra: object) => (ports: PortUnderTest) => ({
    ...ports,
    payouts: { ...ports.payouts, ...extra },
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
      'capture: OTHER_AMOUNT',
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

  test('a wrong amount told as the amount asked for, by a call or by a read', async () => {
    // a provider's side that repeats the ask instead of what the provider said
    const echoes = (ports: PortUnderTest): PortUnderTest => {
      const told = (amount: unknown, answer: unknown) => {
        const said = answer as { status?: unknown };
        return said.status === 'SUCCEEDED' ? { ...said, amount } : answer;
      };
      const wrap = (port: object, asked: Readonly<Record<string, unknown>>) =>
        Object.fromEntries(
          Object.entries(port).map(([name, method]) => [
            name,
            name in asked
              ? async (...args: unknown[]) =>
                  told(
                    asked[name],
                    await (method as (...a: unknown[]) => Promise<unknown>)(...args),
                  )
              : (method as unknown),
          ]),
        );
      const { capture, createPayout } = PORT_SUITE_AMOUNTS;
      return {
        ...ports,
        gateway: wrap(ports.gateway, {
          ...PORT_SUITE_AMOUNTS,
          getPaymentStatus: capture,
        }) as unknown as PortUnderTest['gateway'],
        payouts: wrap(ports.payouts, {
          createPayout,
          getPayoutStatus: createPayout,
        }) as unknown as PortUnderTest['payouts'],
      };
    };
    expect(await failing(echoes)).toEqual(
      [
        'authorize',
        'adjustAuthorization',
        'replaceAuthorization',
        'releaseAuthorization',
        'capture',
        'refund',
        'getPaymentStatus',
        'createPayout',
        'getPayoutStatus',
      ].map((method) => `${method}: OTHER_AMOUNT`),
    );
  });

  test('an answer or a read that names another object', async () => {
    const renamed = (port: object) =>
      Object.fromEntries(
        Object.entries(port).map(([name, method]) => [
          name,
          name in ACTED
            ? async (...args: unknown[]) => {
                const said = await (method as (...a: unknown[]) => Promise<unknown>)(...args);
                return said !== null && typeof said === 'object' && 'providerReference' in said
                  ? { ...said, providerReference: 'another_1' }
                  : said;
              }
            : (method as unknown),
        ]),
      );
    const failed = await failing((ports) => ({
      ...ports,
      gateway: renamed(ports.gateway) as unknown as PortUnderTest['gateway'],
      payouts: renamed(ports.payouts) as unknown as PortUnderTest['payouts'],
    }));
    expect([...failed].sort()).toEqual(
      Object.keys(ACTED)
        .flatMap((method) =>
          ['SUCCEEDED', 'PENDING', 'DECLINED', 'OTHER_AMOUNT'].map((one) => `${method}: ${one}`),
        )
        .sort(),
    );
  });

  test('a list of disputes that leaves an open one out, or shows it as won', async () => {
    const won = {
      providerReference: references.dispute,
      standing: 'WON',
      amount: PORT_SUITE_AMOUNTS.refund,
    };
    const answers = (...disputes: unknown[]) =>
      gatewayWith({ listDisputes: () => Promise.resolve({ complete: true, disputes }) });
    expect(await failing(answers(won))).toContain('listDisputes: SEVERAL');
    expect(await failing(answers(won, { ...won, providerReference: 'dp_2' }))).toContain(
      'listDisputes: SEVERAL',
    );
  });

  test('a list of refunds that leaves a pending one out, or shows it as declined', async () => {
    const amount = PORT_SUITE_AMOUNTS.refund;
    const paid = { providerReference: references.refund, status: 'SUCCEEDED', amount };
    const answers = (...refunds: unknown[]) =>
      gatewayWith({ listRefunds: () => Promise.resolve({ complete: true, refunds }) });
    expect(await failing(answers(paid))).toContain('listRefunds: SEVERAL');
    expect(
      await failing(answers(paid, { ...paid, providerReference: 're_2', status: 'DECLINED' })),
    ).toContain('listRefunds: SEVERAL');
  });

  test('a list of payouts that leaves a pending one out, or does not say whose request a payout names', async () => {
    const paid = {
      providerReference: references.payout,
      status: 'SUCCEEDED',
      amount: PORT_SUITE_AMOUNTS.createPayout,
      occurredAt,
      operationId: PORT_SUITE_OPERATION_ID,
    };
    const answers = (...payouts: unknown[]) =>
      payoutsWith({ listPayouts: () => Promise.resolve({ complete: true, payouts }) });
    expect(await failing(answers(paid))).toContain('listPayouts: SEVERAL');
    expect(await failing(answers({ ...paid, operationId: null }))).toContain('listPayouts: FOUND');
  });

  test('a list of holds that leaves a standing one out, or shows it as gone', async () => {
    const gone = { providerReference: references.authorization, operationId: null, gone: true };
    const answers = (...holds: unknown[]) =>
      gatewayWith({ listHolds: () => Promise.resolve({ complete: true, holds }) });
    expect(await failing(answers(gone))).toContain('listHolds: SEVERAL');
    expect(await failing(answers(gone, { ...gone, providerReference: 'pi_2' }))).toContain(
      'listHolds: SEVERAL',
    );
  });

  test('refunds in another order pass; the statuses of two refunds exchanged do not', async () => {
    const amount = PORT_SUITE_AMOUNTS.refund;
    const list = (first: string, second: string) =>
      gatewayWith({
        listRefunds: () =>
          Promise.resolve({
            complete: true,
            refunds: [
              { providerReference: 're_2', status: second, amount },
              { providerReference: references.refund, status: first, amount },
            ],
          }),
      });
    expect(await failing(list('SUCCEEDED', 'PENDING'))).not.toContain('listRefunds: SEVERAL');
    expect(await failing(list('PENDING', 'SUCCEEDED'))).toContain('listRefunds: SEVERAL');
  });

  test('a search that names one of two records, or a record of another call', async () => {
    const answers = (records: unknown) =>
      gatewayWith({ findCustomerReferences: () => Promise.resolve(records) });
    const one = { reference: references.customer, occurredAt };
    expect(await failing(answers([one]))).toContain('findCustomerReferences: SEVERAL');
    expect(await failing(answers([one]))).toContain('findCustomerReferences: NOT_FOUND');
    expect(await failing(answers([{ ...one, reference: 'cus_other' }]))).toContain(
      'findCustomerReferences: FOUND',
    );
  });
});
