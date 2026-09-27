import { describe, expectTypeOf, test } from 'vitest';

import type { Brand } from './brand.js';
import type { JsonValue } from './json.js';

type WorkOrderId = Brand<string, 'WorkOrderId'>;
type CustomerId = Brand<string, 'CustomerId'>;

describe('Brand', () => {
  test('branded values are assignable to their base type but not to each other', () => {
    const workOrderId = 'wo_1' as WorkOrderId;
    expectTypeOf(workOrderId).toExtend<string>();
    expectTypeOf<WorkOrderId>().not.toExtend<CustomerId>();
    // @ts-expect-error a plain string is not a WorkOrderId
    const rejected: WorkOrderId = 'wo_2';
    expectTypeOf(rejected).toEqualTypeOf<WorkOrderId>();
  });
});

describe('JsonValue', () => {
  test('accepts JSON-compatible data and rejects functions and undefined', () => {
    expectTypeOf<{ readonly a: readonly [1, 'two', null] }>().toExtend<JsonValue>();
    expectTypeOf<() => void>().not.toExtend<JsonValue>();
    expectTypeOf<undefined>().not.toExtend<JsonValue>();
  });
});
