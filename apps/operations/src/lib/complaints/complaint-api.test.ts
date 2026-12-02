import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import type { ClaimDeps } from '../claims/claim-api';
import { openIncident, occurredAtOf, readIncident, readIncidents } from '../incidents/incident-api';
import { scriptedProvider, testServices } from '../test-services';
import {
  complaintScope,
  complaintStep,
  openComplaint,
  readComplaint,
  readComplaints,
} from './complaint-api';
import { COMPLAINT_ID, INCIDENT_ID, WORK_ORDER_ID, complaint, incident } from './fixtures';

/**
 * The complaint and incident calls through the real `@fixora/api-client` and session controller over
 * a recording `fetch` (FIX-OPSW-009 Part 2 D-14): the path, method, body, bearer and
 * `Idempotency-Key` the server would receive.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown, status = 200): Response => json(status, { data, meta: META });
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
  const deps: ClaimDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen };
}

const BASE = 'https://api.example.test/api/v1/manage';
const SCOPE = complaintScope(COMPLAINT_ID);

describe('the reads (D-16)', () => {
  it('the complaints of one work order; one complaint', async () => {
    const { deps, seen } = await setup([
      ok({ complaints: [complaint()], truncated: false }),
      ok(complaint({ status: 'TRIAGED' })),
    ]);
    const list = await readComplaints(deps, WORK_ORDER_ID);
    expect(list.ok && list.data.complaints).toHaveLength(1);
    expect(seen[0]?.url).toBe(`${BASE}/complaints?work_order_id=${WORK_ORDER_ID}`);
    const one = await readComplaint(deps, COMPLAINT_ID);
    expect(one.ok && one.data.status).toBe('TRIAGED');
    expect([seen[1]?.method, seen[1]?.url]).toEqual(['GET', `${BASE}/complaints/${COMPLAINT_ID}`]);
  });

  it('the incidents of one work order; one incident', async () => {
    const { deps, seen } = await setup([
      ok({ incidents: [incident()], truncated: true }),
      ok(incident()),
    ]);
    const list = await readIncidents(deps, WORK_ORDER_ID);
    expect(list.ok && list.data.truncated).toBe(true);
    expect(seen[0]?.url).toBe(`${BASE}/incidents?work_order_id=${WORK_ORDER_ID}`);
    await readIncident(deps, INCIDENT_ID);
    expect([seen[1]?.method, seen[1]?.url]).toEqual(['GET', `${BASE}/incidents/${INCIDENT_ID}`]);
  });
});

describe('the commands send what the contract defines (D-14)', () => {
  it('open a complaint: the work order, the subject kind and the category code, a key, the bearer', async () => {
    const { deps, seen } = await setup([ok(complaint(), 201)]);
    expect((await openComplaint(deps, WORK_ORDER_ID, 'CONTRACTOR', 'FIXTURE_CODE')).ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual(['POST', `${BASE}/complaints`]);
    expect(seen[0]?.body).toEqual({
      work_order_id: WORK_ORDER_ID,
      subject_kind: 'CONTRACTOR',
      category_code: 'FIXTURE_CODE',
    });
    expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.headers.authorization).toBe('Bearer credential.for.test');
  });

  it('each complaint step: its own path and the version read only', async () => {
    const paths = {
      triage: 'triage',
      investigate: 'investigate',
      propose: 'propose-resolution',
      resolve: 'resolve',
      close: 'close',
    };
    for (const [step, path] of Object.entries(paths)) {
      const { deps, seen } = await setup([ok(complaint())]);
      await complaintStep(deps, SCOPE, COMPLAINT_ID, step as keyof typeof paths, 3);
      expect([seen[0]?.method, seen[0]?.url], step).toEqual([
        'POST',
        `${BASE}/complaints/${COMPLAINT_ID}/${path}`,
      ]);
      expect(seen[0]?.body, step).toEqual({ expected_version: 3 });
    }
  });

  it('open an incident: the work order, the reason code and the instant with an offset', async () => {
    const { deps, seen } = await setup([ok(incident(), 201)]);
    await openIncident(deps, WORK_ORDER_ID, 'FIXTURE_REASON', '2026-12-01T09:00:00.000Z');
    expect([seen[0]?.method, seen[0]?.url]).toEqual(['POST', `${BASE}/incidents`]);
    expect(seen[0]?.body).toEqual({
      work_order_id: WORK_ORDER_ID,
      reason_code: 'FIXTURE_REASON',
      occurred_at: '2026-12-01T09:00:00.000Z',
    });
  });

  it('the time field reads to an instant with an offset; anything else is no instant', () => {
    expect(occurredAtOf('2026-12-01T09:30')).toMatch(/^2026-12-0[12]T\d{2}:30:00\.000Z$/);
    expect(occurredAtOf('')).toBeUndefined();
    expect(occurredAtOf('yesterday')).toBeUndefined();
    expect(occurredAtOf('2026-13-45T99:99')).toBeUndefined();
  });
});

describe('keys and refusals (D-14, D-17)', () => {
  it('a retry of the same body reuses the key; an edited body gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(409, 'COMPLAINT_CATEGORY_NOT_LISTED'),
      problem(409, 'COMPLAINT_CATEGORY_NOT_LISTED'),
      ok(complaint(), 201),
    ]);
    const first = await openComplaint(deps, WORK_ORDER_ID, 'WORK_ORDER', 'FIXTURE_A');
    expect(!first.ok && first.refusal.id).toBe('category_not_listed');
    await openComplaint(deps, WORK_ORDER_ID, 'WORK_ORDER', 'FIXTURE_A');
    await openComplaint(deps, WORK_ORDER_ID, 'WORK_ORDER', 'FIXTURE_B');
    const keys = seen.map((s) => s.headers['idempotency-key']);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('a step on a moved complaint is read again (the transition refusal)', async () => {
    const { deps } = await setup([problem(409, 'COMPLAINT_TRANSITION_INVALID')]);
    const result = await complaintStep(deps, SCOPE, COMPLAINT_ID, 'resolve', 4);
    expect(!result.ok && result.refusal).toMatchObject({
      id: 'complaint_changed',
      effect: 'refetch',
    });
  });
});
