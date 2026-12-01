import type { ApiFailure, ApiResult, WorkOrderCommandResponse } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createFindingIntentStore, type FindingIntent } from './finding-intents';
import {
  FINDINGS_OPERATIONS,
  MAX_DESCRIPTION,
  correctedIds,
  findWorkOrder,
  findingText,
  isRefusal,
  loadFindings,
  parseFindings,
  resolvesFinding,
  resolvesAccept,
  sendAccept,
  sendFinding,
  settleAccept,
  settleFinding,
} from './findings';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const OTHER_REQUEST = '88888888-8888-4888-8888-888888888888';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const OLD_WORK_ORDER = '65555555-6666-4666-8666-666666666666';
const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const OWNER = '44444444-4444-4444-8444-444444444444';
const COMPANY_A = '33333333-3333-4333-8333-333333333333';
const COMPANY_B = '34444444-3333-4333-8333-333333333333';

const failure = (status: number, code: string, details = {}): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details,
    correlationId: 'ref-1',
  } satisfies ApiFailure,
});
const ok = <T>(data: T, status = 200): ApiResult<T> => ({
  ok: true,
  status,
  data,
  replayed: false,
  correlationId: 'c',
});
function scripted(...answers: ApiResult<unknown>[]) {
  const seen: { operation: string; input: Record<string, unknown> }[] = [];
  const queue = [...answers];
  return {
    seen,
    api: {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(queue.shift());
      },
    } as never,
  };
}
const session = {
  withRenewal: <T>(run: () => Promise<T>) => run(),
  // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
  current: () => true,
} as never;

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  work_order_id: WORK_ORDER,
  source_type: 'TECHNICIAN_CONFIRMED',
  description: 'Corroded valve',
  observed_at: '2030-01-05T15:00:00Z',
  supersedes_finding_id: null,
  recorded_at: '2030-01-05T15:01:00Z',
  ...extra,
});
const body = (extra: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  findings: [row(F1), row(F2, { supersedes_finding_id: F1 })],
  work_order_version: 5,
  can_record_finding: true,
  correctable_finding_ids: [F2],
  can_accept_work_order: false,
  ...extra,
});

