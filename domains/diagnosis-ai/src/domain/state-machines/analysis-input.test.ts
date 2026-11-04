import { describe, expect, test } from 'vitest';

import { ANALYSIS_OUTCOMES } from '../value-objects/vocabulary.js';
import { ANALYSIS_FAILURE_REASONS, classifyProviderOutput } from './analysis-input.js';

describe('classifyProviderOutput (invariant 4, D-3)', () => {
  test('a plain object with a closed outcome is accepted', () => {
    for (const outcome of ANALYSIS_OUTCOMES) {
      expect(classifyProviderOutput({ outcome, extra: 1 })).toEqual({ ok: true, outcome });
    }
  });

  test('everything else is MALFORMED_OUTPUT, and the raw value is never echoed', () => {
    const bad: unknown[] = [
      undefined,
      null,
      '',
      'RESULT_READY',
      '{"outcome":"RESULT_READY"}',
      42,
      [],
      [{ outcome: 'RESULT_READY' }],
      {},
      { outcome: 'result_ready' },
      { outcome: 'DIAGNOSED' },
      { outcome: 7 },
      { outcome: null },
      Object.create({ outcome: 'RESULT_READY' }) as unknown,
    ];
    for (const raw of bad) {
      const out = classifyProviderOutput(raw);
      expect(out, String(raw)).toEqual({ ok: false, reason: 'MALFORMED_OUTPUT' });
    }
  });

  test('the failure reasons are a closed set', () => {
    expect(ANALYSIS_FAILURE_REASONS).toEqual(['TIMEOUT', 'PROVIDER_ERROR', 'MALFORMED_OUTPUT']);
  });
});
