import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import { type QueueDeps, queueScope, readQueueCases, readQueues, takeCase } from './queues-api';
import { queueCopy } from './refusals';

/**
 * The queue calls through the real `@fixora/api-client` and the real session controller over a
 * recording `fetch` that answers with the API's envelopes (FIX-OPSW-002 D-1, D-5): the path, query,
 * body and `Idempotency-Key` the server would receive.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };
const QUEUE_ID = '00000701-0000-4000-8000-000000000000';
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const ME = '11111111-1111-4111-8111-111111111111';

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown): Response => json(200, { data, meta: META });
const problem = (status: number, code: string): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details: {} } });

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
  const deps: QueueDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen };
}

const BASE = 'https://api.example.test/api/v1/manage/ops';
const summary = (state: string, version: number) => ({
  id: CASE_ID,
  case_kind: 'DISPATCH',
  subject_type: 'SERVICE_REQUEST',
  subject_id: '00000301-0000-4000-8000-000000000000',
  ops_queue_id: QUEUE_ID,
  state,
  state_changed_at: '2026-12-01T10:00:00.000Z',
  opened_at: '2026-12-01T09:00:00.000Z',
  version,
});

describe('the reads (D-1, D-2)', () => {
  it('reads every queue with no query', async () => {
    const { deps, seen } = await setup([ok({ queues: [] })]);
    expect((await readQueues(deps)).ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual(['GET', `${BASE}/queues`]);
  });

  it('sends the page size and only the filters chosen; "me" is the word, never an id', async () => {
    const page = { queue: { id: QUEUE_ID, queue_key: 'DISPATCH' }, cases: [], has_more: false };
    const { deps, seen } = await setup([ok(page), ok(page)]);
    await readQueueCases(deps, QUEUE_ID, {});
    await readQueueCases(deps, QUEUE_ID, { state: 'ASSIGNED', assignee: 'me', order: 'newest' });
    expect(seen[0]?.url).toBe(`${BASE}/queues/${QUEUE_ID}/cases?limit=100`);
    const second = new URL(seen[1]?.url ?? '');
    expect(Object.fromEntries(second.searchParams)).toEqual({
      limit: '100',
      state: 'ASSIGNED',
      assignee: 'me',
      order: 'newest',
    });
    expect(second.search).not.toContain(ME);
  });
});

describe('Take (D-5)', () => {
  it('assigns the case to the signed-in person at the version read, with a key', async () => {
    const { deps, seen } = await setup([ok({ case: summary('ASSIGNED', 3), assignment_id: KEY })]);
    const result = await takeCase(deps, queueScope(QUEUE_ID), CASE_ID, ME, 1);
    expect(result.ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual([
      'POST',
      `${BASE}/cases/${CASE_ID}/assignment`,
    ]);
    expect(seen[0]?.body).toEqual({ assignee_user_id: ME, expected_version: 1 });
    expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.headers.authorization).toBe('Bearer credential.for.test');
  });

  it('a retry of the same take after an unavailable answer reuses its key; another case gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      ok({ case: summary('ASSIGNED', 3), assignment_id: KEY }),
      ok({ case: summary('ASSIGNED', 3), assignment_id: KEY }),
    ]);
    const scope = queueScope(QUEUE_ID);
    const first = await takeCase(deps, scope, CASE_ID, ME, 1);
    expect(first.ok).toBe(false);
    const keys = seen.map((s) => s.headers['idempotency-key']);
    expect(new Set(keys).size).toBe(1);
    const retried = await takeCase(deps, scope, CASE_ID, ME, 1);
    expect(retried.ok).toBe(true);
    expect(seen.at(-1)?.headers['idempotency-key']).toBe(keys[0]);
    await takeCase(deps, scope, '00000802-0000-4000-8000-000000000000', ME, 1);
    expect(seen.at(-1)?.headers['idempotency-key']).not.toBe(keys[0]);
  });

  it.each([
    [409, 'OPERATIONS_CASE_ALREADY_ASSIGNED', 'already_assigned', 'refetch'],
    [404, 'OPERATIONS_CASE_NOT_FOUND', 'case_not_found', 'refetch'],
    [409, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED', 'move_not_allowed', 'refetch'],
    [409, 'OPERATIONS_WRITE_CONFLICT', 'move_not_allowed', 'refetch'],
    [409, 'VERSION_CONFLICT', 'conflict', 'refetch'],
    [403, 'AUTH_FORBIDDEN', 'forbidden', 'keep'],
    [401, 'AUTH_MULTI_FACTOR_REQUIRED', 'second_factor', 'second_factor'],
    [422, 'OPERATIONS_WRITE_REJECTED', 'write_rejected', 'keep'],
    [418, 'SOMETHING_NEW', 'refused', 'keep'],
  ] as const)(
    '%s %s is %s (%s), with text of its own and never the server’s',
    async (status, code, id, effect) => {
      const { deps } = await setup([problem(status, code)]);
      const result = await takeCase(deps, queueScope(QUEUE_ID), CASE_ID, ME, 1);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.refusal.id).toBe(id);
      expect(result.refusal.effect).toBe(effect);
      const copy = queueCopy(result.refusal.id);
      expect(copy.title.length).toBeGreaterThan(0);
      expect(`${copy.title} ${copy.body}`).not.toContain('SERVER PROSE');
    },
  );
});