describe('the read (D-3, D-4): an allowlist that decides nothing', () => {
  it('reads the findings, the version and what the server says may be recorded now', () => {
    const answer = parseFindings(body(), WORK_ORDER);
    if (answer.kind !== 'findings') throw new Error('expected findings');
    expect(answer.view).toEqual({
      workOrderId: WORK_ORDER,
      findings: [
        {
          id: F1,
          text: 'Corroded valve',
          observedAt: '2030-01-05T15:00:00Z',
          recordedAt: '2030-01-05T15:01:00Z',
          corrects: null,
        },
        {
          id: F2,
          text: 'Corroded valve',
          observedAt: '2030-01-05T15:00:00Z',
          recordedAt: '2030-01-05T15:01:00Z',
          corrects: F1,
        },
      ],
      version: 5,
      canRecord: true,
      correctable: [F2],
      canAccept: false,
    });
    expect([...correctedIds(answer.view.findings)]).toEqual([F1]);
  });

  it('only the exact boolean true, with a usable version, opens the form; nothing is correctable otherwise', () => {
    for (const extra of [
      { can_record_finding: 'true' },
      { can_record_finding: 1 },
      { can_record_finding: false },
      { work_order_version: 0 },
      { work_order_version: '5' },
      { work_order_version: 1.5 },
    ]) {
      const answer = parseFindings(body(extra), WORK_ORDER);
      if (answer.kind !== 'findings') throw new Error('expected findings');
      expect(answer.view.canRecord, JSON.stringify(extra)).toBe(false);
      expect(answer.view.correctable).toEqual([]);
    }
  });

  it('a correctable id the list does not hold is ignored (never offered)', () => {
    const answer = parseFindings(
      body({ correctable_finding_ids: [F2, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 7] }),
      WORK_ORDER,
    );
    expect(answer.kind === 'findings' ? answer.view.correctable : null).toEqual([F2]);
  });

  it('invariant 1: a row that is not the technician’s own record makes the whole answer unreadable', () => {
    for (const bad of [
      { source_type: 'AI_PRELIMINARY' },
      { source_type: undefined },
      { work_order_id: OLD_WORK_ORDER },
      { description: '' },
      // FIX-TECH-008 review m2: a format character alone is text to the server (accepted); blank is not
      { description: ' \n ' },
      { observed_at: 'yesterday' },
      { supersedes_finding_id: 'x' },
      { id: 'x' },
    ]) {
      expect(
        parseFindings(body({ findings: [row(F1, bad)] }), WORK_ORDER),
        JSON.stringify(bad),
      ).toEqual({ kind: 'unreadable' });
    }
    expect(parseFindings(body({ work_order_id: OLD_WORK_ORDER }), WORK_ORDER).kind).toBe(
      'unreadable',
    );
    expect(parseFindings(null, WORK_ORDER).kind).toBe('unreadable');
    expect(parseFindings(body({ findings: 'x' }), WORK_ORDER).kind).toBe('unreadable');
  });

  it('keeps the person’s line breaks, removes every other control or format character', () => {
    expect(findingText('Line one\nLine two\tend')).toBe('Line one\nLine two\tend');
    expect(findingText('a‮b​c\u0007d')).toBe('abcd');
    expect(findingText('   ')).toBeUndefined();
    expect(findingText(42)).toBeUndefined();
  });

  it('FIX-TECH-008 review m2: a finding the server holds is read by its count (code points), never refused for format characters', () => {
    const emoji = '\u{1F527}';
    for (const words of [emoji.repeat(MAX_DESCRIPTION), '\u200b']) {
      const answer = parseFindings(
        body({ findings: [row(F1, { description: words })] }),
        WORK_ORDER,
      );
      expect(answer.kind).toBe('findings');
    }
    expect(
      parseFindings(
        body({ findings: [row(F1, { description: emoji.repeat(MAX_DESCRIPTION + 1) })] }),
        WORK_ORDER,
      ),
    ).toEqual({ kind: 'unreadable' });
  });

  it('a 403 or 404 is the neutral refusal; any other failure stays a failure', async () => {
    for (const refused of [
      failure(403, 'AUTH_FORBIDDEN'),
      failure(404, 'SERVICE_WORK_ORDER_NOT_FOUND'),
    ]) {
      const answer = await loadFindings(scripted(refused).api, WORK_ORDER, 'c');
      expect(answer.ok && answer.data).toEqual({ kind: 'refused' });
    }
    const down = await loadFindings(
      scripted(failure(503, 'DATABASE_UNAVAILABLE')).api,
      WORK_ORDER,
      'c',
    );
    expect(down.ok).toBe(false);
  });
});

