import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { stripComments } from './strip-comments.test-support.js';
import {
  CANDIDATE_A,
  NOW,
  OVERRIDE_ID,
  candidate,
  codeOf,
  ineligible,
} from './fixtures.test-support.js';

/**
 * Invariant 6. No source authorises an override path, so the constant is false and an OVERRIDDEN
 * admission cannot be dispatched. The deciding requirement flips the constant, replaces the first
 * test and keeps the rest.
 */

afterEach(() => {
  vi.resetModules();
  vi.doUnmock('./override-path.js');
});

describe('the override path is closed (invariant 6)', () => {
  test('the constant is false', async () => {
    const { OVERRIDE_PATH_AUTHORIZED } = await import('./override-path.js');
    expect(OVERRIDE_PATH_AUTHORIZED).toBe(false);
  });

  test('nothing but the constant switches it: no parameter, option or environment variable', () => {
    const directory = fileURLToPath(new URL('.', import.meta.url));
    const sources = readdirSync(directory).filter(
      (name) =>
        name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.includes('test-support'),
    );
    for (const name of sources) {
      const text = stripComments(readFileSync(`${directory}/${name}`, 'utf8'));
      expect(text, name).not.toMatch(/process\s*(\.|\[)|globalThis|\bglobal\b/);
      if (name !== 'eligibility.ts' && name !== 'override-path.ts') {
        expect(text, name).not.toMatch(/OVERRIDE_PATH_AUTHORIZED/);
      }
    }
    const eligibility = readFileSync(`${directory}/eligibility.ts`, 'utf8');
    const code = stripComments(eligibility);
    // The import and the single check: nothing else reads or derives the switch.
    expect(code.match(/OVERRIDE_PATH_AUTHORIZED/g)).toHaveLength(2);
  });

  test('once authorised, only the admission’s own override passes, and eligibility is not consulted', async () => {
    vi.doMock('./override-path.js', () => ({ OVERRIDE_PATH_AUTHORIZED: true }));
    const { requireDispatchEligibility } = await import('./eligibility.js');
    const overridden = candidate({
      id: CANDIDATE_A,
      eligibilityResult: 'OVERRIDDEN',
      overrideId: OVERRIDE_ID,
    });
    expect(() => {
      requireDispatchEligibility({
        candidate: overridden,
        finding: ineligible(),
        now: NOW,
        override: { overrideId: OVERRIDE_ID },
      });
    }).not.toThrow();
    for (const override of [
      null,
      undefined,
      { overrideId: '99999999-9999-4999-8999-999999999990' },
    ]) {
      expect(
        codeOf(() => {
          requireDispatchEligibility({
            candidate: overridden,
            finding: ineligible(),
            override,
            now: NOW,
          });
        }).code,
      ).toBe('FULFILLMENT_OVERRIDE_NOT_AUTHORIZED');
    }
  });
});
