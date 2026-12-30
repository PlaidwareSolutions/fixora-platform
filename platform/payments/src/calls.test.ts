import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_UNAVAILABLE,
  type Database,
  type Transaction,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { ErrorDefinition } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  COMPLETION_ATTEMPTS,
  type PaymentCallRequest,
  callPaymentProvider,
  claimPaymentCall,
  completePaymentCall,
  dispatchPaymentCall,
  paymentCallFingerprint,
  resolvePaymentCall,
} from './calls.js';
import { registerPaymentProviders } from './providers.js';
import {
  observeProviderFact,
  readChargeDisputes,
  readChargeRefunds,
  readPayeeStatus,
} from './reads.js';
import { type CaptureInput, MUTATING_OPERATIONS, type MutatingOperation } from './ports.js';
import { COMPLETE_CALL_SQL, INSERT_CLAIM_SQL, LOCK_CALL_SQL, READ_CALL_SQL } from './sql.js';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  fail,
  scriptedFailure,
  succeed,
} from './testing.js';

/**
 * FIX-COM-006 plan D-4 and D-5 (ADR-0019 PC-3, PC-4) without a database: every mutating method is
 * dispatched through a claim and each provider outcome is classified. The record's statements are
 * proven against PostgreSQL in `calls.integration.test.ts`; here a stub transaction answers the two
 * statements a new claim sends.
 */
const AT = new Date('2026-11-25T10:00:00.000Z');
const USD = (minor: bigint) => money(minor, 'USD');
const CONTEXT = { correlationId: 'test-correlation', cancellation: NEVER_CANCELLED };

