import { describe, expect, test } from 'vitest';

import { activeAgreementVersion } from './contractor-commands.js';
import type { SupplyRuntime } from './runtime.js';

/** FIX-CON-002 D-5: an agreement version is active only when the source names a well-formed label. */
const runtimeWith = (agreementVersion: () => string | null): SupplyRuntime =>
  ({ agreementVersion }) as unknown as SupplyRuntime;

describe('the active agreement version fails closed (OD-W3-01)', () => {
  test('none is none', () => {
    expect(activeAgreementVersion(runtimeWith(() => null))).toBeNull();
  });

  test('a well-formed label is active', () => {
    expect(activeAgreementVersion(runtimeWith(() => 'FIXTURE-V1'))).toBe('FIXTURE-V1');
  });

  test('a throwing source, an empty label and a label with spaces or wording are none', () => {
    const throwing = () => {
      throw new Error('source unavailable');
    };
    expect(activeAgreementVersion(runtimeWith(throwing))).toBeNull();
    for (const label of ['', ' ', 'has space', 'x'.repeat(65), 'The parties agree that…']) {
      expect(activeAgreementVersion(runtimeWith(() => label)), label).toBeNull();
    }
  });
});
