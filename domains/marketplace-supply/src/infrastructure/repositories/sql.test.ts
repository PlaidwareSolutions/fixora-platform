import { DATABASE_CONSTRAINT_VIOLATION } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { assertLimit, assertTransaction, translateWriteFailure } from './sql.js';

const violation = (constraint: string): AppError =>
  new AppError(DATABASE_CONSTRAINT_VIOLATION, {
    cause: Object.assign(new Error('refused'), { constraint }),
  });

describe('the repository helpers', () => {
  test('a named unique constraint is a conflict; any other refusal is a rejected write', () => {
    const conflict = translateWriteFailure(violation('trades_trade_code_key'));
    const rejected = translateWriteFailure(violation('credentials_insurance_holder_check'));
    expect((conflict as AppError).code).toBe('SUPPLY_WRITE_CONFLICT');
    expect((rejected as AppError).code).toBe('SUPPLY_WRITE_REJECTED');
  });

  test('anything else is returned unchanged', () => {
    const error = new Error('other');
    expect(translateWriteFailure(error)).toBe(error);
  });

  test('a call outside a transaction and a bad limit are TypeErrors', () => {
    expect(() => {
      assertTransaction({}, 'op');
    }).toThrow(TypeError);
    expect(() => assertLimit(0, 'op')).toThrow(TypeError);
    expect(assertLimit(10, 'op')).toBe(10);
  });
});
