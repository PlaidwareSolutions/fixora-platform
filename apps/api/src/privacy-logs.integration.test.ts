import { randomUUID } from 'node:crypto';

import type { Authorizer } from '@fixora/platform-auth';
import { createLogger } from '@fixora/platform-observability';
import { createScriptedPaymentProvider } from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type ContractRequest, createContractRequests } from './test-support/contract-request.js';
import { ADDRESS, createPropertyCall, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-PROD-005 (plan section 18): the privacy drill searches the log lines of the
 * commands, consumers and jobs it runs, and starts no API program. This suite does the other part:
 * the real HTTP pipeline and routes over PostgreSQL, and every line they log, at every level,
 * searched for what a person typed, for who they are at the sign-in provider and for their sign-in.
 *
 * One marker is in every text a caller can choose: in the body, the query, the path and the headers
 * of every operation of the contract. Each operation is called three times: as the contract asks,
 * with everything malformed, and with a database whose error repeats the values, as a real one does.
 */
const MARKER = `logmarker${randomUUID().replaceAll('-', '')}`;
const EMAIL = `${MARKER}@example.test`;

type Line = Readonly<Record<string, unknown>>;

describe('FIX-PROD-005: no log line of the API program repeats what a person sent', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let person: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';
  let requests: ReturnType<typeof createContractRequests>;

  /** Every request may pass, so the values reach the commands and not only the permission check. */
  const everything: Authorizer = {
    name: 'allow-everything',
    decide: () => Promise.resolve({ kind: 'allow' }),
  };

  beforeAll(async () => {
    api = await startIdentityApi({
      commerce: { providers: createScriptedPaymentProvider().providers },
      operationsStream: { heartbeatMs: 60_000, maxLifetimeMs: 120_000, maxStreams: 16 },
    });
    person = await homeowner(a());
    a().authorizer.use(everything);
    requests = createContractRequests(a().contract, MARKER);
    const home = await createPropertyCall(a(), person.principal, person.householdId, {
      address: { ...ADDRESS, line1: `4 ${MARKER} Lane` },
    });
    expect(home.status).toBe(201);
    propertyId = home.data.property_id as string;
  });
  afterAll(async () => {
    await api?.close();
  });

  /** What must not be in a line: the marker, and who the person is to the sign-in provider. */
  const kindsIn = (text: string): string[] =>
    Object.entries({
      'something typed': MARKER,
      'the sign-in token': person.principal.token,
      'the id at the sign-in provider': person.principal.subject,
    }).flatMap(([kind, value]) => (text.toLowerCase().includes(value.toLowerCase()) ? [kind] : []));
  const lines = (): readonly Line[] => a().sink.records;
  const textOf = (records: readonly Line[]): string =>
    records.map((record) => JSON.stringify(record)).join('\n');

  const operations = () => a().contract.operations;

  async function send(
    operation: { readonly method: string; readonly path: string },
    request: ContractRequest,
  ): Promise<number> {
    const path = operation.path.replace(/\{([^}]+)\}/g, (_all, name: string) =>
      encodeURIComponent(request.path[name] ?? ''),
    );
    const query = new URLSearchParams(request.query).toString();
    const response = await fetch(`${a().base}${path}${query === '' ? '' : `?${query}`}`, {
      method: operation.method,
      headers: {
        authorization: `Bearer ${person.principal.token}`,
        'user-agent': MARKER,
        referer: `https://${MARKER}.example.test/`,
        cookie: `session=${MARKER}`,
        'x-forwarded-for': MARKER,
        'x-correlation-id': MARKER.repeat(20),
        ...(operation.method === 'GET'
          ? {}
          : { 'idempotency-key': `${MARKER}-${randomUUID()}`, 'content-type': 'application/json' }),
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    });
    await response.body?.cancel(); // a status stream has no end
    return response.status;
  }

  /** Calls every operation once and answers the status of each. */
  async function sendAll(
    requestOf: (operation: { method: string; path: string }) => ContractRequest,
  ): Promise<Map<string, number>> {
    const statuses = new Map<string, number>();
    for (const operation of operations()) {
      statuses.set(operation.operationId, await send(operation, requestOf(operation)));
    }
    return statuses;
  }

  test('the lines of the setup, a homeowner who registers and saves a home', () => {
    expect(lines().length).toBeGreaterThan(0);
    expect(kindsIn(textOf(lines()))).toEqual([]);
  });

  test('positive control: a line that repeats a value is found', () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: a().sink,
      level: 'debug',
    });
    a().sink.clear();
    logger.info('control', { note: `it says ${EMAIL} here` });
    expect(kindsIn(textOf(lines()))).toEqual(['something typed']);
    a().sink.clear();
  });

  /** Every operation of the contract is one request line, so an operation the harness lacks is seen. */
  const operationsLogged = (): ReadonlySet<unknown> =>
    new Set(
      lines()
        .filter((line) => line.message === 'api request')
        .map((line) => line.operation_id),
    );

  test('as the contract asks: every operation, with the marker in every free text', async () => {
    a().sink.clear();
    let marked = 0;
    const statuses = await sendAll((operation) => {
      const request = requests.of(operation, propertyId);
      marked += request.marked;
      return request;
    });
    expect(kindsIn(textOf(lines()))).toEqual([]);
    // the search looked at something: all of the contract was called, and values went out in it
    expect([...operationsLogged()]).toEqual(
      expect.arrayContaining(operations().map((operation) => operation.operationId)),
    );
    expect(marked).toBeGreaterThan(150);
    // and most requests got past the reading of the request, into a command or a query
    const refusedAsMalformed = [...statuses.values()].filter((status) => status === 400);
    expect(refusedAsMalformed.length).toBeLessThan(statuses.size / 5);
  });

  test('malformed: the marker as an id, in an unknown field, as a wrong type and as broken JSON', async () => {
    a().sink.clear();
    const everywhere = (value: Readonly<Record<string, string>>): Record<string, string> =>
      Object.fromEntries(Object.keys(value).map((name) => [name, MARKER]));
    const statuses = await sendAll((operation) => {
      const request = requests.of(operation, propertyId);
      return {
        ...request,
        path: everywhere(request.path),
        query: { ...everywhere(request.query), unknown: MARKER },
        body:
          request.body === undefined
            ? undefined
            : { ...(request.body as object), unknown: { value: [EMAIL] } },
      };
    });
    // the harness composes no file store for the copy of a person's data
    expect([...statuses].flatMap(([name, status]) => (status >= 500 ? [name] : []))).toEqual([
      'requestDataExport',
      'issueExportDownloadLink',
    ]);
    for (const body of [`{"address": "${EMAIL}`, `"${MARKER}"`, MARKER]) {
      const response = await fetch(`${a().base}/api/v1/properties`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${person.principal.token}`,
          'idempotency-key': `key-${randomUUID()}`,
          'content-type': 'application/json',
        },
        body,
      });
      expect(response.status).toBe(400);
    }
    // a path that is no route at all, and a sign-in the provider does not know
    await fetch(`${a().base}/api/v1/${MARKER}/${encodeURIComponent(EMAIL)}?${MARKER}=${MARKER}`);
    const unknown = await fetch(`${a().base}/api/v1/properties`, {
      headers: { authorization: `Bearer ${MARKER}` },
    });
    expect(unknown.status).toBe(401);
    expect(kindsIn(textOf(lines()))).toEqual([]);
  });

  /** An error as the database driver makes it: it repeats the value in three places. */
  const databaseError = (): Error =>
    Object.assign(new Error(`duplicate key value violates unique constraint: ${EMAIL}`), {
      code: '23505',
      detail: `Key (address)=(${EMAIL}) already exists.`,
      where: `SQL statement "INSERT ... '${MARKER}'"`,
    });

  test('every operation while each statement fails with an error that repeats the values', async () => {
    a().sink.clear();
    a().faults.onStatement(() => Promise.reject(databaseError()));
    try {
      const statuses = await sendAll((operation) => requests.of(operation, propertyId));
      const failed = [...statuses.values()].filter((status) => status >= 500 || status === 409);
      expect(failed.length).toBeGreaterThan(statuses.size / 2);
    } finally {
      a().faults.onStatement(undefined);
    }
    expect(kindsIn(textOf(lines()))).toEqual([]);
  });

  test('what a homeowner really saves: the write that succeeds, and the same write failing', async () => {
    a().sink.clear();
    const post = (path: string, body: unknown, method = 'POST'): Promise<Response> =>
      fetch(`${a().base}/api/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${person.principal.token}`,
          'idempotency-key': `key-${randomUUID()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    const dataOf = async (response: Response): Promise<Record<string, unknown>> =>
      ((await response.json()) as { data: Record<string, unknown> }).data;
    const home = {
      household_id: person.householdId,
      address: { ...ADDRESS, line1: `12 ${MARKER} Street`, line2: MARKER },
    };
    const opened = await post('/diagnostics', { property_id: propertyId });
    expect(opened.status).toBe(201);
    const diagnostic = await dataOf(opened);
    const answers = `/diagnostics/${String(diagnostic.diagnostic_case_id)}/intake-answers`;
    const answer = (version: unknown) => ({
      expected_version: version,
      question_key: 'room',
      answer: `the tap in the ${MARKER} drips`,
    });

    expect((await post('/me/contact-addresses/email', { address: EMAIL }, 'PUT')).status).toBe(201);
    expect((await post('/properties', home)).status).toBe(201);
    const answered = await post(answers, answer(diagnostic.version));
    expect(answered.status).toBeLessThan(300);
    const next = (await dataOf(answered)).version;

    a().faults.onStatement((sql) =>
      /^\s*(INSERT|UPDATE)/i.test(sql) ? Promise.reject(databaseError()) : undefined,
    );
    try {
      const other = { address: `second-${EMAIL}` };
      for (const response of [
        await post('/me/contact-addresses/email', other, 'PUT'),
        await post('/properties', home),
        await post(answers, answer(next)),
      ]) {
        expect(response.status).toBeGreaterThanOrEqual(409);
      }
    } finally {
      a().faults.onStatement(undefined);
    }
    expect(kindsIn(textOf(lines()))).toEqual([]);
  });

  test('a sign-in or a permission check that fails with the person in its error', async () => {
    a().sink.clear();
    const ask = () =>
      fetch(`${a().base}/api/v1/properties`, {
        headers: { authorization: `Bearer ${person.principal.token}` },
      });
    const error = new Error(`no answer for ${person.principal.token} (${EMAIL})`);
    a().authorizer.fail(error);
    expect((await ask()).status).toBeGreaterThanOrEqual(500);
    a().authorizer.use(everything);
    a().resolver.fail(error);
    expect((await ask()).status).toBeGreaterThanOrEqual(500);
    a().resolver.fail(undefined);
    a().provider.setUnavailable(error);
    expect((await ask()).status).toBeGreaterThanOrEqual(500);
    a().provider.setAvailable();
    expect((await ask()).status).toBe(200);
    expect(lines().length).toBeGreaterThan(3);
    expect(kindsIn(textOf(lines()))).toEqual([]);
  });
});
