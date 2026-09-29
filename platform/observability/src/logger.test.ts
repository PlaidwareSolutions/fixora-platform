import { FakeClock } from '@fixora/test-utils';
import { describe, expect, test, vi } from 'vitest';

import { runWithContext } from './async-context.js';
import type { ServiceIdentity } from './identity.js';
import { type Logger, createLogger } from './logger.js';
import { REDACTED } from './normalize.js';
import type { LogRecord } from './record.js';
import { type LogSink, createMemorySink } from './sinks.js';

const NOT_A_REAL_SECRET = 'not-a-real-secret-value';

const identity: ServiceIdentity = Object.freeze({
  service_name: 'fixora-api',
  service_version: 'build-7',
  environment: 'staging',
});

function setup(options: Partial<Parameters<typeof createLogger>[0]> = {}): {
  logger: Logger;
  records: readonly LogRecord[];
  clock: FakeClock;
} {
  const sink = createMemorySink();
  const clock = new FakeClock('2026-09-29T10:00:00.000Z');
  const logger = createLogger({ identity, sink, now: () => clock.now(), ...options });
  return { logger, records: sink.records, clock };
}

describe('createLogger fails fast on programming errors (S-14)', () => {
  const sink = createMemorySink();

  test('identity, sink, level, clock, hook and bindings are validated', () => {
    expect(() => createLogger({ identity: { service_name: 'a' } as never, sink })).toThrow(
      /serviceIdentityFrom/,
    );
    expect(() => createLogger({ identity, sink: {} as never })).toThrow(/write/);
    expect(() => createLogger({ identity, sink, level: 'verbose' as never })).toThrow(/level/);
    expect(() => createLogger({ identity, sink, now: 'now' as never })).toThrow(/now/);
    expect(() => createLogger({ identity, sink, onSinkError: 1 as never })).toThrow(/onSinkError/);
    expect(() => createLogger({ identity, sink, bindings: { service_name: 'evil' } })).toThrow(
      /reserved structural field/,
    );
    expect(() => createLogger({ identity, sink, bindings: { payload: {} as never } })).toThrow(
      /string, number or boolean/,
    );
    expect(() => createLogger(undefined as never)).toThrow(TypeError);
  });
});

describe('records', () => {
  test('carry the structural fields first, then bindings and fields, and are frozen', () => {
    const { logger, records } = setup({ bindings: { domain: 'commerce' } });
    logger.info('payment created', { payment_id: 'p-1', amount_minor: 12500 });
    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record).toEqual({
      timestamp: '2026-09-29T10:00:00.000Z',
      level: 'info',
      message: 'payment created',
      service_name: 'fixora-api',
      service_version: 'build-7',
      environment: 'staging',
      domain: 'commerce',
      payment_id: 'p-1',
      amount_minor: 12500,
    });
    expect(Object.keys(record ?? {})).toEqual([
      'timestamp',
      'level',
      'message',
      'service_name',
      'service_version',
      'environment',
      'domain',
      'payment_id',
      'amount_minor',
    ]);
    expect(Object.isFrozen(record)).toBe(true);
  });

  test('take the timestamp from the injected clock', () => {
    const { logger, records, clock } = setup();
    logger.info('one');
    clock.advance(1500);
    logger.info('two');
    expect(records.map((record) => record.timestamp)).toEqual([
      '2026-09-29T10:00:00.000Z',
      '2026-09-29T10:00:01.500Z',
    ]);
  });

  test('redact the message too', () => {
    const { logger, records } = setup();
    logger.error(`connect to postgres://app:${NOT_A_REAL_SECRET}@db failed`);
    expect(records[0]?.message).toBe(`connect to postgres://${REDACTED}@db failed`);
  });
});

describe('levels', () => {
  test('emit at or above the minimum, info by default', () => {
    const { logger, records } = setup();
    logger.debug('hidden');
    logger.info('shown');
    logger.warn('shown');
    logger.error('shown');
    expect(records.map((record) => record.level)).toEqual(['info', 'warn', 'error']);
    expect(logger.level).toBe('info');
    expect(logger.isEnabled('debug')).toBe(false);
    expect(logger.isEnabled('info')).toBe(true);
    expect(logger.isEnabled('nope' as never)).toBe(false);
  });

  test('an injected minimum applies to the root and its children', () => {
    const { logger, records } = setup({ level: 'error' });
    const child = logger.child({ domain: 'growth' });
    logger.warn('hidden');
    child.warn('hidden');
    child.error('shown');
    expect(records.map((record) => record.level)).toEqual(['error']);
    expect(child.level).toBe('error');
  });
});

