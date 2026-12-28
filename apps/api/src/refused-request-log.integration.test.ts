import { randomUUID } from 'node:crypto';

import type { Authorizer } from '@fixora/platform-auth';
import { createScriptedPaymentProvider } from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * The log line of a refused request names the fields the contract knows and only counts the ones the
 * caller made up: a name is text a caller chose, like a value. The answer to the caller is unchanged.
 * Every operation of the contract is called, so an operation added later is held to it as well.
 */
const NAME = `madeup${randomUUID().replaceAll('-', '')}`;

type Line = Readonly<Record<string, unknown>>;

describe('the log line of a refused request', () => {
  let api: IdentityApi | undefined;
  let principal: Principal;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const everything: Authorizer = {
    name: 'allow-everything',
    decide: () => Promise.resolve({ kind: 'allow' }),
  };

  beforeAll(async () => {
    api = await startIdentityApi({
      commerce: { providers: createScriptedPaymentProvider().providers },
      operationsStream: { heartbeatMs: 60_000, maxLifetimeMs: 120_000, maxStreams: 16 },
    });
    principal = (await homeowner(a())).principal;
    a().authorizer.use(everything);
  });
  afterAll(async () => {
    await api?.close();
  });

  async function send(
    method: string,
    path: string,
    body: unknown,
  ): Promise<{ readonly status: number; readonly text: string }> {
    const response = await fetch(`${a().base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${principal.token}`,
        ...(method === 'GET'
          ? {}
          : { 'idempotency-key': randomUUID(), 'content-type': 'application/json' }),
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    if (response.headers.get('content-type')?.startsWith('text/event-stream') === true) {
      await response.body?.cancel(); // a status stream has no end
      return { status: response.status, text: '' };
    }
    return { status: response.status, text: await response.text() };
  }
  /** The details of the one request line, without what the logger adds. */
  const detailsLogged = (): unknown => {
    const line = a().sink.records.find((record) => record.message === 'api request');
    return (line?.error as { readonly details?: unknown } | undefined)?.details;
  };

  test('no operation of the contract logs a name the caller made up, in the body or the query', async () => {
    a().sink.clear();
    const refused = new Set<string>();
    for (const operation of a().contract.operations) {
      const path = operation.path.replace(/\{[^}]+\}/g, () => randomUUID());
      const answer = await send(operation.method, `${path}?${NAME}=1`, {
        expected_version: 1,
        [NAME]: 1,
      });
      if (answer.status === 400) refused.add(operation.operationId);
    }
    const lines = a().sink.records.filter((record) => record.message === 'api request');
    expect(lines).toHaveLength(a().contract.operations.length);
    const naming = (record: Line): boolean => JSON.stringify(record).includes(NAME);
    expect(lines.filter(naming).map((record) => record.operation_id)).toEqual([]);
    expect(a().sink.records.filter(naming)).toEqual([]);
    // the search looked at something: many operations refused the request for that field
    expect(refused.size).toBeGreaterThan(50);
  });

  test.each([
    {
      what: 'a wrong field is named and two made-up ones are counted',
      method: 'POST',
      path: '/manage/event-redeliveries',
      body: { event_id: 'x', consumer: 'supply.policy-version-activated', reason: 'again' },
      logged: { fields: ['event_id'], unknown_fields: 2 },
    },
    {
      what: 'only made-up fields: the count alone',
      method: 'POST',
      path: '/manage/event-redeliveries',
      body: {
        event_id: randomUUID(),
        consumer: 'supply.policy-version-activated',
        reason: 'again',
      },
      logged: { fields: [], unknown_fields: 2 },
    },
  ])('$what; the caller is still told each of them', async ({ method, path, body, logged }) => {
    a().sink.clear();
    const answer = await send(method, `/api/v1${path}`, { ...body, [NAME]: 1, [`${NAME}b`]: 2 });
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.text).toContain(`"${NAME}"`);
    expect(answer.text).toContain(`"${NAME}b"`);
    expect(detailsLogged()).toEqual(logged);
  });

  test('made-up query parameters are counted', async () => {
    a().sink.clear();
    const answer = await send('GET', `/api/v1/manage/ai-cost?${NAME}=1&month=2026-12`, undefined);
    expect(answer.status).toBe(400);
    expect(answer.text).toContain(NAME);
    expect(detailsLogged()).toMatchObject({ unknown_fields: 1 });
  });
});
