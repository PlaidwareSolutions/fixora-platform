import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { type EventValidator, createEventValidator } from '@fixora/platform-events';
import { createFixtureEventContracts } from '@fixora/platform-events/testing';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { beforeAll, describe, expect, test } from 'vitest';

import { INSERT_OUTBOX_EVENT_SQL, type OutboxEventInput, createOutbox } from './append.js';

const CONTRACTS_ROOT = join(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../..'),
  'contracts',
  'events',
);

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const AGGREGATE_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const MARKET_ID = '44444444-4444-4444-8444-444444444444';
const CORRELATION_ID = '55555555-5555-4555-8555-555555555555';
const CAUSATION_ID = '66666666-6666-4666-8666-666666666666';
const THING_ID = '77777777-7777-4777-8777-777777777777';
const RECORDED_AT = new Date('2026-03-01T12:00:01.250Z');
const CONTEXT = { correlation_id: CORRELATION_ID, request_id: 'fixture-request-1' };
/** Planted in payloads to prove no value reaches an error or a log. */
const MARKER = 'fixture-planted-marker-9f3c';

const FIXTURE_PAYLOAD_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['thing_id'],
  properties: {
    thing_id: { type: 'string', format: 'uuid' },
    note: { type: 'string', maxLength: 8 },
  },
});

let validator: EventValidator;
beforeAll(async () => {
  const contracts = await createFixtureEventContracts({
    contractsRoot: CONTRACTS_ROOT,
    events: [
      {
        owner: 'fixture',
        constant: 'THING_HAPPENED',
        payloadSchema: FIXTURE_PAYLOAD_SCHEMA,
        examples: [
          {
            event_id: EVENT_ID,
            event_type: 'fixora.fixture.thing_happened',
            event_version: 1,
            aggregate_type: 'Thing',
            aggregate_id: AGGREGATE_ID,
            occurred_at: '2026-03-01T12:00:00Z',
            recorded_at: '2026-03-01T12:00:01Z',
            actor_type: 'fixture-actor',
            actor_id: ACTOR_ID,
            market_id: null,
            correlation_id: CORRELATION_ID,
            causation_id: null,
            payload: { thing_id: THING_ID },
            metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_happened.v1' },
          },
        ],
      },
      { owner: 'fixture', constant: 'THING_PENDING' },
    ],
  });
  validator = createEventValidator(contracts);
});

interface Call {
  readonly sql: string;
  readonly params: readonly QueryParam[] | undefined;
}

/** A recording fake transaction answering every statement with the given row count. */
function fakeTransaction(rowCount = 1) {
  const calls: Call[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({ rows: [], rowCount } as unknown as QueryResult<Row>);
    },
  };
  return { tx, calls };
}

/** The serialised text of a JSON parameter, read through its internal accessor. */
const jsonText = (param: QueryParam | undefined): unknown =>
  (param as unknown as { readonly text: string } | null)?.text;

const input = (overrides: Record<string, unknown> = {}): OutboxEventInput => ({
  event_type: 'fixora.fixture.thing_happened',
  event_version: 1,
  producer: 'fixture',
  aggregate_type: 'Thing',
  aggregate_id: AGGREGATE_ID,
  occurred_at: new Date('2026-03-01T12:00:00.000Z'),
  actor_type: 'fixture-actor',
  actor_id: ACTOR_ID,
  market_id: MARKET_ID,
  causation_id: CAUSATION_ID,
  payload: { thing_id: THING_ID },
  ...overrides,
});

/** A valid input without `key`. */
function inputWithout(key: keyof OutboxEventInput): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input()).filter(([name]) => name !== key));
}

const outbox = (overrides: Record<string, unknown> = {}) =>
  createOutbox({ validator, now: () => RECORDED_AT, generateId: () => EVENT_ID, ...overrides });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const issueCodes = (error: unknown): string[] => {
  const cause = (error as { cause?: { issues?: { code: string }[] } }).cause;
  return (cause?.issues ?? []).map((issue) => issue.code);
};

