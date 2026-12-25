import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import {
  type ConsumeOutcome,
  type ConsumerAround,
  type ConsumerEffect,
  type RunTransaction,
  consumeOnce,
  consumerOperation,
  defineEventConsumer,
  deliverEvent,
  fileAround,
  isConsumerName,
  readProcessedEvents,
} from './consume.js';
import {
  CLAIM_PROCESSED_EVENT_SQL,
  RELEASE_PROCESSED_EVENT_SQL,
  SELECT_PROCESSED_EVENT_SQL,
} from './sql.js';

const EVENT_ID = '0f6a9a3e-6c2b-4f0e-9b1a-00000000e001';
const event = { event_id: EVENT_ID };
const input = { consumer: 'operations.evt004_projection', event };

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('consumer names', () => {
  test('accept <domain>.<handler> in lower case, at least one dot, up to 100 characters, and nothing else', () => {
    expect(isConsumerName('operations.evt004_projection')).toBe(true);
    expect(isConsumerName('a.b')).toBe(true);
    expect(isConsumerName('customer-identity.consent.mailer-2')).toBe(true);
    expect(isConsumerName(`a.${'b'.repeat(98)}`)).toBe(true);
    for (const bad of [
      '',
      'a',
      'growth.-',
      'growth.1x',
      'Operations.x',
      '1a.x',
      'a..b',
      'a.',
      '.a',
      'a b',
      'a/b',
      `a.${'b'.repeat(99)}`,
      7,
      null,
      undefined,
    ]) {
      expect(isConsumerName(bad), String(bad)).toBe(false);
    }
    expect(consumerOperation('operations.evt004_projection')).toBe(
      'event-consumer:operations.evt004_projection',
    );
    expect(() => consumerOperation('Bad Name')).toThrow(TypeError);
  });
});

