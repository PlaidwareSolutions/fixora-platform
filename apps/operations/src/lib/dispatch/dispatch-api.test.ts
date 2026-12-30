import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import {
  type DispatchDeps,
  assignTechnician,
  closeBecauseAsked,
  dispatchScope,
  escalate,
  generateCandidates,
  offerJob,
  readExceptions,
  recordContact,
  startMatching,
  takeOver,
} from './dispatch-api';
import { REQUEST_ID, TECHNICIAN_ID, candidate, exception, workOrder } from './fixtures';
import { readDispatchWorkbench } from './use-dispatch-data';

/**
 * The dispatch calls through the real `@fixora/api-client` and the real session controller over a
 * recording `fetch` that answers with the API's envelopes (FIX-OPSW-006 D-2, D-5): the path, method,
 * body, bearer and `Idempotency-Key` the server would receive.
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
const ok = (data: unknown): Response => json(200, { data, meta: META });
const problem = (status: number, code: string, details: Record<string, unknown> = {}): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details } });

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
  return { deps, seen, session: parts.session };
}

const BASE = `https://api.example.test/api/v1/manage/service-requests/${REQUEST_ID}`;
const SCOPE = dispatchScope(REQUEST_ID);
const request = (state: string, version = 6) => ({
  id: REQUEST_ID,
  state,
  state_changed_at: '2026-11-21T10:00:00.000Z',
  trade_code: 'FIXTURE_TRADE',
  postal_code: '00000',
  version,
});
const assignment = {
  id: '00000901-0000-4000-8000-000000000000',
  match_candidate_id: '00000401-0000-4000-8000-000000000000',
  service_request_id: REQUEST_ID,
  assigned_at: '2026-11-21T10:00:00.000Z',
  ended_at: null,
  end_reason: null,
  version: 1,
};

describe('the commands send what the contract defines (D-2, D-5)', () => {
  it.each([
    ['start-matching', () => ok({ request: request('MATCHING') }), startMatching],
    [
      'generate-candidates',
      () => ok({ request: request('OFFERING'), routed_to: 'OFFERING', reason: null, admitted: 2 }),
      generateCandidates,
    ],
    [
      'offer',
      () => ok({ request: request('OFFERING'), routed_to: 'OFFERING', reason: null, admitted: 0 }),
      offerJob,
    ],
  ] as const)('%s: an empty body, a key, the bearer', async (path, answer, command) => {
    const { deps, seen } = await setup([answer()]);
    const result = await command(deps, SCOPE, REQUEST_ID);
    expect(result.ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual(['POST', `${BASE}/${path}`]);
    expect(seen[0]?.body).toEqual({});
    expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.headers.authorization).toBe('Bearer credential.for.test');
  });

  it('escalate: the typed reason code only', async () => {
    const { deps, seen } = await setup([ok({ request: request('MANUAL_DISPATCH') })]);
    await escalate(deps, SCOPE, REQUEST_ID, 'FIXTURE_ESCALATION');
    expect(seen[0]?.url).toBe(`${BASE}/escalate`);
    expect(seen[0]?.body).toEqual({ reason_code: 'FIXTURE_ESCALATION' });
  });

  it('assign: the chosen technician only, never the caller’s id or a version', async () => {
    const { deps, seen } = await setup([
      ok({ assignment, request: { id: REQUEST_ID, state: 'ASSIGNED', version: 7 } }),
    ]);
    await assignTechnician(deps, SCOPE, REQUEST_ID, TECHNICIAN_ID);
    expect(seen[0]?.url).toBe(`${BASE}/assign`);
    expect(seen[0]?.body).toEqual({ assignee_technician_id: TECHNICIAN_ID });
  });

  it('take over: the version the read returned and the typed code', async () => {
    const { deps, seen } = await setup([
      ok({
        request: request('MANUAL_DISPATCH', 8),
        ended_assignment: {
          ...assignment,
          ended_at: '2026-11-22T10:00:00.000Z',
          end_reason: 'STAFF_TAKEOVER',
        },
        cancelled_appointment_ids: [],
      }),
    ]);
    await takeOver(deps, SCOPE, REQUEST_ID, 7, 'FIXTURE_TAKEOVER');
    expect(seen[0]?.url).toBe(`${BASE}/take-over`);
    expect(seen[0]?.body).toEqual({ expected_version: 7, reason_code: 'FIXTURE_TAKEOVER' });
  });

  it('a try to reach the customer: the way and what came of it, and nothing else', async () => {
    const { deps, seen } = await setup([
      ok({ request: request('MANUAL_DISPATCH'), homeowner_contacts: [] }),
    ]);
    await recordContact(deps, SCOPE, REQUEST_ID, 'PHONE', 'NOT_REACHED');
    expect(seen[0]?.url).toBe(`${BASE}/homeowner-contacts`);
    expect(seen[0]?.body).toEqual({ channel: 'PHONE', outcome: 'NOT_REACHED' });
  });

  it('the close: the version the read returned and that the customer asked, never another reason', async () => {
    const { deps, seen } = await setup([
      ok({ request: request('CANCELLED', 8), homeowner_contacts: [] }),
    ]);
    await closeBecauseAsked(deps, SCOPE, REQUEST_ID, 7);
    expect(seen[0]?.url).toBe(`${BASE}/close-before-work`);
    expect(seen[0]?.body).toEqual({ expected_version: 7, reason_code: 'HOMEOWNER_ASKED' });
  });
});

describe('one key per submission, nothing resent on a refusal (D-2; AC-2, AC-3)', () => {
  it('a version conflict is one request: it is not resent, and the next submission at the new version has a new key', async () => {
    const { deps, seen } = await setup([
      problem(409, 'VERSION_CONFLICT', { current_version: 8 }),
      ok({
        request: request('MANUAL_DISPATCH', 9),
        ended_assignment: { ...assignment, end_reason: 'STAFF_TAKEOVER' },
        cancelled_appointment_ids: [],
      }),
    ]);
    const refused = await takeOver(deps, SCOPE, REQUEST_ID, 7, 'FIXTURE_TAKEOVER');
    expect(refused.ok ? 'ok' : refused.refusal.id).toBe('conflict');
    expect(refused.ok ? 'ok' : refused.refusal.effect).toBe('refetch');
    expect(seen).toHaveLength(1);
    await takeOver(deps, SCOPE, REQUEST_ID, 8, 'FIXTURE_TAKEOVER');
    expect(seen).toHaveLength(2);
    expect(seen[1]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
  });

  it('a refusal for a fresh sign-in is not renewed or resent, and keeps the key so the retry after the sign-in is the same request (D-8)', async () => {
    const { deps, seen } = await setup([
      problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'),
      ok({
        request: request('MANUAL_DISPATCH', 8),
        ended_assignment: { ...assignment, end_reason: 'STAFF_TAKEOVER' },
        cancelled_appointment_ids: [],
      }),
    ]);
    const refused = await takeOver(deps, SCOPE, REQUEST_ID, 7, 'FIXTURE_TAKEOVER');
    expect(refused.ok ? 'ok' : refused.refusal.effect).toBe('step_up');
    expect(seen).toHaveLength(1);
    await takeOver(deps, SCOPE, REQUEST_ID, 7, 'FIXTURE_TAKEOVER');
    expect(seen).toHaveLength(2);
    expect(seen[1]?.headers['idempotency-key']).toBe(seen[0]?.headers['idempotency-key']);
  });

  it('a command that succeeded forgets its key: the same body sent again later is a new request with a new key (review N-1)', async () => {
    const answer = () =>
      ok({ request: request('OFFERING'), routed_to: 'OFFERING', reason: null, admitted: 0 });
    const { deps, seen } = await setup([answer(), answer()]);
    expect((await offerJob(deps, SCOPE, REQUEST_ID)).ok).toBe(true);
    // the offer was declined; the dispatcher offers again with the same (empty) body
    expect((await offerJob(deps, SCOPE, REQUEST_ID)).ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
  });

  it('a try whose answer was lost is asked for again as the same one; the next try after an answer is a new one', async () => {
    const lost = () => problem(500, 'INTERNAL_UNEXPECTED');
    const answered = () => ok({ request: request('MANUAL_DISPATCH'), homeowner_contacts: [] });
    const { deps, seen } = await setup([lost(), answered(), answered()]);
    const run = () => recordContact(deps, SCOPE, REQUEST_ID, 'PHONE', 'NOT_REACHED');
    expect((await run()).ok).toBe(false);
    expect((await run()).ok).toBe(true);
    expect((await run()).ok).toBe(true);
    const keys = seen.map((s) => s.headers['idempotency-key']);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('a 503 is retried with the same key; a sign-out during the wait stops it (G-CMD-RETRY-PERSON-1)', async () => {
    const same = await setup([
      problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'),
      ok({ request: request('MANUAL_DISPATCH') }),
    ]);
    expect((await escalate(same.deps, SCOPE, REQUEST_ID, 'FIXTURE_ESCALATION')).ok).toBe(true);
    expect(same.seen).toHaveLength(2);
    expect(same.seen[1]?.headers['idempotency-key']).toBe(same.seen[0]?.headers['idempotency-key']);

    const gone = await setup([
      problem(503, 'AUTH_AUTHORIZER_UNAVAILABLE'),
      ok({ request: request('MANUAL_DISPATCH') }),
    ]);
    const result = await escalate(
      { ...gone.deps, sleep: () => gone.session.signOut() },
      SCOPE,
      REQUEST_ID,
      'FIXTURE_ESCALATION',
    );
    expect(result.ok).toBe(false);
    expect(gone.seen).toHaveLength(1);
  });
});

describe('the reads (D-3)', () => {
  it('the list is one GET with no query and no key', async () => {
    const { deps, seen } = await setup([ok({ exceptions: [exception()] })]);
    const result = await readExceptions(deps);
    expect(result.ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual([
      'GET',
      'https://api.example.test/api/v1/manage/dispatch-exceptions',
    ]);
    expect(seen[0]?.headers['idempotency-key']).toBeUndefined();
  });

  it('the workbench reads the one request, its candidates and its work orders, never the list (G-OPSW-006-2)', async () => {
    const { deps, seen } = await setup([
      ok(exception({ state: 'ASSIGNED', version: 9 })),
      ok({ candidates: [candidate()] }),
      ok({ work_orders: [workOrder()] }),
    ]);
    const result = await readDispatchWorkbench(deps, REQUEST_ID, true);
    expect(result.ok ? result.data.request : 'refused').toEqual(
      exception({ state: 'ASSIGNED', version: 9 }),
    );
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      `GET ${BASE}`,
      `GET ${BASE}/candidates`,
      `GET ${BASE}/work-orders`,
    ]);
    for (const read of seen) expect(read.headers['idempotency-key']).toBeUndefined();
  });

  it('one failed read fails the whole workbench: an unknown request, and each of the three', async () => {
    const unknown = () => problem(404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
    const down = () => problem(500, 'INTERNAL_UNEXPECTED');
    const answers = [
      () => ok(exception()),
      () => ok({ candidates: [] }),
      () => ok({ work_orders: [] }),
    ];
    const missing = await setup([unknown(), unknown(), ok({ work_orders: [] })]);
    const refused = await readDispatchWorkbench(missing.deps, REQUEST_ID, true);
    expect(refused.ok ? 'ok' : refused.refusal.id).toBe('request_not_found');
    for (let failing = 0; failing < answers.length; failing += 1) {
      const { deps } = await setup(answers.map((answer, i) => (i === failing ? down() : answer())));
      expect((await readDispatchWorkbench(deps, REQUEST_ID, true)).ok, String(failing)).toBe(false);
    }
  });

  it('only the work orders may be hidden from an account: the same refusal of another read, and any other failure of this one, fail the workbench (G-OPSW-006-6)', async () => {
    const forbidden = () => problem(403, 'AUTH_FORBIDDEN');
    const readable = [() => ok(exception()), () => ok({ candidates: [candidate()] })];
    const agent = await setup([...readable.map((answer) => answer()), forbidden()]);
    const result = await readDispatchWorkbench(agent.deps, REQUEST_ID, true);
    expect(result.ok ? result.data : 'refused').toEqual({
      request: exception(),
      candidates: [candidate()],
      workOrders: 'not_permitted',
    });
    // without the key the work orders are never asked for (review of #839)
    const without = await setup(readable.map((answer) => answer()));
    const quiet = await readDispatchWorkbench(without.deps, REQUEST_ID, false);
    expect(quiet.ok ? quiet.data.workOrders : 'refused').toBe('not_permitted');
    expect(without.seen).toHaveLength(2);
    for (let refused = 0; refused < readable.length; refused += 1) {
      const answers = [...readable, forbidden];
      const { deps } = await setup(
        answers.map((answer, i) => (i === refused ? forbidden() : answer())),
      );
      const other = await readDispatchWorkbench(deps, REQUEST_ID, true);
      expect(other.ok ? 'ok' : other.refusal.id, String(refused)).toBe('forbidden');
    }
    for (const failure of [
      problem(401, 'AUTH_MULTI_FACTOR_REQUIRED'),
      problem(401, 'AUTH_SESSION_TOO_OLD'),
      problem(403, 'IDENTITY_ACCOUNT_RESTRICTED'),
      problem(403, 'API_CORS_ORIGIN_NOT_ALLOWED'),
      problem(404, 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND'),
      problem(500, 'INTERNAL_UNEXPECTED'),
    ]) {
      const { deps } = await setup([...readable.map((answer) => answer()), failure]);
      expect((await readDispatchWorkbench(deps, REQUEST_ID, true)).ok).toBe(false);
    }
  });
});
