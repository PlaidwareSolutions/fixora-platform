import type { ApiFailure, ApiResult, WorkOrderCommandResponse } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type PartIntent, createPartIntentStore } from './part-intents';
import {
  MAX_DESCRIPTION,
  MAX_DETAIL,
  MAX_QUANTITY,
  PARTS_OPERATIONS,
  correctedIds,
  detailProblem,
  detailValue,
  isRefusal,
  loadParts,
  parseParts,
  readQuantity,
  resolvesPart,
  sendPart,
  settlePart,
} from './parts';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const P3 = '23333333-2222-4222-8222-222222222222';
const OWNER = '44444444-4444-4444-8444-444444444444';

const failure = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details: {},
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
const session = { withRenewal: <T>(run: () => Promise<T>) => run() } as never;

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  work_order_id: WORK_ORDER,
  work_task_id: null,
  description: 'P-trap, 1.5 inch',
  manufacturer: 'Acme',
  model_number: null,
  serial_number: null,
  quantity: 2,
  installed_at: '2030-01-05T15:00:00Z',
  supersedes_installed_part_id: null,
  ...extra,
});
const body = (extra: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  parts: [row(P1), row(P2, { supersedes_installed_part_id: P1, quantity: 1 })],
  work_order_version: 7,
  can_record_part: true,
  correctable_part_ids: [P2],
  ...extra,
});

describe('the read (D-3): an allowlist that decides nothing', () => {
  it('reads the parts in the server order, the version and what the server says may be done now', () => {
    const answer = parseParts(body(), WORK_ORDER);
    expect(answer).toEqual({
      kind: 'parts',
      view: {
        workOrderId: WORK_ORDER,
        parts: [
          {
            id: P1,
            description: 'P-trap, 1.5 inch',
            quantity: 2,
            manufacturer: 'Acme',
            modelNumber: null,
            serialNumber: null,
            installedAt: '2030-01-05T15:00:00Z',
            corrects: null,
          },
          {
            id: P2,
            description: 'P-trap, 1.5 inch',
            quantity: 1,
            manufacturer: 'Acme',
            modelNumber: null,
            serialNumber: null,
            installedAt: '2030-01-05T15:00:00Z',
            corrects: P1,
          },
        ],
        version: 7,
        canRecord: true,
        correctable: [P2],
      },
    });
    if (answer.kind === 'parts') expect(correctedIds(answer.view.parts)).toEqual(new Set([P1]));
  });

  it('only the exact boolean true, with a usable version, opens the form; nothing is correctable otherwise', () => {
    for (const extra of [
      { can_record_part: 'true' },
      { can_record_part: 1 },
      { can_record_part: false },
      { work_order_version: 0 },
      { work_order_version: '7' },
    ]) {
      const answer = parseParts(body(extra), WORK_ORDER);
      expect(answer.kind === 'parts' && answer.view.canRecord, JSON.stringify(extra)).toBe(false);
      expect(answer.kind === 'parts' && answer.view.correctable, JSON.stringify(extra)).toEqual([]);
    }
  });

  it('a correctable id the list does not hold is never offered', () => {
    const answer = parseParts(body({ correctable_part_ids: [P3, P2, 'x'] }), WORK_ORDER);
    expect(answer.kind === 'parts' && answer.view.correctable).toEqual([P2]);
  });

  it('OD-W5-04: no money field is copied, even when a body carries one', () => {
    const answer = parseParts(
      body({ parts: [row(P1, { price: { total: 100 } })], price: 1 }),
      WORK_ORDER,
    );
    expect(JSON.stringify(answer)).not.toMatch(/price|total|amount/);
  });

  it.each([
    ['another work order', body({ work_order_id: P3 })],
    ['a row of another work order', body({ parts: [row(P1, { work_order_id: P3 })] })],
    ['a missing description', body({ parts: [row(P1, { description: undefined })] })],
    ['a blank description', body({ parts: [row(P1, { description: '  ' })] })],
    ['a zero quantity', body({ parts: [row(P1, { quantity: 0 })] })],
    ['a fractional quantity', body({ parts: [row(P1, { quantity: 1.5 })] })],
    ['a bad time', body({ parts: [row(P1, { installed_at: 'soon' })] })],
    ['an over-long maker', body({ parts: [row(P1, { manufacturer: 'x'.repeat(201) })] })],
    [
      'a correction of an unlisted part',
      body({ parts: [row(P2, { supersedes_installed_part_id: P1 })] }),
    ],
    ['a bad task id', body({ parts: [row(P1, { work_task_id: 'x' })] })],
    ['no list', body({ parts: undefined })],
  ])('%s makes the whole answer unreadable (nothing is dropped silently)', (_name, raw) => {
    expect(parseParts(raw, WORK_ORDER)).toEqual({ kind: 'unreadable' });
  });

  it('a part the server holds is read by its count (code points); format characters are removed for display', () => {
    const emoji = '\u{1F527}';
    const answer = parseParts(
      body({ parts: [row(P1, { description: emoji.repeat(MAX_DESCRIPTION) })] }),
      WORK_ORDER,
    );
    expect(answer.kind).toBe('parts');
    const marked = parseParts(
      body({ parts: [row(P1, { description: 'A‮valve', serial_number: 'SN​1' })] }),
      WORK_ORDER,
    );
    expect(marked.kind === 'parts' && marked.view.parts[0]?.description).toBe('Avalve');
    expect(marked.kind === 'parts' && marked.view.parts[0]?.serialNumber).toBe('SN1');
  });

  it('one call; a 403 or 404 is the neutral refusal; any other failure stays a failure', async () => {
    const read = scripted(ok(body()));
    await loadParts(read.api, WORK_ORDER, 'c');
    expect(read.seen).toEqual([
      {
        operation: 'getInstalledPartsAsTechnician',
        input: { params: { workOrderId: WORK_ORDER }, correlationId: 'c' },
      },
    ]);
    for (const status of [403, 404]) {
      const { api } = scripted(failure(status, 'AUTH_FORBIDDEN'));
      const answer = await loadParts(api, WORK_ORDER, 'c');
      expect(answer.ok && answer.data).toEqual({ kind: 'refused' });
    }
    const { api } = scripted(failure(503, 'SERVICE_PORT_UNAVAILABLE'));
    expect((await loadParts(api, WORK_ORDER, 'c')).ok).toBe(false);
  });
});