describe('finding the work order (D-2): the caller’s own lists, in the server’s order', () => {
  const memberships = (...ids: string[]) =>
    ok({
      user_id: 'u',
      memberships: ids.map((id) => ({
        organization_membership_id: 'm',
        organization_id: id,
        started_at: '2026-11-01T00:00:00Z',
        role_keys: [],
      })),
    });
  const me = (contractor: string) =>
    ok({
      id: `t-${contractor}`,
      contractor_id: contractor,
      status: 'ACTIVE',
      status_changed_at: '2026-11-02T00:00:00Z',
      version: 1,
      service_profile_approved: true,
    });
  const company = ok({ id: 'x', legal_name: 'Acme', version: 1 });
  const order = (id: string, request: string) => ({
    id,
    service_request_id: request,
    state: 'ANY',
    state_changed_at: '2030-01-01T00:00:00Z',
    version: 1,
  });

  it('takes the FIRST work order of the request as the server lists it (newest first); one list per company', async () => {
    const { api, seen } = scripted(
      memberships(COMPANY_A),
      me(COMPANY_A),
      company,
      ok({
        work_orders: [
          order(WORK_ORDER, REQUEST),
          order(OLD_WORK_ORDER, REQUEST),
          order(F1, OTHER_REQUEST),
        ],
      }),
    );
    const found = await findWorkOrder(api, REQUEST, 'c');
    expect(found.ok && found.data).toEqual({ kind: 'found', workOrderId: WORK_ORDER, userId: 'u' });
    expect(seen.map((s) => s.operation)).toEqual([
      'getOrganizationMemberships',
      'getMyTechnician',
      'getContractor',
      'listMyWorkOrders',
    ]);
    expect(seen[3]?.input).toMatchObject({ params: { contractorId: COMPANY_A } });
  });

  it('a refused list is "none there"; the next company is asked; none anywhere is absent', async () => {
    const { api, seen } = scripted(
      memberships(COMPANY_A, COMPANY_B),
      me(COMPANY_A),
      company,
      me(COMPANY_B),
      company,
      failure(403, 'AUTH_FORBIDDEN'),
      ok({ work_orders: [order(F1, OTHER_REQUEST)] }),
    );
    const found = await findWorkOrder(api, REQUEST, 'c');
    expect(found.ok && found.data).toEqual({ kind: 'absent', userId: 'u' });
    expect(seen.filter((s) => s.operation === 'listMyWorkOrders')).toHaveLength(2);
  });

  it('no technician record is absent; an outage is the failure, never "absent"', async () => {
    const none = await findWorkOrder(
      scripted(memberships(COMPANY_A), failure(404, 'SUPPLY_TECHNICIAN_NOT_FOUND')).api,
      REQUEST,
      'c',
    );
    expect(none.ok && none.data).toEqual({ kind: 'absent', userId: 'u' });
    const down = await findWorkOrder(
      scripted(memberships(COMPANY_A), me(COMPANY_A), company, failure(503, 'DATABASE_UNAVAILABLE'))
        .api,
      REQUEST,
      'c',
    );
    expect(down.ok).toBe(false);
  });
});

const answerOf = (state: string, code = 'X', details = {}) =>
  ({
    ok: false,
    state,
    failure: {
      kind: 'api',
      status: 409,
      code,
      message: 'm',
      retryable: false,
      details,
      correlationId: 'ref-9',
    },
    intent: { idempotencyKey: 'k', correlationId: 'c' },
  }) as never;

