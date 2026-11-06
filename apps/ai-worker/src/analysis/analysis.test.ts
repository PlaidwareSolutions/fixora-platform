import { describe, expect, test } from 'vitest';

import { assertJobTimeoutCoversAnalysis, orchestratorMinimumJobMs } from './orchestrator.js';
import { STRUCTURED_OUTPUT_VERSION, validateProviderAnswer } from './output.js';

const GOOD = { schemaVersion: STRUCTURED_OUTPUT_VERSION, output: { outcome: 'RESULT_READY' } };

describe('ValidateStructuredAIOutput (the versioned envelope)', () => {
  test('a known version around a plain object is accepted, with or without a usage report', () => {
    expect(validateProviderAnswer(GOOD)).toEqual({
      ok: true,
      output: GOOD.output,
      usage: undefined,
    });
    expect(
      validateProviderAnswer({ ...GOOD, usage: { inputUnits: 3, outputUnits: 0 } }),
    ).toMatchObject({ ok: true, usage: { inputUnits: 3, outputUnits: 0 } });
  });

  test('anything else is refused: other versions, shapes of the envelope and of the usage report', () => {
    const refused: unknown[] = [
      undefined,
      null,
      'RESULT_READY',
      42,
      [],
      {},
      { output: GOOD.output },
      { ...GOOD, schemaVersion: 2 },
      { ...GOOD, schemaVersion: '1' },
      { ...GOOD, schemaVersion: 0 },
      { schemaVersion: 1 },
      { schemaVersion: 1, output: null },
      { schemaVersion: 1, output: 'text' },
      { schemaVersion: 1, output: ['RESULT_READY'] },
      { ...GOOD, usage: null },
      { ...GOOD, usage: { inputUnits: 1 } },
      { ...GOOD, usage: { inputUnits: -1, outputUnits: 0 } },
      { ...GOOD, usage: { inputUnits: 1.5, outputUnits: 0 } },
      { ...GOOD, usage: { inputUnits: '1', outputUnits: 0 } },
    ];
    for (const answer of refused) {
      expect(validateProviderAnswer(answer), JSON.stringify(answer)).toEqual({ ok: false });
    }
  });
});

describe('the job bound covers one analysis (no default for any value)', () => {
  const settings = {
    callTimeoutMs: 1_000,
    providerAttempts: 3,
    backoffMs: 100,
    readLinkSeconds: 60,
  };

  test('the minimum is every call at its bound plus every back-off wait', () => {
    // 3 calls of 1000 ms, waits of 100 and 200 ms
    expect(orchestratorMinimumJobMs(settings)).toBe(3_300);
    expect(orchestratorMinimumJobMs({ ...settings, providerAttempts: 1 })).toBe(1_000);
  });

  test('a shorter job bound, a missing one and a non-integer are refused; the exact minimum is accepted', () => {
    expect(() => {
      assertJobTimeoutCoversAnalysis(settings, 3_299);
    }).toThrow(TypeError);
    expect(() => {
      assertJobTimeoutCoversAnalysis(settings, undefined);
    }).toThrow(TypeError);
    expect(() => {
      assertJobTimeoutCoversAnalysis(settings, 0);
    }).toThrow(TypeError);
    expect(() => {
      assertJobTimeoutCoversAnalysis(settings, 3_300.5);
    }).toThrow(TypeError);
    expect(() => {
      assertJobTimeoutCoversAnalysis(settings, 3_300);
    }).not.toThrow();
  });
});