describe('precedence (S-8) and children', () => {
  test('bindings < ambient context < per-call fields', () => {
    const { logger, records } = setup({ bindings: { source: 'binding', only_binding: 1 } });
    runWithContext({ correlation_id: 'c-1', source: 'context', only_context: 2 }, () => {
      logger.info('x', { source: 'field', only_field: 3 });
    });
    expect(records[0]).toMatchObject({
      correlation_id: 'c-1',
      source: 'field',
      only_binding: 1,
      only_context: 2,
      only_field: 3,
    });
  });

  test('a child adds bindings, overrides its parent and leaves the parent untouched', () => {
    const { logger, records } = setup({ bindings: { domain: 'commerce', shard: 1 } });
    const child = logger.child({ shard: 2, aggregate_type: 'Payment' });
    const grandchild = child.child({ aggregate_id: 'p-9' });
    logger.info('parent');
    child.info('child');
    grandchild.info('grandchild');
    expect(records[0]).toMatchObject({ domain: 'commerce', shard: 1 });
    expect(records[0]).not.toHaveProperty('aggregate_type');
    expect(records[1]).toMatchObject({ domain: 'commerce', shard: 2, aggregate_type: 'Payment' });
    expect(records[2]).toMatchObject({
      domain: 'commerce',
      shard: 2,
      aggregate_type: 'Payment',
      aggregate_id: 'p-9',
    });
  });

  test('a child refuses reserved and non-scalar bindings', () => {
    const { logger } = setup();
    expect(() => logger.child({ timestamp: 'x' })).toThrow(/reserved structural field/);
    expect(() => logger.child({ environment: 'production' })).toThrow(/reserved structural field/);
    expect(() => logger.child({ nested: [] as never })).toThrow(/string, number or boolean/);
  });
});

describe('reserved structural fields cannot be overridden (S-6)', () => {
  test('per-call attempts are ignored and the logger keeps its own values', () => {
    const { logger, records } = setup();
    logger.warn('real message', {
      timestamp: '1999-01-01T00:00:00.000Z',
      level: 'error',
      message: 'forged message',
      service_name: 'evil-service',
      service_version: 'evil-version',
      environment: 'production',
      kept: 'yes',
    });
    expect(records[0]).toEqual({
      timestamp: '2026-09-29T10:00:00.000Z',
      level: 'warn',
      message: 'real message',
      service_name: 'fixora-api',
      service_version: 'build-7',
      environment: 'staging',
      kept: 'yes',
    });
  });

  test('the ambient context cannot carry them either', () => {
    const { logger, records } = setup();
    expect(() => {
      runWithContext({ correlation_id: 'c', service_name: 'evil' }, () => {
        logger.info('never');
      });
    }).toThrow(/reserved structural field/);
    expect(records).toHaveLength(0);
  });
});

describe('a log call never throws (S-14)', () => {
  const throwingSink: LogSink = {
    write() {
      throw new Error('disk full');
    },
  };

  test('a sink failure is contained and reported to onSinkError', () => {
    const onSinkError = vi.fn();
    const logger = createLogger({ identity, sink: throwingSink, onSinkError });
    expect(() => {
      logger.info('x');
    }).not.toThrow();
    expect(onSinkError).toHaveBeenCalledTimes(1);
    expect(onSinkError.mock.calls[0]?.[0]).toMatchObject({ message: 'disk full' });
  });

  test('a sink failure without a hook is contained', () => {
    const logger = createLogger({ identity, sink: throwingSink });
    expect(() => {
      logger.error('x');
    }).not.toThrow();
  });

  test('a throwing onSinkError hook is contained too', () => {
    const logger = createLogger({
      identity,
      sink: throwingSink,
      onSinkError: () => {
        throw new Error('hook failed as well');
      },
    });
    expect(() => {
      logger.warn('x');
    }).not.toThrow();
  });

  test('hostile fields, a non-string message and a broken clock cannot crash a log call', () => {
    const { logger, records } = setup({
      now: () => {
        throw new Error('no clock');
      },
    });
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error(NOT_A_REAL_SECRET);
        },
      },
    );
    const cyclic: Record<string, unknown> = { note: 'x' };
    cyclic.self = cyclic;
    expect(() => {
      logger.info('hostile', hostile);
      logger.info('cyclic', cyclic as never);
      logger.info({ toString: () => 'object message' } as never);
      logger.info(Symbol('sym') as never, {
        get boom(): string {
          throw new Error('getter');
        },
      });
    }).not.toThrow();
    expect(records).toHaveLength(4);
    expect(records[0]).toMatchObject({ message: 'hostile' });
    expect(records[1]).toMatchObject({ message: 'cyclic', note: 'x', self: '[circular]' });
    expect(records[2]?.message).toBe('object message');
    expect(records[3]).toMatchObject({ message: 'Symbol(sym)', boom: '[unserializable]' });
    for (const record of records) expect(record.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify(records)).not.toContain(NOT_A_REAL_SECRET);
  });

  test('a disabled level touches neither the sink nor the fields', () => {
    const write = vi.fn();
    const logger = createLogger({ identity, sink: { write } });
    let touched = false;
    logger.debug('hidden', {
      get expensive(): string {
        touched = true;
        return 'x';
      },
    });
    expect(write).not.toHaveBeenCalled();
    expect(touched).toBe(false);
  });
});
