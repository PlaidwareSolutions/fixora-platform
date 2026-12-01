import { describe, expect, test } from 'vitest';

import { ECOSYSTEM_ERRORS } from './ecosystem-errors.js';

describe('the stable errors (FIX-ECO-001 D-18)', () => {
  test('every code is ECOSYSTEM_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = ECOSYSTEM_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.sort()).toEqual([
      // FIX-ECO-005 plan D-7: the attention item's two answers
      'ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND',
      'ECOSYSTEM_ATTENTION_ITEM_RESOLVED',
      'ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND',
      'ECOSYSTEM_INTEGRATION_NOT_FOUND',
      'ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND',
      'ECOSYSTEM_PARTNER_NOT_FOUND',
      'ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND',
      'ECOSYSTEM_WRITE_CONFLICT',
      'ECOSYSTEM_WRITE_REJECTED',
    ]);
    for (const error of ECOSYSTEM_ERRORS) {
      expect(error.code).toMatch(/^ECOSYSTEM_/);
      expect(error.owner).toBe(
        error.code.startsWith('ECOSYSTEM_ATTENTION_ITEM_') ? 'FIX-ECO-005' : 'FIX-ECO-001',
      );
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
