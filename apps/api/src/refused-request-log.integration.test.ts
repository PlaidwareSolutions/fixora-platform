import { randomUUID } from 'node:crypto';

import type { Authorizer } from '@fixora/platform-auth';
import { createScriptedPaymentProvider } from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * The log line of a refused request names the fields the contract knows and only counts the ones the
 * caller made up: a name is text a caller chose, like a value. The answer to the caller is unchanged.
 * Every operation of the contract is called with path values of their own format, so an operation
 * added later is held to it as well. One that refuses for another reason first is not reached.
 */
const NAME = `madeup${randomUUID().replaceAll('-', '')}`;

type Line = Readonly<Record<string, unknown>>;

const at = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Line)[key] : undefined;

/** A value the path parameter takes; a format this does not know fails the test, not the search. */
function pathValue(document: unknown, path: string, method: string, name: string): string {
  const resolve = (value: unknown): unknown => {
    const ref = at(value, '$ref');
    return typeof ref === 'string'
      ? resolve(ref.slice(2).split('/').reduce<unknown>(at, document))
      : value;
  };
  const item = at(at(document, 'paths'), path);
  const parameter = [at(item, 'parameters'), at(at(item, method.toLowerCase()), 'parameters')]
    .flatMap((list) => (Array.isArray(list) ? (list as readonly unknown[]) : []))
    .map(resolve)
    .find((each) => at(each, 'in') === 'path' && at(each, 'name') === name);
  const schema = resolve(at(parameter, 'schema'));
  const choices = at(schema, 'enum');
  if (Array.isArray(choices)) return String(choices[0]);
  if (at(schema, 'format') === 'uuid') return randomUUID();
  const pattern = at(schema, 'pattern');
  const word = ['SOME_NAME', 'some_name'].find(
    (each) => typeof pattern !== 'string' || new RegExp(pattern, 'u').test(each),
  );
  if (at(schema, 'type') !== 'string' || word === undefined) {
    throw new Error(`no value for the path parameter ${name} of ${path}`);
  }
  return word;
}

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
      const path = operation.path.replace(/\{([^}]+)\}/g, (_, name: string) =>
        pathValue(a().contract.document, operation.path, operation.method, name),
      );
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
    {
      what: 'a rebuild of a projection',
      method: 'POST',
      path: '/manage/analytics/projections/SOME_NAME/rebuild',
      body: { expected_version: 1, reason: 'again' },
      logged: { fields: [], unknown_fields: 2 },
    },
    {
      what: 'a new version of a metric',
      method: 'POST',
      path: '/manage/analytics/metrics/SAFETY_ESCALATIONS/versions',
      body: {},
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

    // different names are counted, not how often one was sent
    a().sink.clear();
    const repeated = await send(
      'GET',
      `/api/v1/manage/ai-cost?${NAME}=1&${NAME}=2&month=2026-12`,
      undefined,
    );
    expect(repeated.status).toBe(400);
    expect(detailsLogged()).toMatchObject({ unknown_fields: 1 });
  });
});
