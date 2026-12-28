import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import {
  type CaseDeps,
  addNote,
  assignCase,
  authorizeAction,
  executeAction,
  proposeAction,
  readManualActions,
  closeCase,
  escalateCase,
  readCase,
  readStaff,
  resolveCase,
} from './case-api';
import { caseCopy } from './refusals';

/**
 * The case calls through the real `@fixora/api-client` and the real session controller over a
 * recording `fetch` that answers with the API's envelopes (FIX-OPSW-010 D-1, D-2): the path, query,
 * body and `Idempotency-Key` the server would receive.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };
const QUEUE_ID = '00000701-0000-4000-8000-000000000000';
const OTHER = '22222222-2222-4222-8222-222222222222';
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
  const deps: CaseDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen };
}

const BASE = 'https://api.example.test/api/v1/manage';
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
const answered = (state: string) => ok({ case: summary(state, 4) });

const staffUser = (id: string, role: string, erased = false) => ({
  user_id: id,
  status: 'ACTIVE',
  status_changed_at: '2026-11-01T00:00:00.000Z',
  created_at: '2026-11-01T00:00:00.000Z',
  erased,
  version: 1,
  role_assignments: [
    {
      role_assignment_id: KEY,
      role_key: role,
      role_kind: 'staff',
      scope: { type: 'platform' },
      assigned_at: '2026-11-01T00:00:00.000Z',
    },
  ],
});

describe('the reads (D-1, D-2)', () => {
  it('reads the case by id', async () => {
    const view = {
      case: summary('OPEN', 1),
      current_assignment: null,
      assignments: [],
      escalations: [],
      notes: [],
    };
    const { deps, seen } = await setup([ok(view)]);
    const result = await readCase(deps, CASE_ID);
    expect(result.ok).toBe(true);
    expect([seen[0]?.method, seen[0]?.url]).toEqual(['GET', `${BASE}/ops/cases/${CASE_ID}`]);
  });

  it('reads the ACTIVE holders of each picker role, merged by id, without erased users', async () => {
    const { deps, seen } = await setup([
      ok({ users: [staffUser(ME, 'ops_agent'), staffUser(OTHER, 'ops_agent')], next_after: null }),
      ok({
        users: [staffUser(OTHER, 'platform_admin'), staffUser(KEY, 'platform_admin', true)],
        next_after: null,
      }),
    ]);
    const result = await readStaff(deps);
    if (!result.ok) throw new Error('expected the staff');
    expect(result.data.map((m) => m.user_id)).toEqual([ME, OTHER]);
    const queries = seen.map((s) => Object.fromEntries(new URL(s.url).searchParams));
    expect(queries).toEqual([
      { status: 'ACTIVE', role_key: 'ops_agent' },
      { status: 'ACTIVE', role_key: 'platform_admin' },
    ]);
    expect(seen.every((s) => s.url.startsWith(`${BASE}/users?`))).toBe(true);
  });

  it('a refusal of either staff read refuses the whole list', async () => {
    const { deps } = await setup([
      ok({ users: [staffUser(ME, 'ops_agent')], next_after: null }),
      problem(403, 'AUTH_FORBIDDEN'),
    ]);
    const result = await readStaff(deps);
    expect(result.ok).toBe(false);
  });
});

describe('the commands (D-2): body, version, key', () => {
  it.each([
    [
      'assign',
      (d: CaseDeps) => assignCase(d, CASE_ID, OTHER, 3),
      'assignment',
      { assignee_user_id: OTHER, expected_version: 3 },
    ],
    [
      'escalate',
      (d: CaseDeps) => escalateCase(d, CASE_ID, 'SAFETY_CONCERN', 3),
      'escalations',
      { reason_code: 'SAFETY_CONCERN', expected_version: 3 },
    ],
    [
      'note',
      (d: CaseDeps) => addNote(d, CASE_ID, '  line one\nline two ', 3),
      'notes',
      { body_text: '  line one\nline two ', expected_version: 3 },
    ],
    ['resolve', (d: CaseDeps) => resolveCase(d, CASE_ID, 3), 'resolution', { expected_version: 3 }],
    ['close', (d: CaseDeps) => closeCase(d, CASE_ID, 3), 'closure', { expected_version: 3 }],
  ] as const)(
    '%s posts its body to its path with a key and the bearer',
    async (_n, send, path, body) => {
      const { deps, seen } = await setup([answered('ASSIGNED')]);
      const result = await send(deps);
      expect(result.ok).toBe(true);
      expect([seen[0]?.method, seen[0]?.url]).toEqual([
        'POST',
        `${BASE}/ops/cases/${CASE_ID}/${path}`,
      ]);
      expect(seen[0]?.body).toEqual(body);
      expect(seen[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
      expect(seen[0]?.headers.authorization).toBe('Bearer credential.for.test');
    },
  );

  it('a retried note reuses its key; another note text gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      problem(503, 'DATABASE_UNAVAILABLE'),
      answered('ASSIGNED'),
      answered('ASSIGNED'),
    ]);
    expect((await addNote(deps, CASE_ID, 'first', 3)).ok).toBe(false);
    const keys = seen.map((s) => s.headers['idempotency-key']);
    expect(new Set(keys).size).toBe(1);
    expect((await addNote(deps, CASE_ID, 'first', 3)).ok).toBe(true);
    expect(seen.at(-1)?.headers['idempotency-key']).toBe(keys[0]);
    await addNote(deps, CASE_ID, 'second', 4);
    expect(seen.at(-1)?.headers['idempotency-key']).not.toBe(keys[0]);
  });

  it.each([
    [409, 'OPERATIONS_CASE_ALREADY_ASSIGNED', 'already_assigned', 'refetch'],
    [404, 'OPERATIONS_CASE_NOT_FOUND', 'case_not_found', 'refetch'],
    [409, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED', 'move_not_allowed', 'refetch'],
    [409, 'OPERATIONS_WRITE_CONFLICT', 'move_not_allowed', 'refetch'],
    [409, 'OPERATIONS_CASE_NOT_TAKEN', 'not_taken', 'refetch'],
    [422, 'OPERATIONS_ESCALATION_REASON_UNKNOWN', 'reason_unknown', 'keep'],
    [400, 'OPERATIONS_REQUEST_INVALID', 'write_rejected', 'keep'],
    [409, 'VERSION_CONFLICT', 'conflict', 'refetch'],
    [403, 'AUTH_FORBIDDEN', 'forbidden', 'keep'],
    [401, 'AUTH_MULTI_FACTOR_REQUIRED', 'second_factor', 'second_factor'],
    [422, 'OPERATIONS_WRITE_REJECTED', 'write_rejected', 'keep'],
    [418, 'SOMETHING_NEW', 'refused', 'keep'],
  ] as const)(
    '%s %s is %s (%s), with text of its own and never the server’s',
    async (status, code, id, effect) => {
      const { deps } = await setup([problem(status, code)]);
      const result = await resolveCase(deps, CASE_ID, 1);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.refusal.id).toBe(id);
      expect(result.refusal.effect).toBe(effect);
      const copy = caseCopy(result.refusal.id);
      expect(copy.title.length).toBeGreaterThan(0);
      expect(`${copy.title} ${copy.body}`).not.toContain('SERVER PROSE');
    },
  );
});

const ACTION = '00000a01-0000-4000-8000-000000000000';
const view = {
  id: ACTION,
  action_kind: 'DISPATCH_TAKEOVER',
  target_type: 'SERVICE_REQUEST',
  target_id: '00000301-0000-4000-8000-000000000000',
  reason_code: 'CUSTOMER_REQUEST',
  recorded_input: {},
  state: 'PROPOSED',
  proposed_by_user_id: ME,
  proposed_at: '2026-12-01T09:00:00.000Z',
  authorized_by_user_id: null,
  authorized_at: null,
  execution_started_at: null,
  outcome_code: null,
  finished_at: null,
  version: 1,
};
// a new answer each time: a body is read once
const commandAnswer = (): Response => ok({ manual_action: view, case: summary('ASSIGNED', 4) });

describe('a command that adds something, after an answer that was lost', () => {
  const proposal = {
    kind: 'DISPATCH_TAKEOVER',
    targetType: 'SERVICE_REQUEST',
    targetId: '00000301-0000-4000-8000-000000000000',
    reasonCode: 'CUSTOMER_REQUEST',
  } as const;
  const proposed = (): Response =>
    json(201, { data: { manual_action: view, case: summary('ASSIGNED', 4) }, meta: META });
  const adding = [
    [
      'a note',
      () => answered('ASSIGNED'),
      (deps: CaseDeps, version: number) => addNote(deps, CASE_ID, 'first', version),
    ],
    [
      'a proposal',
      proposed,
      (deps: CaseDeps, version: number) => proposeAction(deps, CASE_ID, proposal, version),
    ],
  ] as const;
  const sentAs = (one: Seen | undefined) => [one?.headers['idempotency-key'], one?.body];

  it.each(adding)(
    '%s is sent again as it was, although the case was read again',
    async (_name, done, add) => {
      const { deps, seen } = await setup([json(200, {}), done(), done()]);
      expect(await add(deps, 3)).toMatchObject({ ok: false, refusal: { id: 'unconfirmed' } });
      expect((await add(deps, 4)).ok).toBe(true);
      expect(sentAs(seen[1])).toEqual(sentAs(seen[0]));
      // it was answered: the same content again is a new request, at the version read now
      await add(deps, 5);
      expect(seen[2]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
      expect(seen[2]?.body).toMatchObject({ expected_version: 5 });
    },
  );

  it.each(adding)(
    '%s that never arrived is refused at its old version, then sent afresh',
    async (_name, done, add) => {
      const { deps, seen } = await setup([json(200, {}), problem(409, 'VERSION_CONFLICT'), done()]);
      await add(deps, 3);
      expect(await add(deps, 4)).toMatchObject({
        ok: false,
        refusal: { id: 'conflict', effect: 'refetch' },
      });
      expect((await add(deps, 4)).ok).toBe(true);
      expect(seen.map((s) => (s.body as { expected_version: number }).expected_version)).toEqual([
        3, 3, 4,
      ]);
      expect(seen[2]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
    },
  );
});

describe('the manual actions (FIX-OPSW-011 D-1 to D-3): the client only asks the server', () => {
  it('reads the history, proposes on the case, authorizes and executes the action by its version', async () => {
    const { deps, seen } = await setup([
      ok({ case_id: CASE_ID, manual_actions: [] }),
      commandAnswer(),
      commandAnswer(),
      json(202, { data: { manual_action: view, case: summary('ASSIGNED', 4) }, meta: META }),
    ]);
    expect((await readManualActions(deps, CASE_ID)).ok).toBe(true);
    await proposeAction(
      deps,
      CASE_ID,
      {
        kind: 'DISPATCH_TAKEOVER',
        targetType: 'SERVICE_REQUEST',
        targetId: '00000301-0000-4000-8000-000000000000',
        reasonCode: 'CUSTOMER_REQUEST',
      },
      3,
    );
    await authorizeAction(deps, CASE_ID, ACTION, 1);
    const executed = await executeAction(deps, CASE_ID, ACTION, 2);
    expect(executed.ok).toBe(true);
    expect(seen.map((s) => [s.method, s.url.replace(BASE, '')])).toEqual([
      ['GET', `/ops/cases/${CASE_ID}/manual-actions`],
      ['POST', `/ops/cases/${CASE_ID}/manual-actions`],
      ['POST', `/ops/manual-actions/${ACTION}/authorization`],
      ['POST', `/ops/manual-actions/${ACTION}/execution`],
    ]);
    expect(seen.map((s) => s.body)).toEqual([
      undefined,
      {
        action_kind: 'DISPATCH_TAKEOVER',
        target_type: 'SERVICE_REQUEST',
        target_id: '00000301-0000-4000-8000-000000000000',
        reason_code: 'CUSTOMER_REQUEST',
        expected_version: 3,
      },
      { expected_version: 1 },
      { expected_version: 2 },
    ]);
    expect(new Set(seen.slice(1).map((s) => s.headers['idempotency-key'])).size).toBe(3);
  });

  it('sends the recorded input only for a kind that has fields (FIX-OPS-006 D-2)', async () => {
    const { deps, seen } = await setup([commandAnswer(), commandAnswer()]);
    const credential = '00000c01-0000-4000-8000-000000000000';
    await proposeAction(
      deps,
      CASE_ID,
      {
        kind: 'CREDENTIAL_REJECT',
        targetType: 'CREDENTIAL',
        targetId: credential,
        reasonCode: 'DOCUMENT_EXPIRED',
        input: { credential_version: 3 },
      },
      3,
    );
    await proposeAction(
      deps,
      CASE_ID,
      {
        kind: 'DISPATCH_TAKEOVER',
        targetType: 'SERVICE_REQUEST',
        targetId: '00000301-0000-4000-8000-000000000000',
        reasonCode: 'CUSTOMER_REQUEST',
        input: {},
      },
      4,
    );
    expect(seen.map((s) => s.body)).toEqual([
      {
        action_kind: 'CREDENTIAL_REJECT',
        target_type: 'CREDENTIAL',
        target_id: credential,
        reason_code: 'DOCUMENT_EXPIRED',
        input: { credential_version: 3 },
        expected_version: 3,
      },
      {
        action_kind: 'DISPATCH_TAKEOVER',
        target_type: 'SERVICE_REQUEST',
        target_id: '00000301-0000-4000-8000-000000000000',
        reason_code: 'CUSTOMER_REQUEST',
        expected_version: 4,
      },
    ]);
  });

  it.each([
    [403, 'OPERATIONS_SECOND_PERSON_REQUIRED', 'second_person', 'keep'],
    [403, 'OPERATIONS_FRESH_SIGN_IN_REQUIRED', 'fresh_sign_in', 'step_up'],
    [409, 'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED', 'action_changed', 'refetch'],
    [404, 'OPERATIONS_MANUAL_ACTION_NOT_FOUND', 'action_not_found', 'refetch'],
    [422, 'OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED', 'target_not_allowed', 'keep'],
    [422, 'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN', 'kind_unknown', 'keep'],
    [409, 'OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN', 'case_not_open', 'refetch'],
    [422, 'OPERATIONS_MANUAL_ACTION_REASON_REQUIRED', 'reason_required', 'keep'],
    [403, 'OPERATIONS_MONEY_AMOUNT_UNNAMED', 'money_unnamed', 'keep'],
  ] as const)('%s %s is %s (%s), in its own words', async (status, code, id, effect) => {
    const { deps } = await setup([problem(status, code)]);
    const result = await authorizeAction(deps, CASE_ID, ACTION, 1);
    if (result.ok) throw new Error('expected a refusal');
    expect([result.refusal.id, result.refusal.effect]).toEqual([id, effect]);
    expect(caseCopy(result.refusal.id).body).not.toContain('SERVER PROSE');
  });

  it('a stale sign-in on execute asks for a fresh one (power action, OD-W8-24 A)', async () => {
    const { deps } = await setup([problem(403, 'AUTH_RECENT_SIGN_IN_REQUIRED')]);
    const result = await executeAction(deps, CASE_ID, ACTION, 2);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal.effect).toBe('step_up');
  });
});
