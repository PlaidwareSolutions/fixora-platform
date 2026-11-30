import type { ApiFailure, ApiResult, WorkOrderCommandResponse } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type PartIntent, createPartIntentStore } from './part-intents';
import {
  type EquipmentItem,
  MAX_CATEGORY,
  MAX_DESCRIPTION,
  MAX_DETAIL,
  MAX_QUANTITY,
  PARTS_OPERATIONS,
  correctedIds,
  detailProblem,
  detailValue,
  equipmentLabel,
  isRefusal,
  listedItem,
  loadEquipment,
  loadParts,
  offeredEquipment,
  offeredItem,
  parseEquipment,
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
const session = {
  withRenewal: <T>(run: () => Promise<T>) => run(),
  // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
  current: () => true,
} as never;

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
  equipment_id: null,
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
            equipmentId: null,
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
            equipmentId: null,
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
  it('a 200 (first answer or replay) is saved', () => {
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
    equipment_id: null,
  });
  const intent = (begun as { intent: PartIntent }).intent;

  it('calls recordInstalledPart with exactly the contract fields, the stored body and key; a retried timeout keeps both', async () => {
    const { api, seen } = scripted(
      { ok: false, failure: { kind: 'timeout', correlationId: 'x' } },
      ok({ work_order: { id: WORK_ORDER } }),
    );
    const outcome = await sendPart(api, session, intent, { sleep: () => Promise.resolve() });
    expect(outcome.ok).toBe(true);
    expect(PARTS_OPERATIONS).toEqual([
      'getInstalledPartsAsTechnician',
      'recordInstalledPart',
      'listTechnicianPropertyEquipment',
    ]);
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

const E1 = 'eeeeeeee-1111-4111-8111-111111111111';
const E2 = 'eeeeeeee-2222-4222-8222-222222222222';
const E3 = 'eeeeeeee-3333-4333-8333-333333333333';
const list = (equipment: unknown, extra: Record<string, unknown> = {}) => ({
  request_id: REQUEST,
  equipment,
  systems: [{ category_key: 'heating_cooling' }],
  ...extra,
});
const item = (equipment_id: string, category_key: string | null) => ({
  equipment_id,
  category_key,
});

describe('FIX-SVC-008 Part B: the equipment list (D-4) and the stored reference (D-7)', () => {
  it('U-1 parseEquipment is an allowlist: only id, number and category, numbers 1-based in server order, systems never copied', () => {
    const answer = parseEquipment(
      list([item(E1, null), { ...item(E2, 'furnace'), model: 'X1', serial: 'S' }, item(E3, null)]),
      REQUEST,
    );
    expect(answer).toEqual({
      kind: 'list',
      items: [
        { id: E1, number: 1, category: null },
        { id: E2, number: 2, category: 'furnace' },
        { id: E3, number: 3, category: null },
      ],
    });
    expect(JSON.stringify(answer)).not.toMatch(/systems|heating_cooling|model|serial/);
    expect(parseEquipment(list([]), REQUEST)).toEqual({ kind: 'list', items: [] });
    expect(parseEquipment(list([item(E1, '\u{1F525}'.repeat(MAX_CATEGORY))]), REQUEST).kind).toBe(
      'list',
    );
  });

  it.each([
    ['another request', list([item(E1, null)], { request_id: P3 })],
    ['no request id', list([item(E1, null)], { request_id: undefined })],
    ['a non-array', list({ 0: item(E1, null) })],
    ['an item that is not a record', list([E1])],
    ['a non-UUID id', list([item('x', null)])],
    ['a repeated id (any case)', list([item(E1, null), item(E1.toUpperCase(), 'furnace')])],
    ['an empty category', list([item(E1, '')])],
    ['a blank category', list([item(E1, '  ')])],
    ['a 65-code-point category', list([item(E1, 'x'.repeat(MAX_CATEGORY + 1))])],
    ['a category that is not text', list([item(E1, 7 as never)])],
  ])('U-1 %s makes the whole list unreadable', (_name, raw) => {
    expect(parseEquipment(raw, REQUEST)).toEqual({ kind: 'unreadable' });
  });

  it('U-1 the category bound EQUALS the contract (1 to 64)', () => {
    const contract = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: {
        schemas: Record<
          string,
          {
            properties: {
              equipment: {
                items: { properties: { category_key: { minLength: number; maxLength: number } } };
              };
            };
          }
        >;
      };
    };
    const key =
      contract.components.schemas.TechnicianPropertyEquipmentResponse?.properties.equipment.items
        .properties.category_key;
    expect(key?.minLength).toBe(1);
    expect(key?.maxLength).toBe(MAX_CATEGORY);
  });

  it('U-2 equipmentLabel is built from the number and the server category only', () => {
    expect(equipmentLabel({ id: E2, number: 2, category: 'furnace' })).toBe(
      'Equipment item 2, furnace',
    );
    expect(equipmentLabel({ id: E1, number: 1, category: null })).toBe('Equipment item 1');
    // the id is never part of a label
    expect(equipmentLabel({ id: E2, number: 7, category: 'water_heater' })).not.toContain(E2);
  });

  it('U-3 parseParts reads equipment_id (null or an id); missing or malformed makes the whole answer unreadable', () => {
    const named = parseParts(body({ parts: [row(P1, { equipment_id: E2 })] }), WORK_ORDER);
    expect(named.kind === 'parts' && named.view.parts[0]?.equipmentId).toBe(E2);
    for (const bad of [undefined, 'x', 7, '']) {
      expect(
        parseParts(body({ parts: [row(P1, { equipment_id: bad })] }), WORK_ORDER),
        String(bad),
      ).toEqual({ kind: 'unreadable' });
    }
  });

  it('U-5 loadEquipment: one call by the request id; 403, 404 and any 409 are not listed; 503 stays a failure', async () => {
    const read = scripted(ok(list([item(E1, 'furnace')])));
    const answer = await loadEquipment(read.api, REQUEST, 'c');
    expect(read.seen).toEqual([
      {
        operation: 'listTechnicianPropertyEquipment',
        input: { params: { requestId: REQUEST }, correlationId: 'c' },
      },
    ]);
    expect(answer.ok && answer.data.kind).toBe('list');
    for (const [status, code] of [
      [403, 'FULFILLMENT_ACTOR_NOT_PERMITTED'],
      [404, 'FULFILLMENT_NOT_FOUND'],
      [409, 'DIAGNOSIS_RESULT_NOT_READY'],
    ] as const) {
      const { api } = scripted(failure(status, code));
      const got = await loadEquipment(api, REQUEST, 'c');
      expect(got.ok && got.data, code).toEqual({ kind: 'not_listed' });
    }
    const { api } = scripted(failure(503, 'FULFILLMENT_PORT_UNAVAILABLE'));
    expect((await loadEquipment(api, REQUEST, 'c')).ok).toBe(false);
    const garbled = scripted(ok({ request_id: P3, equipment: [] }));
    const unreadable = await loadEquipment(garbled.api, REQUEST, 'c');
    expect(unreadable.ok && unreadable.data).toEqual({ kind: 'unreadable' });
  });

  it('U-6 a 400 naming equipment_id is invalid and names it', () => {
    expect(
      settlePart(answerOf('validation', 'SERVICE_REQUEST_INVALID', { fields: ['equipment_id'] })),
    ).toEqual({ kind: 'invalid', fields: ['equipment_id'] });
  });

  it('the offered item and the listed item are found by id in the current list only', () => {
    const items: EquipmentItem[] = [
      { id: E1, number: 1, category: null },
      { id: E2, number: 2, category: 'furnace' },
    ];
    const state = { kind: 'list', items } as const;
    expect(offeredItem(state, E2)).toBe(items[1]);
    expect(offeredItem(state, E2.toUpperCase())).toBe(items[1]);
    expect(offeredItem(state, E1)).toBeUndefined();
    expect(offeredItem(state, null)).toBeUndefined();
    expect(offeredItem({ kind: 'failed' }, E2)).toBeUndefined();
    expect(listedItem(state, E1)).toBe(items[0]);
    expect(listedItem({ kind: 'not_read' }, E1)).toBeUndefined();
  });
});

/** A seeded pseudo-random source (no Math.random in a test: the same lists on every run). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('FIX-SVC-008 Part B OD-SVC-008-B1: offeredEquipment is a pure narrowing', () => {
  const id = (n: number) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const make = (categories: readonly (string | null)[]): EquipmentItem[] =>
    categories.map((category, i) => Object.freeze({ id: id(i + 1), number: i + 1, category }));
  const narrowing = (items: readonly EquipmentItem[]) => {
    const copy = [...items];
    const out = offeredEquipment(items);
    // the input is not mutated
    expect(items).toEqual(copy);
    // every output item is an input item (never added, never rebuilt)
    for (const kept of out) expect(items.includes(kept)).toBe(true);
    // the order is the input order
    const positions = out.map((kept) => items.indexOf(kept));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // each keeps its own number (never relabelled)
    for (const kept of out) expect(kept.number).toBe(items.indexOf(kept) + 1);
    // exactly the categorized items are kept
    expect(out).toEqual(items.filter((i) => i.category !== null));
  };

  it.each([
    ['all null', [null, null, null]],
    ['all categorized', ['furnace', 'water_heater', 'boiler']],
    ['mixed', [null, 'furnace', null, 'boiler']],
    ['empty', []],
    ['one item', ['furnace']],
    ['one uncategorized item', [null]],
  ] as const)('U-8 %s', (_name, categories) => {
    narrowing(make(categories));
  });

  it('U-8 seeded fuzzing over 200 server lists', () => {
    const next = seeded(8008);
    const words = ['furnace', 'water_heater', 'zz', 'a', 'boiler'];
    for (let n = 0; n < 200; n += 1) {
      const length = Math.floor(next() * 12);
      const categories = Array.from({ length }, () =>
        next() < 0.5 ? null : (words[Math.floor(next() * words.length)] ?? null),
      );
      narrowing(make(categories));
    }
  });
});

describe('FIX-SVC-008 Part B U-4: the send names equipment only when an item is chosen', () => {
  const base = {
    expected_version: 7,
    description: 'P-trap',
    quantity: 2,
    installed_at: '2030-01-05T15:00:00.000Z',
    manufacturer: null,
    model_number: null,
    serial_number: null,
    supersedes_installed_part_id: null,
  } as const;
  const CONTRACT_KEYS = [
    'description',
    'expected_version',
    'installed_at',
    'manufacturer',
    'model_number',
    'quantity',
    'serial_number',
    'supersedes_installed_part_id',
  ];

  it('none: no equipment_id key at all (absent, never null); an item: the key with its id', async () => {
    for (const [equipment, keys] of [
      [null, CONTRACT_KEYS],
      [E2, [...CONTRACT_KEYS, 'equipment_id'].sort()],
    ] as const) {
      const store = createPartIntentStore(undefined);
      const begun = store.begin(REQUEST, OWNER, WORK_ORDER, 'record', {
        ...base,
        equipment_id: equipment,
      });
      const intent = (begun as { intent: PartIntent }).intent;
      const { api, seen } = scripted(ok({ work_order: { id: WORK_ORDER } }));
      await sendPart(api, session, intent);
      const sent = (seen[0]?.input as { body: Record<string, unknown> }).body;
      expect(Object.keys(sent).sort(), String(equipment)).toEqual(keys);
      expect(Object.hasOwn(sent, 'equipment_id')).toBe(equipment !== null);
      if (equipment !== null) expect(sent.equipment_id).toBe(E2);
      // the body keys are exactly the contract's request keys
      const contract = JSON.parse(
        readFileSync(
          resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
          'utf8',
        ),
      ) as { components: { schemas: Record<string, { properties: Record<string, unknown> }> } };
      const allowed = Object.keys(
        contract.components.schemas.InstalledPartRequest?.properties ?? {},
      );
      for (const key of Object.keys(sent)) expect(allowed, key).toContain(key);
    }
  });
});