function stubTransaction(): Transaction {
  let inserted: readonly unknown[] = [];
  return {
    query: (sql: string, params: readonly unknown[] = []) => {
      if (sql === INSERT_CLAIM_SQL) {
        inserted = params;
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (sql === LOCK_CALL_SQL) {
        return Promise.resolve({
          rows: [
            {
              operation_id: inserted[0],
              operation: inserted[1],
              provider: inserted[2],
              request_fingerprint: inserted[3],
              state: 'IN_FLIGHT',
              attempt: 1,
              failure_code: null,
              provider_reference: null,
              provider_occurred_at: null,
              settled_by: null,
              settled_event_source: null,
              settled_event_id: null,
              lease_lapsed: false,
            },
          ],
          rowCount: 1,
        });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  } as unknown as Transaction;
}

function request(operation: MutatingOperation): PaymentCallRequest {
  const operationId = randomUUID();
  switch (operation) {
    case 'createCustomerReference':
      return {
        operation,
        input: { operationId, customerId: randomUUID(), payeeReference: 'acct_1' },
      };
    case 'createPaymentEntry':
      return { operation, input: { operationId, customerReference: 'cus_1', currency: 'USD' } };
    case 'authorize':
      return {
        operation,
        input: {
          operationId,
          customerReference: 'cus_1',
          paymentMethodReference: 'pm_1',
          amount: USD(100n),
        },
      };
    case 'adjustAuthorization':
      return {
        operation,
        input: { operationId, authorizationReference: 'pi_1', amount: USD(150n) },
      };
    case 'replaceAuthorization':
      return {
        operation,
        input: {
          operationId,
          replacedAuthorizationReference: 'pi_1',
          customerReference: 'cus_1',
          amount: USD(150n),
        },
      };
    case 'releaseAuthorization':
      return {
        operation,
        input: { operationId, authorizationReference: 'pi_1', amount: USD(150n) },
      };
    case 'capture':
      return {
        operation,
        input: {
          operationId,
          authorizationReference: 'pi_1',
          amount: USD(150n),
          platformFee: USD(22n),
        },
      };
    case 'refund':
      return { operation, input: { operationId, captureReference: 'ch_1', amount: USD(50n) } };
    case 'onboardPayee':
      return { operation, input: { operationId, payeeOrganizationId: randomUUID() } };
    case 'createPayout':
      return { operation, input: { operationId, payeeReference: 'acct_1', amount: USD(90n) } };
  }
}

function goodAnswer(operation: MutatingOperation): unknown {
  switch (operation) {
    case 'createCustomerReference':
      return { customerReference: 'cus_1', occurredAt: AT };
    case 'createPaymentEntry':
      return {
        kind: 'PROVIDER_HOSTED_PAGE',
        entryReference: 'cs_1',
        url: 'https://pay.provider.example/1',
        expiresAt: AT,
      };
    case 'onboardPayee':
      return { payeeReference: 'acct_1', onboarding: null, occurredAt: AT };
    case 'releaseAuthorization':
      // the hold the request names: an answer about another hold is refused
      return { status: 'SUCCEEDED', providerReference: 'pi_1', amount: USD(150n), occurredAt: AT };
    default:
      return { status: 'SUCCEEDED', providerReference: 'ref_1', amount: USD(100n), occurredAt: AT };
  }
}

async function claimed(fake: ScriptedPaymentProvider, operation: MutatingOperation) {
  const outcome = await claimPaymentCall(stubTransaction(), {
    provider: fake.gateway.provider,
    call: request(operation),
  });
  if (outcome.kind !== 'DISPATCH') throw new Error('expected a new claim');
  return outcome.claim;
}

const FAILURES: readonly [ErrorDefinition, string][] = [
  [PROVIDER_UNAVAILABLE, 'PROVIDER_UNAVAILABLE'],
  [PROVIDER_REJECTED, 'PROVIDER_REJECTED'],
  [PROVIDER_OUTCOME_UNKNOWN, 'PROVIDER_OUTCOME_UNKNOWN'],
  [PROVIDER_INVALID_RESPONSE, 'PROVIDER_INVALID_RESPONSE'],
];

describe('dispatch classifies every outcome of every mutating method (PC-4)', () => {
  for (const operation of MUTATING_OPERATIONS) {
    test(`${operation}: an answer, the four failure codes, a stray throw and a malformed answer`, async () => {
      const fake = createScriptedPaymentProvider();
      fake.scripts[operation].script(
        succeed(goodAnswer(operation)),
        ...FAILURES.map(([definition]) => scriptedFailure(definition, operation)),
        fail(new TypeError('adapter defect after sending')),
        succeed({ status: 'SUCCEEDED' }),
      );
      const first = await dispatchPaymentCall(
        fake.providers,
        await claimed(fake, operation),
        CONTEXT,
      );
      expect(first.kind).toBe('ANSWER');
      for (const [, code] of FAILURES) {
        const next = await dispatchPaymentCall(
          fake.providers,
          await claimed(fake, operation),
          CONTEXT,
        );
        expect(next).toMatchObject({ kind: 'FAILURE', code });
      }
      // a throw that is not a provider failure may have followed the send: unknown, never not-applied
      const stray = await dispatchPaymentCall(
        fake.providers,
        await claimed(fake, operation),
        CONTEXT,
      );
      expect(stray).toMatchObject({ kind: 'FAILURE', code: 'PROVIDER_OUTCOME_UNKNOWN' });
      const malformed = await dispatchPaymentCall(
        fake.providers,
        await claimed(fake, operation),
        CONTEXT,
      );
      expect(malformed).toMatchObject({ kind: 'FAILURE', code: 'PROVIDER_INVALID_RESPONSE' });
      expect(fake.scripts[operation].remaining).toBe(0);
      // the operation id reached the provider as sent: its idempotency key (PC-1)
      expect(fake.sentOperationIds(operation)).toHaveLength(7);
    });
  }
});

describe('a claim is the only way to dispatch, once', () => {
  test('a hand-built claim, a second dispatch of one claim and another provider are refused', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(succeed(goodAnswer('capture')));
    const claim = await claimed(fake, 'capture');
    await expect(dispatchPaymentCall(fake.providers, { ...claim }, CONTEXT)).rejects.toThrow(
      TypeError,
    );
    const other = createScriptedPaymentProvider({ provider: 'other' });
    await expect(dispatchPaymentCall(other.providers, claim, CONTEXT)).rejects.toThrow(TypeError);
    await dispatchPaymentCall(fake.providers, claim, CONTEXT);
    await expect(dispatchPaymentCall(fake.providers, claim, CONTEXT)).rejects.toThrow(TypeError);
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('a cancellation signalled before dispatch sends nothing and is not applied', async () => {
    const fake = createScriptedPaymentProvider();
    const claim = await claimed(fake, 'authorize');
    const outcome = await dispatchPaymentCall(fake.providers, claim, {
      correlationId: 'c',
      cancellation: { aborted: true },
    });
    expect(outcome).toMatchObject({ kind: 'FAILURE', code: 'PROVIDER_UNAVAILABLE' });
    expect(fake.scripts.authorize.callCount).toBe(0);
  });

  test('completion takes only a dispatched call this module returned', async () => {
    await expect(
      completePaymentCall(stubTransaction(), {
        kind: 'FAILURE',
        code: 'PROVIDER_UNAVAILABLE',
      } as never),
    ).rejects.toThrow(TypeError);
  });
});

describe('claim input', () => {
  test('a malformed request is a TypeError before any statement', async () => {
    const tx = stubTransaction();
    const bad: unknown[] = [
      { provider: 'Scripted', call: request('capture') },
      { provider: 'scripted', call: { operation: 'getPaymentStatus', input: {} } },
      {
        provider: 'scripted',
        call: { operation: 'capture', input: { operationId: 'not-a-uuid' } },
      },
      {
        provider: 'scripted',
        call: {
          operation: 'capture',
          input: { operationId: randomUUID(), authorizationReference: 'pi_1', amount: 100 },
        },
      },
      {
        provider: 'scripted',
        call: {
          operation: 'refund',
          input: { operationId: randomUUID(), captureReference: 'ch_1', amount: USD(0n) },
        },
      },
      // FIX-COM-006 P2-D3 (ADR-0021 SC-3 item 3): a capture names its platform fee, within its amount
      ...[undefined, null, 22, USD(-1n), USD(151n)].map((platformFee) => ({
        provider: 'scripted',
        call: {
          operation: 'capture',
          input: {
            operationId: randomUUID(),
            authorizationReference: 'pi_1',
            amount: USD(150n),
            ...(platformFee === undefined ? {} : { platformFee }),
          },
        },
      })),
      // G-COM-002-1 (ADR-0021 SC-3 item 1): a customer is created on a named payee's account
      ...[undefined, '', 'acct 1'].map((payeeReference) => ({
        provider: 'scripted',
        call: {
          operation: 'createCustomerReference',
          input: { operationId: randomUUID(), customerId: randomUUID(), payeeReference },
        },
      })),
    ];
    for (const input of bad)
      await expect(claimPaymentCall(tx, input as never)).rejects.toThrow(TypeError);
    await expect(
      claimPaymentCall({} as never, { provider: 'scripted', call: request('capture') }),
    ).rejects.toThrow(TypeError);
  });

  test('the fingerprint covers the provider, the operation and every input field', () => {
    const call = request('capture');
    const same = paymentCallFingerprint('scripted', call);
    expect(paymentCallFingerprint('scripted', { ...call })).toBe(same);
    expect(paymentCallFingerprint('other', call)).not.toBe(same);
    expect(
      paymentCallFingerprint('scripted', {
        operation: 'capture',
        input: {
          ...(call.input as CaptureInput),
          amount: USD(151n),
        },
      }),
    ).not.toBe(same);
    // FIX-COM-006 P2-D3: the platform fee is part of what a repeated claim must match
    expect(
      paymentCallFingerprint('scripted', {
        operation: 'capture',
        input: { ...(call.input as CaptureInput), platformFee: USD(23n) },
      }),
    ).not.toBe(same);
    expect(same).toMatch(/^[0-9a-f]{64}$/);
    // review minor: a property whose value is undefined is left out, as JSON leaves it out
    expect(
      paymentCallFingerprint('scripted', {
        ...call,
        input: { ...call.input, note: undefined },
      } as unknown as PaymentCallRequest),
    ).toBe(same);
  });
});

describe('only registered providers are ever called (review C2)', () => {
  test('an arbitrary object shaped like a provider yields no call, no read and no fact', async () => {
    const shaped = {
      provider: 'scripted',
      getPaymentStatus: () => Promise.resolve({ found: true }),
      getPayoutStatus: () => Promise.resolve({ found: true }),
      getPayeeStatus: () => Promise.resolve({ status: 'ACTIVE', occurredAt: AT }),
      listDisputes: () => Promise.resolve({ complete: true, disputes: [] }),
      listRefunds: () => Promise.resolve({ complete: true, refunds: [] }),
      listHolds: () => Promise.resolve({ complete: true, holds: [] }),
    };
    const database = { transaction: () => Promise.reject(new Error('no statement')) } as never;
    const pair = { provider: 'scripted', gateway: shaped, payouts: shaped } as never;
    await expect(callPaymentProvider(database, pair, request('capture'), CONTEXT)).rejects.toThrow(
      TypeError,
    );
    await expect(resolvePaymentCall(database, pair, randomUUID(), CONTEXT)).rejects.toThrow(
      TypeError,
    );
    await expect(
      observeProviderFact(
        database,
        pair,
        { subject: 'DISPUTE', providerReference: 'dp_1' },
        CONTEXT,
      ),
    ).rejects.toThrow(TypeError);
    await expect(readPayeeStatus(pair, { payeeReference: 'acct_1' }, CONTEXT)).rejects.toThrow(
      TypeError,
    );
    await expect(readChargeRefunds(pair, { captureReference: 'pi_1' }, CONTEXT)).rejects.toThrow(
      TypeError,
    );
    await expect(readChargeDisputes(pair, { disputedReference: 'pi_1' }, CONTEXT)).rejects.toThrow(
      TypeError,
    );
    // a copy of registered providers is not registered
    const fake = createScriptedPaymentProvider();
    const claim = await claimed(fake, 'capture');
    await expect(dispatchPaymentCall({ ...fake.providers }, claim, CONTEXT)).rejects.toThrow(
      TypeError,
    );
    expect(() => registerPaymentProviders({ gateway: shaped, payouts: shaped } as never)).toThrow(
      TypeError,
    );
  });
});

describe('the orchestrator (second review m2, m4)', () => {
  /** A database whose transactions run a stub; the completion fails `failures` times first. */
  function flakyDatabase(failures: number) {
    let inserted: readonly unknown[] = [];
    let completions = 0;
    const row = (state: string) => ({
      operation_id: inserted[0],
      operation: inserted[1],
      provider: inserted[2],
      request_fingerprint: inserted[3],
      state,
      attempt: 1,
      failure_code: null,
      provider_reference: state === 'SUCCEEDED' ? 'cus_1' : null,
      provider_occurred_at: state === 'SUCCEEDED' ? AT : null,
      settled_by: state === 'SUCCEEDED' ? 'ANSWER' : null,
      settled_event_source: null,
      settled_event_id: null,
      lease_lapsed: false,
    });
    const tx = {
      query: (sql: string, params: readonly unknown[] = []) => {
        if (sql === INSERT_CLAIM_SQL) {
          inserted = params;
          return Promise.resolve({ rows: [], rowCount: 1 });
        }
        if (sql === LOCK_CALL_SQL)
          return Promise.resolve({ rows: [row('IN_FLIGHT')], rowCount: 1 });
        if (sql === READ_CALL_SQL)
          return Promise.resolve({ rows: [row('SUCCEEDED')], rowCount: 1 });
        return Promise.resolve({ rows: [], rowCount: 1 });
      },
    } as unknown as Transaction;
    let calls = 0;
    const database = {
      transaction: <T>(fn: (t: Transaction) => Promise<T>): Promise<T> => {
        calls += 1;
        if (calls > 1) {
          completions += 1;
          if (completions <= failures) {
            return Promise.reject(
              new AppError(DATABASE_UNAVAILABLE, { cause: new Error('connection reset') }),
            );
          }
        }
        return fn(tx);
      },
    } as unknown as Database;
    return { database, completions: () => completions, transactions: () => calls, tx };
  }

  test('the idempotent completion is retried up to COMPLETION_ATTEMPTS times in-process', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.createCustomerReference.script(
      succeed({ customerReference: 'cus_1', occurredAt: AT }),
      succeed({ customerReference: 'cus_1', occurredAt: AT }),
    );
    const ok = flakyDatabase(COMPLETION_ATTEMPTS - 1);
    const done = await callPaymentProvider(
      ok.database,
      fake.providers,
      request('createCustomerReference'),
      CONTEXT,
    );
    expect(done).toMatchObject({ kind: 'RESULT', result: { status: 'SUCCEEDED' } });
    expect(ok.completions()).toBe(COMPLETION_ATTEMPTS);
    const gone = flakyDatabase(COMPLETION_ATTEMPTS);
    await expect(
      callPaymentProvider(
        gone.database,
        fake.providers,
        request('createCustomerReference'),
        CONTEXT,
      ),
    ).rejects.toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
    expect(gone.completions()).toBe(COMPLETION_ATTEMPTS);
    // sent once each: a retried completion never re-sends
    expect(fake.scripts.createCustomerReference.callCount).toBe(2);
  });

  test('final check m4: a completion retried after a commit that did land answers as replayed', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.createCustomerReference.script(
      succeed({ customerReference: 'cus_1', occurredAt: AT }),
    );
    const base = flakyDatabase(0);
    let completions = 0;
    const database = {
      transaction: async <T>(fn: (t: Transaction) => Promise<T>): Promise<T> => {
        if (base.transactions() === 0) return base.database.transaction(fn);
        completions += 1;
        const tx = {
          query: (sql: string, params: readonly unknown[] = []) =>
            sql === COMPLETE_CALL_SQL
              ? Promise.resolve({ rows: [], rowCount: completions === 1 ? 1 : 0 })
              : base.tx.query(sql, params as never),
        } as unknown as Transaction;
        const value = await fn(tx);
        // the first completion committed, but the driver could not tell
        if (completions === 1) {
          throw new AppError(DATABASE_COMMIT_UNKNOWN);
        }
        return value;
      },
    } as unknown as Database;
    const outcome = await callPaymentProvider(
      database,
      fake.providers,
      request('createCustomerReference'),
      CONTEXT,
    );
    expect(outcome).toMatchObject({ kind: 'RESULT', replayed: true, result: { answer: null } });
    expect(completions).toBe(2);
  });

  test('a programming error in the completion is not retried', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.createCustomerReference.script(
      succeed({ customerReference: 'cus_1', occurredAt: AT }),
    );
    let completions = 0;
    const base = flakyDatabase(0);
    const database = {
      transaction: <T>(fn: (t: Transaction) => Promise<T>): Promise<T> => {
        if (completions > 0 || base.transactions() > 0) {
          completions += 1;
          return Promise.reject(new TypeError('defect'));
        }
        return base.database.transaction(fn);
      },
    } as unknown as Database;
    await expect(
      callPaymentProvider(database, fake.providers, request('createCustomerReference'), CONTEXT),
    ).rejects.toThrow(TypeError);
    expect(completions).toBe(1);
  });

  test('a malformed context is refused before anything is claimed', async () => {
    const fake = createScriptedPaymentProvider();
    const ok = flakyDatabase(0);
    await expect(
      callPaymentProvider(ok.database, fake.providers, request('capture'), {
        correlationId: 1,
      } as never),
    ).rejects.toThrow(TypeError);
    expect(ok.transactions()).toBe(0);
  });
});
