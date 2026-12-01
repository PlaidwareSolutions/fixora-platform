import { describe, expect, test } from 'vitest';

import { INTELLIGENCE_ERRORS } from './intelligence-errors.js';

describe('the stable errors (FIX-INT-001 D-16)', () => {
  test('every code is INTELLIGENCE_-prefixed, unique, owned and holds no value in its message', () => {
    const codes = INTELLIGENCE_ERRORS.map((error) => error.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.sort()).toEqual([
      'INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND',
      'INTELLIGENCE_EXPERIMENT_GATED',
      'INTELLIGENCE_EXPERIMENT_NOT_FOUND',
      'INTELLIGENCE_EXPERIMENT_NOT_RUNNING',
      'INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND',
      'INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND',
      'INTELLIGENCE_PROJECTION_NOT_REBUILDING',
      'INTELLIGENCE_WRITE_CONFLICT',
      'INTELLIGENCE_WRITE_REJECTED',
    ]);
    for (const error of INTELLIGENCE_ERRORS) {
      expect(error.code).toMatch(/^INTELLIGENCE_/);
      expect(error.owner).toBe('FIX-INT-001');
      expect(error.message).not.toMatch(/\{|\$/);
    }
  });
});
