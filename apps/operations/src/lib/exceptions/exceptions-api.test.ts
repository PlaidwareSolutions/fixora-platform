import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import type { CaseDeps } from '../cases/case-api';
import { scriptedProvider, testServices } from '../test-services';
import {
  readEndedAssignments,
  readJobFailures,
  readNeedsPerson,
  readRefusedCompletions,
  readReportedProblems,
  readUnconfirmedPaths,
} from './exceptions-api';

/**
 * The service-exception reads through the real `@fixora/api-client` and session controller over a
 * recording `fetch` (FIX-OPSW-011 Part 2, D-10): each list's path, the cursor as `after`, the job
 * failures narrowed to open ones, GET only and no `Idempotency-Key`; a refusal is the screen's own id.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };
const CURSOR = '00000901-0000-4000-8000-000000000000';
const BASE = 'https://api.example.test/api/v1/manage';

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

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
      });
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return Promise.resolve(next);
    },
  });
  const deps: CaseDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen };
}

const LISTS = [
  {
    read: readReportedProblems,
    path: 'customer-concerns',
    empty: { concerns: [], next_after: null },
  },
  { read: readNeedsPerson, path: 'needs-person-records', empty: { records: [], next_after: null } },
  {
    read: readRefusedCompletions,
    path: 'refused-completions',
    empty: { refused_completions: [], next_after: null },
  },
  {
    read: readUnconfirmedPaths,
    path: 'unconfirmed-rejection-paths',
    empty: { rejection_paths: [], next_after: null },
  },
  {
    read: readEndedAssignments,
    path: 'ended-assignment-work-orders',
    empty: { work_orders: [], reason_codes: null, next_after: null },
  },
] as const;

describe('the service-exception reads (FIX-OPSW-011 Part 2, D-10)', () => {
  for (const list of LISTS) {
    it(`${list.path}: the first page has no cursor, a later page sends it as after; GET only`, async () => {
      const { deps, seen } = await setup([
        json(200, { data: list.empty, meta: META }),
        json(200, { data: list.empty, meta: META }),
      ]);
      expect((await list.read(deps, undefined)).ok).toBe(true);
      expect((await list.read(deps, CURSOR)).ok).toBe(true);
      expect(seen.map((s) => [s.method, s.url])).toEqual([
        ['GET', `${BASE}/${list.path}`],
        ['GET', `${BASE}/${list.path}?after=${CURSOR}`],
      ]);
      for (const s of seen) expect(Object.keys(s.headers)).not.toContain('Idempotency-Key');
    });
  }

  it('job failures: only the open ones, the cursor as after', async () => {
    const empty = { job_failures: [], next_after: null };
    const { deps, seen } = await setup([
      json(200, { data: empty, meta: META }),
      json(200, { data: empty, meta: META }),
    ]);
    await readJobFailures(deps, undefined);
    await readJobFailures(deps, CURSOR);
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ['GET', `${BASE}/job-failures?status=open`],
      ['GET', `${BASE}/job-failures?status=open&after=${CURSOR}`],
    ]);
  });

  it('a refusal is the screen’s own: denied by default, the support reference kept', async () => {
    const { deps } = await setup([
      json(403, {
        error: { code: 'AUTH_FORBIDDEN', message: 'SERVER PROSE', retryable: false, details: {} },
        meta: META,
      }),
    ]);
    const result = await readNeedsPerson(deps, undefined);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.id).not.toBe('');
    expect(JSON.stringify(result.refusal)).not.toContain('SERVER PROSE');
  });

  it('a refused read never shows the write-recovery text (review L-5)', async () => {
    const { deps } = await setup([
      json(400, {
        error: {
          code: 'OPERATIONS_REQUEST_INVALID',
          message: 'SERVER PROSE',
          retryable: false,
          details: {},
        },
        meta: META,
      }),
    ]);
    const result = await readJobFailures(deps, undefined);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.id).not.toBe('write_rejected');
  });
});
