import { describe, expect, expectTypeOf, test } from 'vitest';

import { type LogFields, RESERVED_LOG_KEYS, isReservedLogKey } from './record.js';

describe('the record contract', () => {
  test('reserves exactly the six structural fields (S-6)', () => {
    expect([...RESERVED_LOG_KEYS].sort()).toEqual([
      'environment',
      'level',
      'message',
      'service_name',
      'service_version',
      'timestamp',
    ]);
    for (const key of RESERVED_LOG_KEYS) expect(isReservedLogKey(key)).toBe(true);
    expect(isReservedLogKey('request_id')).toBe(false);
    expect(isReservedLogKey('Timestamp')).toBe(false);
  });

  test('LogFields admits log-safe structured values only (S-7)', () => {
    const fields: LogFields = {
      work_order_id: 'wo-1',
      attempt: 2,
      dry_run: false,
      nothing: null,
      tags: ['a', 'b'],
      nested: { count: 1, list: [{ ok: true }] },
      optional: undefined,
    };
    expectTypeOf(fields).toEqualTypeOf<LogFields>();
    // @ts-expect-error a thrown value is not a log field; it goes through describeError
    const withError: LogFields = { error: new Error('not allowed') };
    // @ts-expect-error a Date is not a log-safe scalar; pass an ISO string
    const withDate: LogFields = { at: new Date() };
    // @ts-expect-error a function is never a log value
    const withFunction: LogFields = { fn: () => 'x' };
    expect([withError, withDate, withFunction]).toHaveLength(3);
  });
});
