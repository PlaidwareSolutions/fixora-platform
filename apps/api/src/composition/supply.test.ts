import { describe, expect, test } from 'vitest';

import { INTERIM_AGREEMENT_VERSION, interimAgreementVersion } from './supply.js';

describe('the interim contractor-agreement version (OD-W3-01, founder round 16)', () => {
  test('production reads null: the agreement stays not available there', () => {
    expect(interimAgreementVersion('production')).toBeNull();
  });

  test('every non-production environment serves the interim label', () => {
    for (const env of ['development', 'staging'] as const) {
      expect(interimAgreementVersion(env)).toBe(INTERIM_AGREEMENT_VERSION);
    }
  });

  test('the label fits the version grammar the Supply application enforces', () => {
    expect(INTERIM_AGREEMENT_VERSION).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  });
});