describe('the settle table (plan section 3)', () => {
  it('a 200 (first answer or replay) is saved', () => {
    expect(
      settleFinding({
        ok: true,
        data: { work_order: {} } as WorkOrderCommandResponse,
        replayed: true,
        intent: { idempotencyKey: 'k', correlationId: 'c' },
      }),
    ).toEqual({ kind: 'saved' });
  });

  it.each([
    ['forbidden', 'AUTH_FORBIDDEN', {}, 'forbidden'],
    ['not_found', 'SERVICE_WORK_ORDER_NOT_FOUND', {}, 'forbidden'],
    ['conflict', 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE', { record: 'finding' }, 'not_now'],
    [
      'conflict',
      'SERVICE_PRECONDITION_NOT_MET',
      { precondition: 'ROW_ALREADY_SUPERSEDED' },
      'correction_stale',
    ],
    [
      'conflict',
      'SERVICE_PRECONDITION_NOT_MET',
      { precondition: 'SUPERSEDED_ROW_UNKNOWN' },
      'correction_stale',
    ],
    ['conflict', 'SERVICE_PRECONDITION_NOT_MET', { precondition: 'OTHER' }, 'changed'],
    ['conflict', 'VERSION_CONFLICT', {}, 'changed'],
    ['conflict', 'SERVICE_WRITE_CONFLICT', {}, 'changed'],
    ['key_reused', 'IDEMPOTENCY_KEY_REUSED', {}, 'key_reused'],
    ['conflict', 'SERVICE_IDEMPOTENCY_MISMATCH', {}, 'key_reused'],
    ['validation', 'SERVICE_REQUEST_INVALID', {}, 'invalid'],
    ['unavailable', 'SERVICE_PORT_UNAVAILABLE', {}, 'not_delivered'],
    ['rate_limited', 'RATE_LIMITED', {}, 'not_delivered'],
    ['session_expired', 'AUTH_REQUIRED', {}, 'not_delivered'],
    ['unavailable', 'DATABASE_COMMIT_UNKNOWN', {}, 'unconfirmed'],
    ['timeout', 'API_REQUEST_TIMEOUT', {}, 'unconfirmed'],
    ['offline', 'X', {}, 'unconfirmed'],
    ['in_progress', 'IDEMPOTENCY_REQUEST_IN_PROGRESS', {}, 'unconfirmed'],
    ['unexpected', 'X', {}, 'unconfirmed'],
  ])('%s %s %j -> %s', (state, code, details, kind) => {
    expect(settleFinding(answerOf(state, code, details)).kind).toBe(kind);
  });

  it('the precondition reason is read as an own field only', () => {
    expect(
      settleFinding(
        answerOf(
          'conflict',
          'SERVICE_PRECONDITION_NOT_MET',
          JSON.parse('{"__proto__": {"precondition": "ROW_ALREADY_SUPERSEDED"}}') as object,
        ),
      ).kind,
    ).toBe('changed');
  });

  it('only a definitive answer resolves the key; every definitive refusal keeps the text', () => {
    expect(resolvesFinding({ kind: 'unconfirmed' })).toBe(false);
    expect(resolvesFinding({ kind: 'not_delivered' })).toBe(false);
    for (const kind of [
      'saved',
      'forbidden',
      'not_now',
      'correction_stale',
      'changed',
      'key_reused',
    ] as const) {
      expect(resolvesFinding({ kind }), kind).toBe(true);
    }
    expect(resolvesFinding({ kind: 'invalid', fields: [] })).toBe(true);
    expect(isRefusal({ kind: 'saved' })).toBe(false);
    expect(isRefusal({ kind: 'forbidden' })).toBe(true);
    expect(isRefusal({ kind: 'unconfirmed' })).toBe(false);
  });
});

describe('the send (D-6): one key per intent, the stored body unchanged on every retry', () => {
  const store = createFindingIntentStore(undefined);
  const begun = store.begin(REQUEST, OWNER, WORK_ORDER, 'record', {
    expected_version: 5,
    description: 'Corroded valve',
    observed_at: '2030-01-05T15:00:00.000Z',
    supersedes_finding_id: F1,
  });
  const intent = (begun as { intent: FindingIntent }).intent;

  it('calls recordTechnicianFinding with the stored body and key; a retried timeout keeps both', async () => {
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    const outcome = await sendFinding(api, session, intent, { sleep: () => Promise.resolve() });
    expect(outcome.ok).toBe(true);
    expect(FINDINGS_OPERATIONS).toEqual([
      'listMyWorkOrders',
      'getTechnicianFindings',
      'recordTechnicianFinding',
      'acceptWorkOrder',
    ]);
    expect(seen.map((s) => s.operation)).toEqual([
      'recordTechnicianFinding',
      'recordTechnicianFinding',
    ]);
    for (const call of seen) {
      expect(call.input).toEqual({
        params: { workOrderId: WORK_ORDER },
        body: {
          expected_version: 5,
          description: 'Corroded valve',
          observed_at: '2030-01-05T15:00:00.000Z',
          supersedes_finding_id: F1,
        },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      });
    }
  });
});

describe('accepting the work order (lead ruling on G-TECH-007-1)', () => {
  it('only the exact boolean true (with a usable version) offers the accept', () => {
    const yes = parseFindings(body({ can_accept_work_order: true }), WORK_ORDER);
    expect(yes.kind === 'findings' && yes.view.canAccept).toBe(true);
    for (const extra of [
      { can_accept_work_order: 'true' },
      { can_accept_work_order: 1 },
      { can_accept_work_order: true, work_order_version: 0 },
      {},
    ]) {
      const answer = parseFindings(body(extra), WORK_ORDER);
      expect(answer.kind === 'findings' && answer.view.canAccept, JSON.stringify(extra)).toBe(
        false,
      );
    }
  });

  it('sends acceptWorkOrder with the stored version and key on every retry', async () => {
    const store = createFindingIntentStore(undefined);
    const begun = store.begin(REQUEST, OWNER, WORK_ORDER, 'accept', { expected_version: 2 });
    const intent = (begun as { intent: FindingIntent }).intent;
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    const outcome = await sendAccept(api, session, intent, { sleep: () => Promise.resolve() });
    expect(outcome.ok).toBe(true);
    expect(seen).toHaveLength(2);
    for (const call of seen) {
      expect(call.operation).toBe('acceptWorkOrder');
      expect(call.input).toEqual({
        params: { workOrderId: WORK_ORDER },
        body: { expected_version: 2 },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      });
    }
  });

  it.each([
    ['forbidden', 'AUTH_FORBIDDEN', 'accept_forbidden'],
    ['not_found', 'SERVICE_WORK_ORDER_NOT_FOUND', 'accept_forbidden'],
    ['conflict', 'VERSION_CONFLICT', 'accept_changed'],
    ['conflict', 'SERVICE_INVALID_STATE_TRANSITION', 'accept_changed'],
    ['validation', 'SERVICE_REQUEST_INVALID', 'accept_invalid'],
    ['unavailable', 'SERVICE_PORT_UNAVAILABLE', 'accept_not_delivered'],
    ['session_expired', 'AUTH_REQUIRED', 'accept_not_delivered'],
    ['unavailable', 'DATABASE_COMMIT_UNKNOWN', 'accept_unconfirmed'],
    ['timeout', 'API_REQUEST_TIMEOUT', 'accept_unconfirmed'],
    ['in_progress', 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'accept_unconfirmed'],
  ])('%s %s -> %s', (state, code, kind) => {
    expect(settleAccept(answerOf(state, code)).kind).toBe(kind);
  });

  it('a 200 (first answer or replay) is started; only a definitive answer resolves the key', () => {
    expect(
      settleAccept({
        ok: true,
        data: { work_order: {} } as WorkOrderCommandResponse,
        replayed: true,
        intent: { idempotencyKey: 'k', correlationId: 'c' },
      }).kind,
    ).toBe('accept_started');
    expect(resolvesAccept({ kind: 'accept_unconfirmed' })).toBe(false);
    expect(resolvesAccept({ kind: 'accept_not_delivered' })).toBe(false);
    expect(resolvesAccept({ kind: 'accept_changed' })).toBe(true);
  });
});

describe('review m3 and m4: the named fields, the text limit, a reused key', () => {
  it('a 400 names the fields the server named that a person can act on (own field only)', () => {
    expect(
      settleFinding(
        answerOf('validation', 'SERVICE_REQUEST_INVALID', {
          fields: ['description', 'expected_version', 'description', 7],
        }),
      ),
    ).toEqual({ kind: 'invalid', fields: ['description'] });
    expect(settleFinding(answerOf('validation', 'SERVICE_REQUEST_INVALID', {}))).toEqual({
      kind: 'invalid',
      fields: [],
    });
    expect(
      settleFinding(
        answerOf(
          'validation',
          'SERVICE_REQUEST_INVALID',
          JSON.parse('{"__proto__": {"fields": ["description"]}}') as object,
        ),
      ),
    ).toEqual({ kind: 'invalid', fields: [] });
  });

  it('the text limit EQUALS the request bound of the published contract, so it cannot drift', () => {
    const contract = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: {
        schemas: Record<string, { properties: Record<string, { maxLength?: number }> }>;
      };
    };
    const { schemas } = contract.components;
    expect(schemas.TechnicianFindingRequest?.properties.description?.maxLength).toBe(
      MAX_DESCRIPTION,
    );
  });

  it('an accept with a reused key is its own neutral answer', () => {
    expect(settleAccept(answerOf('key_reused', 'IDEMPOTENCY_KEY_REUSED')).kind).toBe(
      'accept_key_reused',
    );
  });
});