describe('consumeOnce', () => {
  test('a first delivery records the event, runs the handler in the same transaction and returns its result', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    let handled: unknown;
    const outcome = await consumeOnce(tx, input, async (handlerTx) => {
      handled = handlerTx;
      await handlerTx.query('INSERT INTO operations.effect (id) VALUES ($1)', ['effect-1']);
      return 42;
    });
    expect(outcome).toEqual({ outcome: 'applied', result: 42 });
    expect(Object.isFrozen(outcome)).toBe(true);
    expect(handled).toBe(tx);
    expect(calls.map((call) => call.sql)).toEqual([
      CLAIM_PROCESSED_EVENT_SQL,
      'INSERT INTO operations.effect (id) VALUES ($1)',
    ]);
    // FIX-ID-004 D13: stamped with the consumer-dedupe-marker window, 30 days
    expect(calls[0]?.params).toEqual([
      'event-consumer:operations.evt004_projection',
      EVENT_ID,
      0,
      30,
    ]);
  });

  test('a duplicate delivery runs no handler and reports duplicate', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 0 });
    let runs = 0;
    const outcome = await consumeOnce(tx, input, () => {
      runs += 1;
      return Promise.resolve('never');
    });
    expect(outcome).toEqual({ outcome: 'duplicate' });
    expect(Object.isFrozen(outcome)).toBe(true);
    expect(runs).toBe(0);
    expect(calls).toHaveLength(1);
  });

  test('lower-cases the event id so the marker equals the stored uuid', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    await consumeOnce(tx, { ...input, event: { event_id: EVENT_ID.toUpperCase() } }, () =>
      Promise.resolve(undefined),
    );
    expect(calls[0]?.params?.[1]).toBe(EVENT_ID);
  });

  test('a failed handler releases the marker and the failure propagates unchanged', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const failure = new Error('fixture: the projection failed');
    expect(await rejection(consumeOnce(tx, input, () => Promise.reject(failure)))).toBe(failure);
    expect(calls.map((call) => call.sql)).toEqual([
      CLAIM_PROCESSED_EVENT_SQL,
      RELEASE_PROCESSED_EVENT_SQL,
    ]);
    expect(calls[1]?.params).toEqual(['event-consumer:operations.evt004_projection', EVENT_ID]);
  });

  test('when the release itself fails (an aborted transaction) the handler failure still propagates', async () => {
    const calls: string[] = [];
    const failure = new Error('fixture: statement failed inside the handler');
    const tx = {
      query(sql: string) {
        calls.push(sql);
        if (calls.length === 1) return Promise.resolve({ rows: [], rowCount: 1 });
        return Promise.reject(new Error('fixture: current transaction is aborted'));
      },
    } as never;
    expect(await rejection(consumeOnce(tx, input, () => Promise.reject(failure)))).toBe(failure);
    expect(calls).toEqual([CLAIM_PROCESSED_EVENT_SQL, RELEASE_PROCESSED_EVENT_SQL]);
  });

  test('a database failure propagates unchanged and an unexpected row count is a defect', async () => {
    const failure = new Error('fixture: statement failed');
    const failing = createRecordingTransaction({ failure });
    expect(await rejection(consumeOnce(failing.tx, input, () => Promise.resolve(1)))).toBe(failure);
    const two = createRecordingTransaction({ rowCount: 2 });
    const error = await rejection(consumeOnce(two.tx, input, () => Promise.resolve(1)));
    expect((error as Error).message).toContain('affected 2 rows');
  });

  test('refuses a programming error before any statement', async () => {
    const { tx, calls } = createRecordingTransaction({ rowCount: 1 });
    const handler = () => Promise.resolve(1);
    const cases: [string, () => Promise<unknown>][] = [
      ['bad transaction', () => consumeOnce({} as never, input, handler)],
      ['bad consumer name', () => consumeOnce(tx, { ...input, consumer: 'Ops.X' }, handler)],
      [
        'too long consumer name',
        () => consumeOnce(tx, { ...input, consumer: `a.${'b'.repeat(99)}` }, handler),
      ],
      ['missing event', () => consumeOnce(tx, { consumer: input.consumer } as never, handler)],
      [
        'non-uuid event id',
        () => consumeOnce(tx, { ...input, event: { event_id: 'evt-1' } }, handler),
      ],
      ['handler not a function', () => consumeOnce(tx, input, 'later' as never)],
    ];
    for (const [name, run] of cases) {
      expect(await rejection(run()), name).toBeInstanceOf(TypeError);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('defineEventConsumer (FIX-ID-004 D8)', () => {
  const valid = {
    name: 'customer-identity.property-created',
    eventType: 'fixora.home_intelligence.property_created',
    versions: [1],
    handle: () => Promise.resolve('applied' as const),
  };
  test('freezes a valid declaration', () => {
    const consumer = defineEventConsumer(valid);
    expect(Object.isFrozen(consumer)).toBe(true);
    expect(Object.isFrozen(consumer.versions)).toBe(true);
    expect(consumer.name).toBe(valid.name);
  });
  test.each([
    ['a single-segment name', { name: 'identity' }],
    ['an event constant instead of a type', { eventType: 'PROPERTY_CREATED' }],
    ['no version', { versions: [] }],
    ['a version zero', { versions: [0] }],
    ['no handler', { handle: undefined }],
    ['a step that is not a function', { around: 'later' }],
  ])('refuses %s', (_name, change) => {
    expect(() => defineEventConsumer({ ...valid, ...change } as never)).toThrow(TypeError);
  });
});

describe('readProcessedEvents (FIX-EVT-003B)', () => {
  test('answers the consumer|event pairs that have a marker, from one read keyed by operation and lower-case event id', async () => {
    const { tx, calls } = createRecordingTransaction({
      rows: [
        { operation: consumerOperation('a.one'), idempotency_key: EVENT_ID },
        { operation: 'http:other', idempotency_key: EVENT_ID },
      ],
    });
    const found = await readProcessedEvents(tx, {
      consumers: ['a.one', 'b.two'],
      eventIds: [EVENT_ID.toUpperCase()],
    });
    expect([...found]).toEqual([`a.one|${EVENT_ID}`]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params).toEqual([
      [consumerOperation('a.one'), consumerOperation('b.two')],
      [EVENT_ID],
    ]);
  });

  test('sends nothing for no consumers or no events, and refuses a bad consumer name or event id', async () => {
    const { tx, calls } = createRecordingTransaction();
    expect((await readProcessedEvents(tx, { consumers: [], eventIds: [EVENT_ID] })).size).toBe(0);
    expect((await readProcessedEvents(tx, { consumers: ['a.one'], eventIds: [] })).size).toBe(0);
    expect(calls).toHaveLength(0);
    await expect(
      readProcessedEvents(tx, { consumers: ['nodot'], eventIds: [EVENT_ID] }),
    ).rejects.toThrow(TypeError);
    await expect(
      readProcessedEvents(tx, { consumers: ['a.one'], eventIds: ['x'] }),
    ).rejects.toThrow(TypeError);
    await expect(
      readProcessedEvents({} as never, { consumers: ['a.one'], eventIds: [EVENT_ID] }),
    ).rejects.toThrow(TypeError);
  });
});

/** A pool of one connection in memory: the statements of each transaction, and whether one is open. */
function recorder(options: { readonly processed?: boolean } = {}) {
  const transactions: string[][] = [];
  const state = { open: 0, processed: options.processed ?? false };
  const transaction: RunTransaction = async (work) => {
    const statements: string[] = [];
    transactions.push(statements);
    state.open += 1;
    try {
      return await work({
        query(sql: string) {
          statements.push(sql);
          if (sql === CLAIM_PROCESSED_EVENT_SQL) {
            const rowCount = state.processed ? 0 : 1;
            state.processed = true;
            return Promise.resolve({ rows: [], rowCount });
          }
          if (sql === RELEASE_PROCESSED_EVENT_SQL) state.processed = false;
          if (sql === SELECT_PROCESSED_EVENT_SQL) {
            return Promise.resolve({ rows: state.processed ? [{}] : [], rowCount: 0 });
          }
          return Promise.resolve({ rows: [], rowCount: 1 });
        },
      } as never);
    } finally {
      state.open -= 1;
    }
  };
  return { transactions, transaction, state };
}

const envelope = event as never;
const EFFECT = 'INSERT INTO operations.effect DEFAULT VALUES';
const consumerWith = (around?: ConsumerAround, effect: ConsumerEffect = 'applied') =>
  defineEventConsumer({
    name: input.consumer,
    eventType: 'fixora.home_intelligence.property_created',
    versions: [1],
    async handle(tx) {
      await tx.query(EFFECT);
      return effect;
    },
    ...(around === undefined ? {} : { around }),
  });

describe('deliverEvent (G-PROD-004-1)', () => {
  test('a consumer without the step gets one transaction with the marker and its effect, as consumeOnce alone does', async () => {
    const before = recorder();
    const consumer = consumerWith();
    expect('around' in consumer).toBe(false);
    const expected = await before.transaction((tx) =>
      consumeOnce(tx, input, (handlerTx) => consumer.handle(handlerTx, envelope)),
    );
    const now = recorder();
    expect(await deliverEvent(now.transaction, consumer, envelope)).toEqual(expected);
    expect(now.transactions).toEqual(before.transactions);
    expect(now.transactions).toEqual([[CLAIM_PROCESSED_EVENT_SQL, EFFECT]]);
  });

  test('the step runs around that same transaction, with none open while it works', async () => {
    const r = recorder();
    const seen: number[] = [];
    const outcome = await deliverEvent(
      r.transaction,
      consumerWith(async (_event, steps) => {
        await steps.transaction((tx) => tx.query('SELECT 1'));
        seen.push(r.state.open);
        const applied = await steps.apply();
        seen.push(r.state.open);
        return applied;
      }),
      envelope,
    );
    expect(outcome).toEqual({ outcome: 'applied', result: 'applied' });
    expect(seen).toEqual([0, 0]);
    expect(r.transactions).toEqual([['SELECT 1'], [CLAIM_PROCESSED_EVENT_SQL, EFFECT]]);
  });

  test('a failure in the step propagates unchanged and leaves no marker', async () => {
    const r = recorder();
    const failure = new Error('fixture: the store is down');
    const failing = consumerWith(() => Promise.reject(failure));
    expect(await rejection(deliverEvent(r.transaction, failing, envelope))).toBe(failure);
    expect(r.state.processed).toBe(false);
  });

  test('a step that never applied, or answers something else, is a defect and not a delivery', async () => {
    const invented: ConsumeOutcome<ConsumerEffect> = { outcome: 'applied', result: 'applied' };
    const never = consumerWith(() => Promise.resolve(invented));
    expect(await rejection(deliverEvent(recorder().transaction, never, envelope))).toBeInstanceOf(
      TypeError,
    );
    const other = consumerWith(async (_event, { apply }) => {
      await apply();
      return invented;
    });
    expect(await rejection(deliverEvent(recorder().transaction, other, envelope))).toBeInstanceOf(
      TypeError,
    );
  });
});

describe('fileAround (G-PROD-004-1)', () => {
  /** A consumer that keeps one file; `closeAt` closes the owner's record just before that step. */
  function fixture(
    options: {
      readonly processed?: boolean;
      readonly closeAt?: 'read' | 'write' | 'apply';
      readonly effect?: ConsumerEffect;
    } = {},
  ) {
    const r = recorder(options.processed === undefined ? {} : { processed: options.processed });
    const log: string[] = [];
    const world = { open: options.closeAt !== 'read', file: false, removeFails: false };
    const outside = (step: string) => {
      log.push(step);
      expect(r.state.open, `${step} with a transaction open`).toBe(0);
    };
    const consumer = defineEventConsumer({
      ...consumerWith(),
      around: fileAround<string>({
        consumer: input.consumer,
        read: () => Promise.resolve(world.open ? 'content' : undefined),
        write() {
          if (options.closeAt === 'write') world.open = false;
          outside('write');
          world.file = true;
          if (options.closeAt === 'apply') world.open = false;
          return Promise.resolve();
        },
        wanted: () => Promise.resolve(world.open),
        remove() {
          outside('remove');
          if (world.removeFails) return Promise.reject(new Error('fixture: not removed'));
          world.file = false;
          return Promise.resolve();
        },
      }),
      handle: () => Promise.resolve(world.open ? (options.effect ?? 'applied') : 'skipped'),
    });
    return { deliver: () => deliverEvent(r.transaction, consumer, envelope), world, log, r };
  }

  test('writes, then applies; a second delivery touches no file', async () => {
    const f = fixture();
    expect(await f.deliver()).toEqual({ outcome: 'applied', result: 'applied' });
    expect(await f.deliver()).toEqual({ outcome: 'duplicate' });
    expect(f.log).toEqual(['write']);
    expect(f.world.file).toBe(true);
  });

  test.each(['read', 'write', 'apply'] as const)(
    'closed before %s: skipped, and no file is left',
    async (closeAt) => {
      const f = fixture({ closeAt });
      expect(await f.deliver()).toEqual({ outcome: 'applied', result: 'skipped' });
      expect(f.world.file).toBe(false);
      expect(f.log).toEqual(closeAt === 'read' ? ['remove'] : ['write', 'remove']);
    },
  );

  test('a failed removal fails the attempt, and the next one removes the file', async () => {
    const f = fixture({ closeAt: 'apply' });
    f.world.removeFails = true;
    expect(await rejection(f.deliver())).toMatchObject({
      code: 'EVENT_CONSUMER_FOLLOW_UP_FAILED',
      cause: { message: 'fixture: not removed' },
    });
    expect(f.world.file).toBe(true);
    f.world.removeFails = false;
    expect(await f.deliver()).toEqual({ outcome: 'duplicate' });
    expect(f.world.file).toBe(false);
  });

  test('a handler that skips for a reason of its own keeps the file while it is wanted', async () => {
    const f = fixture({ effect: 'skipped' });
    expect(await f.deliver()).toEqual({ outcome: 'applied', result: 'skipped' });
    expect(f.world.file).toBe(true);
  });
});
