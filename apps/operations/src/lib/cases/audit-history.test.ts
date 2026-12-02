import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import {
  type AuditRow,
  CASE_AUDIT_TYPE,
  appendAuditPage,
  readAuditTrail,
  recordedParts,
  shownField,
  subjectAuditType,
} from './audit-history';
import type { CaseDeps } from './case-api';

/**
 * The audit read through the real `@fixora/api-client` and session controller over a recording
 * `fetch` (FIX-OPSW-012 D-1): the path and query the server receives and the refusal mapping; then
 * the presentation rules (AC-2): a withheld field is said to be withheld, nothing is reconstructed.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };
const CASE_ID = '00000801-0000-4000-8000-000000000000';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function setup(responses: Response[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: string[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      seen.push(
        `${init?.method ?? 'GET'} ${typeof url === 'string' ? url : url instanceof URL ? url.href : url.url}`,
      );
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

const row = (n: number, over: Partial<AuditRow> = {}): AuditRow => ({
  audit_id: `0000000${String(n)}-0000-4000-8000-000000000000`,
  actor_type: 'user',
  actor_id: '11111111-1111-4111-8111-111111111111',
  action: 'operations.case.assigned',
  resource_type: 'ops_case',
  resource_id: CASE_ID,
  request_id: KEY,
  correlation_id: KEY,
  occurred_at: '2026-12-01T10:00:00.000Z',
  reason_recorded: false,
  before_recorded: true,
  after_recorded: true,
  withheld: [],
  ...over,
});

describe('readAuditTrail (D-1)', () => {
  it('asks for one resource by type and id, and for the older page after the cursor', async () => {
    const page = { audit_events: [row(1)], next_after: null };
    const { deps, seen } = await setup([
      json(200, { data: page, meta: META }),
      json(200, { data: page, meta: META }),
    ]);
    const subject = { resourceType: CASE_AUDIT_TYPE, resourceId: CASE_ID };
    expect(await readAuditTrail(deps, subject)).toEqual({ ok: true, data: page, replayed: false });
    await readAuditTrail(deps, subject, 'cursor-1');
    const urls = seen.map((s) => new URL(s.slice(4)));
    expect(seen.every((s) => s.startsWith('GET '))).toBe(true);
    expect(urls.map((u) => u.pathname)).toEqual(['/api/v1/manage/audit', '/api/v1/manage/audit']);
    expect(Object.fromEntries(urls[0]?.searchParams ?? [])).toEqual({
      resource_type: 'ops_case',
      resource_id: CASE_ID,
    });
    expect(Object.fromEntries(urls[1]?.searchParams ?? [])).toEqual({
      resource_type: 'ops_case',
      resource_id: CASE_ID,
      after: 'cursor-1',
    });
  });

  it('maps a refusal by its code and never carries the server prose', async () => {
    const { deps } = await setup([
      json(403, {
        error: { code: 'FORBIDDEN', message: 'SERVER PROSE', retryable: false, details: {} },
      }),
    ]);
    const result = await readAuditTrail(deps, { resourceType: 'ops_case', resourceId: CASE_ID });
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal.id).toBe('forbidden');
    expect(JSON.stringify(result.refusal)).not.toContain('SERVER PROSE');
  });
});

describe('the audit presentation (AC-2)', () => {
  it('names a subject trail by the subject type in lower case, or none when it is not a type token', () => {
    expect(subjectAuditType('SERVICE_REQUEST')).toBe('service_request');
    expect(subjectAuditType('WORK_ORDER')).toBe('work_order');
    expect(subjectAuditType('NOT A TYPE')).toBeNull();
    expect(subjectAuditType('')).toBeNull();
  });

  it('shows a withheld field as withheld and a null as not recorded, never a guess', () => {
    const withheld = row(1, { action: null, actor_id: null, withheld: ['action', 'actor_id'] });
    expect(shownField(withheld, 'action')).toBe('withheld');
    expect(shownField(withheld, 'actor_id')).toBe('withheld');
    expect(shownField(row(2, { action: null }), 'action')).toBe('not recorded');
    expect(shownField(row(3), 'action')).toBe('operations.case.assigned');
  });

  it('says which parts are recorded, never their text', () => {
    expect(recordedParts(row(1))).toBe('Recorded: the state before, the state after.');
    expect(recordedParts(row(1, { reason_recorded: true, before_recorded: false }))).toBe(
      'Recorded: a reason, the state after.',
    );
    expect(recordedParts(row(1, { before_recorded: false, after_recorded: false }))).toBe(
      'Nothing else is recorded.',
    );
  });

  it('appends an older page in the server order and keeps each row once', () => {
    expect(appendAuditPage([row(3), row(2)], [row(2), row(1)]).map((r) => r.audit_id)).toEqual(
      [row(3), row(2), row(1)].map((r) => r.audit_id),
    );
  });
});