describe('createOutbox().append', () => {
  test('sends one parameterised insert of the fourteen envelope values through the caller transaction', async () => {
    const { tx, calls } = fakeTransaction();
    const event = await runWithContext(CONTEXT, () => outbox().append(tx, input()));
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.sql).toBe(INSERT_OUTBOX_EVENT_SQL);
    const params = call?.params ?? [];
    expect(params).toHaveLength(14);
    expect(params.slice(0, 5)).toEqual([
      EVENT_ID,
      'fixora.fixture.thing_happened',
      1,
      'Thing',
      AGGREGATE_ID,
    ]);
    expect(jsonText(params[5])).toBe(`{"thing_id":"${THING_ID}"}`);
    expect(jsonText(params[6])).toBe(
      '{"producer":"fixture","schema":"fixora.fixture.thing_happened.v1"}',
    );
    expect(params.slice(7)).toEqual([
      '2026-03-01T12:00:00.000Z',
      '2026-03-01T12:00:01.250Z',
      CORRELATION_ID,
      CAUSATION_ID,
      MARKET_ID,
      'fixture-actor',
      ACTOR_ID,
    ]);
    expect(event).toEqual({
      event_id: EVENT_ID,
      event_type: 'fixora.fixture.thing_happened',
      event_version: 1,
      aggregate_type: 'Thing',
      aggregate_id: AGGREGATE_ID,
      occurred_at: '2026-03-01T12:00:00.000Z',
      recorded_at: '2026-03-01T12:00:01.250Z',
      actor_type: 'fixture-actor',
      actor_id: ACTOR_ID,
      market_id: MARKET_ID,
      correlation_id: CORRELATION_ID,
      causation_id: CAUSATION_ID,
      payload: { thing_id: THING_ID },
      metadata: { producer: 'fixture', schema: 'fixora.fixture.thing_happened.v1' },
    });
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.payload)).toBe(true);
    expect(Object.isFrozen(event.metadata)).toBe(true);
    expect(validator.validateEvent(event).ok).toBe(true);
  });

  test('null market and cause are kept; identifiers are lower-cased and instants normalised', async () => {
    const { tx, calls } = fakeTransaction();
    const event = await runWithContext({ correlation_id: CORRELATION_ID.toUpperCase() }, () =>
      outbox({ generateId: () => EVENT_ID.toUpperCase() }).append(
        tx,
        input({
          aggregate_id: AGGREGATE_ID.toUpperCase(),
          actor_id: ACTOR_ID.toUpperCase(),
          market_id: null,
          causation_id: null,
          occurred_at: new Date('2026-03-01T13:00:00.5+01:00'),
        }),
      ),
    );
    expect(event).toMatchObject({
      event_id: EVENT_ID,
      aggregate_id: AGGREGATE_ID,
      actor_id: ACTOR_ID,
      correlation_id: CORRELATION_ID,
      market_id: null,
      causation_id: null,
      occurred_at: '2026-03-01T12:00:00.500Z',
    });
    expect(calls[0]?.params?.[0]).toBe(EVENT_ID);
    expect(calls[0]?.params?.slice(9, 12)).toEqual([CORRELATION_ID, null, null]);
  });

  test('the default clock and identifier source produce a valid fresh event per append', async () => {
    const { tx, calls } = fakeTransaction();
    const live = createOutbox({ validator });
    const before = Date.now();
    const [first, second] = await runWithContext(CONTEXT, async () => [
      await live.append(tx, input()),
      await live.append(tx, input()),
    ]);
    expect(first.event_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(first.event_id).not.toBe(second.event_id);
    expect(Date.parse(first.recorded_at)).toBeGreaterThanOrEqual(before);
    expect(calls).toHaveLength(2);
  });

  test('the returned event is a copy: later changes to the input change nothing', async () => {
    const { tx } = fakeTransaction();
    const payload: Record<string, unknown> = { thing_id: THING_ID };
    const event = await runWithContext(CONTEXT, () => outbox().append(tx, input({ payload })));
    payload.thing_id = 'changed';
    expect(event.payload).toEqual({ thing_id: THING_ID });
  });

  test('outside a unit of work the append is refused before any statement; no correlation is minted', async () => {
    const { tx, calls } = fakeTransaction();
    const error = await rejection(outbox().append(tx, input()));
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).toContain('no unit-of-work context');
    expect(calls).toHaveLength(0);
  });

  test('every malformed call is a TypeError before any statement', async () => {
    const { tx, calls } = fakeTransaction();
    const cases: [Transaction, unknown, string][] = [
      [undefined as unknown as Transaction, input(), 'tx must be a Transaction'],
      [{} as Transaction, input(), 'tx must be a Transaction'],
      [{ query: 'x' } as unknown as Transaction, input(), 'tx must be a Transaction'],
      [tx, undefined, 'input must be a plain object'],
      [tx, [], 'input must be a plain object'],
      [tx, Object.create(input()) as unknown, 'input must be a plain object'],
      [tx, input({ metadata: { producer: 'fixture' } }), 'unknown: metadata'],
      [tx, input({ actor: { type: 'x' } }), 'unknown: actor'],
      [tx, input({ event_id: EVENT_ID }), 'unknown: event_id'],
      [tx, input({ correlation_id: CORRELATION_ID }), 'unknown: correlation_id'],
      [tx, inputWithout('market_id'), 'missing: market_id'],
      [tx, inputWithout('causation_id'), 'missing: causation_id'],
      [tx, inputWithout('payload'), 'missing: payload'],
      [tx, input({ occurred_at: '2026-03-01T12:00:00Z' }), 'occurred_at must be a valid Date'],
      [tx, input({ occurred_at: new Date('not a date') }), 'occurred_at must be a valid Date'],
    ];
    for (const [handle, candidate, message] of cases) {
      const error = await rejection(
        runWithContext(CONTEXT, () => outbox().append(handle, candidate as OutboxEventInput)),
      );
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).toContain(message);
    }
    for (const now of [() => new Date(Number.NaN), () => '2026-03-01T12:00:00Z']) {
      const error = await rejection(
        runWithContext(CONTEXT, () => outbox({ now }).append(tx, input())),
      );
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).toContain('now() must return a valid Date');
    }
    expect(calls).toHaveLength(0);
  });

  test('AC-03: every contract violation is EVENT_CONTRACT_VIOLATION before any statement, carrying no value', async () => {
    const { tx, calls } = fakeTransaction();
    const cases: [Record<string, unknown>, string, { correlation_id: string }?][] = [
      [{ event_type: 'fixora.fixture.thing_pending' }, 'EVENT_TYPE_PENDING'],
      [{ event_type: 'fixora.fixture.never_cataloged' }, 'EVENT_TYPE_UNREGISTERED'],
      [{ event_version: 2 }, 'EVENT_VERSION_UNSUPPORTED'],
      [{ event_version: 1.5 }, 'EVENT_ENVELOPE_INVALID'],
      [{ producer: 'customer-identity' }, 'EVENT_METADATA_MISMATCH'],
      [{ payload: { thing_id: THING_ID, note: MARKER } }, 'EVENT_PAYLOAD_INVALID'],
      [{ payload: { thing_id: MARKER } }, 'EVENT_PAYLOAD_INVALID'],
      [{ payload: { thing_id: THING_ID, extra: MARKER } }, 'EVENT_PAYLOAD_INVALID'],
      [{ payload: { thing_id: THING_ID, at: new Date(0) } }, 'EVENT_ENVELOPE_INVALID'],
      [{ aggregate_id: MARKER }, 'EVENT_ENVELOPE_INVALID'],
      [{ actor_id: 'not-a-uuid' }, 'EVENT_ENVELOPE_INVALID'],
      [{ actor_type: ' ' }, 'EVENT_ENVELOPE_INVALID'],
      [{ market_id: 'not-a-uuid' }, 'EVENT_ENVELOPE_INVALID'],
      [{ causation_id: 'fixture-request-1' }, 'EVENT_ENVELOPE_INVALID'],
      [{}, 'EVENT_ENVELOPE_INVALID', { correlation_id: 'fixture-correlation-not-a-uuid' }],
    ];
    for (const [overrides, code, context] of cases) {
      const error = await rejection(
        runWithContext(context ?? CONTEXT, () => outbox().append(tx, input(overrides))),
      );
      expect(isAppError(error) ? error.code : error).toBe('EVENT_CONTRACT_VIOLATION');
      expect(issueCodes(error)).toContain(code);
      const exposed = `${String(error)} ${JSON.stringify(error)} ${JSON.stringify((error as Error).cause)}`;
      expect(exposed).not.toContain(MARKER);
    }
    const badId = await rejection(
      runWithContext(CONTEXT, () => outbox({ generateId: () => 'not-a-uuid' }).append(tx, input())),
    );
    expect(isAppError(badId) ? badId.code : badId).toBe('EVENT_CONTRACT_VIOLATION');
    expect(calls).toHaveLength(0);
  });

  test('a database failure propagates unchanged; a row count other than one is an error', async () => {
    const failure = new Error('fixture database failure');
    const failing: Transaction = { query: () => Promise.reject(failure) };
    await expect(runWithContext(CONTEXT, () => outbox().append(failing, input()))).rejects.toBe(
      failure,
    );
    for (const rowCount of [0, 2]) {
      const { tx } = fakeTransaction(rowCount);
      await expect(runWithContext(CONTEXT, () => outbox().append(tx, input()))).rejects.toThrow(
        'did not record exactly one row',
      );
    }
  });
});

describe('createOutbox', () => {
  test('refuses invalid options and returns a frozen outbox', () => {
    for (const options of [
      undefined,
      {},
      { validator: {} },
      { validator: { validateEvent: 'x' } },
      { validator: { validateEvent: () => ({ ok: true }) }, now: 'x' },
      { validator: { validateEvent: () => ({ ok: true }) }, generateId: 42 },
    ]) {
      expect(() => createOutbox(options as never)).toThrow(TypeError);
    }
    const created = createOutbox({ validator });
    expect(Object.isFrozen(created)).toBe(true);
    expect(Object.keys(created)).toEqual(['append']);
  });
});