describe('the form checks, by the server bounds', () => {
  it('a quantity is a whole number from 1 to the contract maximum, digits only', () => {
    expect(readQuantity('3')).toEqual({ quantity: 3 });
    expect(readQuantity(' 12 ')).toEqual({ quantity: 12 });
    expect(readQuantity(String(MAX_QUANTITY))).toEqual({ quantity: MAX_QUANTITY });
    expect(readQuantity('')).toEqual({ problem: 'missing' });
    for (const typed of ['0', '-1', '1.5', '1e3', 'two', '+2', '٣']) {
      expect(readQuantity(typed), typed).toEqual({ problem: 'not_whole' });
    }
    expect(readQuantity(String(MAX_QUANTITY + 1))).toEqual({ problem: 'too_large' });
  });

  it('an optional detail is absent when only spaces are typed, else sent exactly as typed and counted in code points', () => {
    expect(detailValue('   ')).toBeNull();
    expect(detailValue('')).toBeNull();
    expect(detailValue(' SN-1 ')).toBe(' SN-1 ');
    expect(detailProblem('\u{1F527}'.repeat(MAX_DETAIL))).toBeUndefined();
    expect(detailProblem('\u{1F527}'.repeat(MAX_DETAIL + 1))).toBe('too_long');
    expect(detailProblem('   ')).toBeUndefined();
  });

  it('the bounds EQUAL the request bounds of the published contract, so they cannot drift', () => {
    const contract = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: {
        schemas: Record<
          string,
          { properties: Record<string, { maxLength?: number; minimum?: number }> }
        >;
      };
    };
    const request = contract.components.schemas.InstalledPartRequest?.properties;
    expect(request?.description?.maxLength).toBe(MAX_DESCRIPTION);
    for (const field of ['manufacturer', 'model_number', 'serial_number']) {
      expect(request?.[field]?.maxLength, field).toBe(MAX_DETAIL);
    }
    expect(request?.quantity?.minimum).toBe(1);
    // the server's own upper bound (`recordInstalledPartCommand`: at most 2_147_483_647)
    const command = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../../domains/service-execution/src/application/commands/technician-commands.ts',
      ),
      'utf8',
    );
    expect(command).toMatch(/input\.quantity > 2_147_483_647/);
    expect(MAX_QUANTITY).toBe(2_147_483_647);
    // no money field on the request or the answer (OD-W5-04)
    expect(Object.keys(request ?? {}).join(' ')).not.toMatch(/price|cost|amount/);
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
  it('a 201 (first answer or replay) is saved', () => {
    expect(
      settlePart({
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
    ['conflict', 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE', { record: 'installedPart' }, 'not_now'],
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
    ['conflict', 'SERVICE_SCOPE_APPROVAL_REQUIRED', {}, 'changed'],
    ['conflict', 'VERSION_CONFLICT', {}, 'changed'],
    ['key_reused', 'IDEMPOTENCY_KEY_REUSED', {}, 'key_reused'],
    ['conflict', 'SERVICE_IDEMPOTENCY_MISMATCH', {}, 'key_reused'],
    ['validation', 'SERVICE_REQUEST_INVALID', {}, 'invalid'],
    ['unavailable', 'SERVICE_PORT_UNAVAILABLE', {}, 'not_delivered'],
    ['rate_limited', 'RATE_LIMITED', {}, 'not_delivered'],
    ['session_expired', 'AUTH_REQUIRED', {}, 'not_delivered'],
    ['provider_unavailable', 'AUTH_PROVIDER_UNAVAILABLE', {}, 'not_delivered'],
    ['not_registered', 'API_ACTOR_NOT_REGISTERED', {}, 'refused'],
    ['unavailable', 'DATABASE_COMMIT_UNKNOWN', {}, 'unconfirmed'],
    ['timeout', 'API_REQUEST_TIMEOUT', {}, 'unconfirmed'],
    ['offline', 'X', {}, 'unconfirmed'],
    ['in_progress', 'IDEMPOTENCY_REQUEST_IN_PROGRESS', {}, 'unconfirmed'],
    ['unexpected', 'X', {}, 'unconfirmed'],
    ['account_restricted', 'IDENTITY_ACCOUNT_RESTRICTED', {}, 'failed'],
  ])('%s %s %j -> %s', (state, code, details, kind) => {
    expect(settlePart(answerOf(state, code, details)).kind).toBe(kind);
  });

  it('the precondition reason is read as an own field only', () => {
    expect(
      settlePart(
        answerOf(
          'conflict',
          'SERVICE_PRECONDITION_NOT_MET',
          JSON.parse('{"__proto__": {"precondition": "ROW_ALREADY_SUPERSEDED"}}') as object,
        ),
      ).kind,
    ).toBe('changed');
  });

  it('a 400 names only the fields the server named that a person can act on', () => {
    expect(
      settlePart(
        answerOf('validation', 'SERVICE_REQUEST_INVALID', {
          fields: ['quantity', 'installed_at', 'quantity', 'price', 7],
        }),
      ),
    ).toEqual({ kind: 'invalid', fields: ['quantity', 'installed_at'] });
  });

  it('only a definitive answer resolves the key; an unknown answer keeps it; a refusal keeps the words', () => {
    for (const kind of ['unconfirmed', 'not_delivered'] as const) {
      expect(resolvesPart({ kind }), kind).toBe(false);
    }
    expect(resolvesPart({ kind: 'failed', state: 'x', reference: 'r' })).toBe(false);
    for (const kind of [
      'saved',
      'forbidden',
      'not_now',
      'correction_stale',
      'changed',
      'key_reused',
      'refused',
    ] as const) {
      expect(resolvesPart({ kind }), kind).toBe(true);
    }
    expect(resolvesPart({ kind: 'invalid', fields: [] })).toBe(true);
    expect(isRefusal({ kind: 'saved' })).toBe(false);
    expect(isRefusal({ kind: 'forbidden' })).toBe(true);
    expect(isRefusal({ kind: 'unconfirmed' })).toBe(false);
  });
});

describe('the send (D-6): one key per intent, the stored body unchanged on every retry', () => {
  const store = createPartIntentStore(undefined);
  const begun = store.begin(REQUEST, OWNER, WORK_ORDER, 'record', {
    expected_version: 7,
    description: 'P-trap',
    quantity: 2,
    installed_at: '2030-01-05T15:00:00.000Z',
    manufacturer: 'Acme',
    model_number: null,
    serial_number: null,
    supersedes_installed_part_id: P1,
  });
  const intent = (begun as { intent: PartIntent }).intent;

  it('calls recordInstalledPart with exactly the contract fields, the stored body and key; a retried timeout keeps both', async () => {
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }, 201),
    );
    const outcome = await sendPart(api, session, intent, { sleep: () => Promise.resolve() });
    expect(outcome.ok).toBe(true);
    expect(PARTS_OPERATIONS).toEqual(['getInstalledPartsAsTechnician', 'recordInstalledPart']);
    expect(seen.map((s) => s.operation)).toEqual(['recordInstalledPart', 'recordInstalledPart']);
    for (const call of seen) {
      expect(call.input).toEqual({
        params: { workOrderId: WORK_ORDER },
        body: {
          expected_version: 7,
          description: 'P-trap',
          quantity: 2,
          installed_at: '2030-01-05T15:00:00.000Z',
          manufacturer: 'Acme',
          model_number: null,
          serial_number: null,
          supersedes_installed_part_id: P1,
        },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      });
    }
  });
});
