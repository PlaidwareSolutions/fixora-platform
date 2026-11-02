import { AppError, createErrorCatalog } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { POLICY_SCOPE_INVALID, RISK_ERRORS, RISK_WRITE_REJECTED } from './risk-errors.js';

describe('FIX-RISK-001 trust and risk errors (D11)', () => {
  test('the two definitions compose into one catalog, owned by FIX-RISK-001', () => {
    const catalog = createErrorCatalog(RISK_ERRORS);
    expect(RISK_ERRORS.map((definition) => definition.code)).toEqual([
      'POLICY_SCOPE_INVALID',
      'RISK_WRITE_REJECTED',
    ]);
    expect(Object.isFrozen(RISK_ERRORS)).toBe(true);
    for (const definition of RISK_ERRORS) {
      expect(catalog.get(definition.code)).toBe(definition);
      expect(definition.owner).toBe('FIX-RISK-001');
      expect(definition.retryable).toBe(false);
    }
  });

  test('categories and statuses: an invalid scope is VALIDATION 400, a rejected write INTERNAL 500', () => {
    expect([POLICY_SCOPE_INVALID.category, POLICY_SCOPE_INVALID.status]).toEqual([
      'VALIDATION',
      400,
    ]);
    expect([RISK_WRITE_REJECTED.category, RISK_WRITE_REJECTED.status]).toEqual(['INTERNAL', 500]);
  });

  test('the codes FIX-RISK-003 owns are not defined here (H-3)', () => {
    const codes: readonly string[] = RISK_ERRORS.map((definition) => definition.code);
    for (const code of [
      'POLICY_SCOPE_CONFLICT',
      'POLICY_DEFINITION_NOT_FOUND',
      'POLICY_VERSION_NOT_FOUND',
      'POLICY_DECISION_NOT_FOUND',
      'RETENTION_HOLD_NOT_FOUND',
    ]) {
      expect(codes).not.toContain(code);
    }
  });

  test('RISK_WRITE_REJECTED serialises and logs as fixed text; its cause never reaches the body', () => {
    const cause = new Error('constraint retention_holds_reason_check: a hold reason');
    const error = new AppError(RISK_WRITE_REJECTED, { cause });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'RISK_WRITE_REJECTED',
      message: RISK_WRITE_REJECTED.message,
      retryable: false,
    });
    expect(error.cause).toBe(cause);
    const described = describeError(error);
    expect(described.error).not.toHaveProperty('details');
    expect(described.error.message).toBe(RISK_WRITE_REJECTED.message);
  });

  test('POLICY_SCOPE_INVALID carries a reason code only; the messages name no value', () => {
    const error = new AppError(POLICY_SCOPE_INVALID, { details: { reason: 'missing-ancestor' } });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'POLICY_SCOPE_INVALID',
      message: POLICY_SCOPE_INVALID.message,
      retryable: false,
      details: { reason: 'missing-ancestor' },
    });
    for (const definition of RISK_ERRORS) {
      expect(definition.message).not.toMatch(/[0-9a-f]{8}-|US-|reason:|context/i);
    }
  });
});
