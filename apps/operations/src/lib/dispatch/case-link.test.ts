import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import { dispatchCaseBody, existingCaseOf, openDispatchCase } from './case-link';
import { type DispatchDeps, dispatchScope } from './dispatch-api';
import { REQUEST_ID } from './fixtures';

/**
 * The dispatch case link (FIX-OPSW-006 Part 2, P2-1 to P2-4) through the real client and session
 * controller over a recording `fetch`: what is sent, the opened case, the working case a duplicate
 * names, and every other refusal in its own words.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const META = { request_id: KEY, correlation_id: KEY };
const SCOPE = dispatchScope(REQUEST_ID);

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, code: string, details: Record<string, unknown> = {}): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details } });
const opened = (id: unknown = CASE_ID, headers: Record<string, string> = {}): Response =>
  new Response(
    JSON.stringify({
      data: {
        case: {
          id,
          case_kind: 'DISPATCH',
          subject_type: 'SERVICE_REQUEST',
          subject_id: REQUEST_ID,
          queue_key: 'dispatch',
          state: 'OPEN',
          opened_at: '2026-12-01T09:00:00.000Z',
          version: 1,
        },
      },
      meta: META,
    }),
    { status: 201, headers: { 'content-type': 'application/json', ...headers } },
  );

async function setup(responses: Response[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: Seen[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      seen.push({
        method: init?.method ?? 'GET',
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return Promise.resolve(next);
    },
  });
  const deps: DispatchDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen };
}

describe('openDispatchCase (P2-1, P2-2)', () => {
  it('sends the dispatch kind about the request, with a key, and answers the opened case', async () => {
    const { deps, seen } = await setup([opened()]);
    const result = await openDispatchCase(deps, SCOPE, REQUEST_ID);
    expect(result).toEqual({
      ok: true,
      data: { how: 'opened', caseId: CASE_ID },
      replayed: false,
    });
    expect(seen).toHaveLength(1);
    expect([seen[0]?.method, seen[0]?.url]).toEqual([
      'POST',
      'https://api.example.test/api/v1/manage/ops/cases',
    ]);
    expect(seen[0]?.body).toEqual({
      case_kind: 'DISPATCH',
      subject_type: 'SERVICE_REQUEST',
      subject_id: REQUEST_ID,
    });
    expect(seen[0]?.body).toEqual(dispatchCaseBody(REQUEST_ID));
    expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.headers.authorization).toBe('Bearer credential.for.test');
  });

  it('a duplicate that names the working case is the link: nothing is resent', async () => {
    const { deps, seen } = await setup([
      problem(409, 'OPERATIONS_CASE_DUPLICATE', { case_id: CASE_ID }),
    ]);
    expect(await openDispatchCase(deps, SCOPE, REQUEST_ID)).toEqual({
      ok: true,
      data: { how: 'existing', caseId: CASE_ID },
      replayed: false,
    });
    expect(seen).toHaveLength(1);
  });

  it.each([
    ['no case named', {}],
    ['a case that is not an identifier', { case_id: '../../ops/credentials' }],
    ['a case in upper case', { case_id: CASE_ID.toUpperCase().replace('0000-4000', 'ABCD-4000') }],
    ['a case that is not text', { case_id: 7 }],
  ])('a duplicate with %s stays a refusal and links nothing', async (_name, details) => {
    const { deps } = await setup([problem(409, 'OPERATIONS_CASE_DUPLICATE', details)]);
    const result = await openDispatchCase(deps, SCOPE, REQUEST_ID);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal).toMatchObject({ id: 'case_not_opened', effect: 'keep' });
    expect(JSON.stringify(result.refusal)).not.toContain('SERVER PROSE');
  });

  it.each([
    [400, 'OPERATIONS_CASE_KIND_UNKNOWN', 'case_not_opened', 'keep'],
    [400, 'OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED', 'case_not_opened', 'keep'],
    [400, 'OPERATIONS_REQUEST_INVALID', 'case_not_opened', 'keep'],
    [409, 'OPERATIONS_WRITE_REJECTED', 'case_not_opened', 'keep'],
    [409, 'OPERATIONS_WRITE_CONFLICT', 'case_not_opened', 'keep'],
    [403, 'AUTH_FORBIDDEN', 'forbidden', 'keep'],
    [401, 'AUTH_MULTI_FACTOR_REQUIRED', 'second_factor', 'second_factor'],
  ])('%d %s is "%s" (%s), never a link', async (status, code, id, effect) => {
    // a case id in the details of any other code is not a link
    const { deps } = await setup([problem(status, code, { case_id: CASE_ID })]);
    const result = await openDispatchCase(deps, SCOPE, REQUEST_ID);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal).toMatchObject({ id, effect });
  });
});

describe('keys and malformed answers (review items 3, 4)', () => {
  it('a replayed 201 is a case an earlier try opened, never a new one', async () => {
    const { deps } = await setup([opened(CASE_ID, { 'idempotency-replayed': 'true' })]);
    expect(await openDispatchCase(deps, SCOPE, REQUEST_ID)).toEqual({
      ok: true,
      data: { how: 'earlier', caseId: CASE_ID },
      replayed: true,
    });
  });

  it.each([
    ['not an identifier', 'javascript:alert(1)'],
    ['null', null],
    ['not text', 7],
  ])(
    "a 201 whose case id is %s links nothing and is refused in the screen's words",
    async (_n, id) => {
      const { deps } = await setup([opened(id)]);
      const result = await openDispatchCase(deps, SCOPE, REQUEST_ID);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.refusal).toMatchObject({ id: 'case_not_opened', effect: 'keep' });
      expect(result.refusal.reference).toMatch(/^[0-9a-f-]{36}$/);
    },
  );

  it('a 201 with no case at all is refused, never thrown', async () => {
    const { deps } = await setup([json(201, { data: {}, meta: META })]);
    const result = await openDispatchCase(deps, SCOPE, REQUEST_ID);
    expect(result.ok).toBe(false);
  });

  it('the key is kept after a refusal, and a new one follows a duplicate answer and a success', async () => {
    const { deps, seen } = await setup([
      problem(409, 'OPERATIONS_WRITE_CONFLICT'),
      problem(409, 'OPERATIONS_CASE_DUPLICATE', { case_id: CASE_ID }),
      opened(),
      opened(),
    ]);
    for (let i = 0; i < 4; i += 1) await openDispatchCase(deps, SCOPE, REQUEST_ID);
    const keys = seen.map((s) => s.headers['idempotency-key']);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
    expect(keys[3]).not.toBe(keys[2]);
  });
});

describe('existingCaseOf', () => {
  it('reads the case only from the duplicate code of an API answer', () => {
    const base = {
      kind: 'api',
      status: 409,
      message: 'SERVER PROSE',
      correlationId: KEY,
      retryable: false,
    } as const;
    expect(
      existingCaseOf({ ...base, code: 'OPERATIONS_CASE_DUPLICATE', details: { case_id: CASE_ID } }),
    ).toBe(CASE_ID);
    expect(
      existingCaseOf({ ...base, code: 'VERSION_CONFLICT', details: { case_id: CASE_ID } }),
    ).toBeUndefined();
  });
});
