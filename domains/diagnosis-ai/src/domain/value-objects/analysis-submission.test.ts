import { describe, expect, test } from 'vitest';

import { readAnalysisSubmission } from './analysis-submission.js';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const valid = () => ({
  outcome: 'RESULT_READY',
  providerKey: 'fixture-provider',
  modelVersionId: id(1),
  promptVersionId: id(2),
  ruleVersionId: id(3),
  inputReferences: [{ kind: 'media_asset', id: id(4) }],
  propertyContextVersion: 3,
});

describe('readAnalysisSubmission (invariants 2 and 4)', () => {
  test('accepts the closed shape', () => {
    expect(readAnalysisSubmission(valid())).toMatchObject({
      outcome: 'RESULT_READY',
      confidence: null,
    });
  });
  test('refuses anything not an object, an unknown key and a missing version reference', () => {
    for (const bad of [null, 'text', [], 7, { ...valid(), extra: 1 }]) {
      expect(readAnalysisSubmission(bad)).toBeUndefined();
    }
    for (const key of [
      'modelVersionId',
      'promptVersionId',
      'ruleVersionId',
      'inputReferences',
      'propertyContextVersion',
      'providerKey',
      'outcome',
    ]) {
      const without = Object.fromEntries(Object.entries(valid()).filter(([k]) => k !== key));
      expect(readAnalysisSubmission(without), key).toBeUndefined();
    }
  });
  test('refuses an unknown outcome, empty references, a bad confidence and duplicate ranks', () => {
    expect(readAnalysisSubmission({ ...valid(), outcome: 'MAYBE' })).toBeUndefined();
    expect(readAnalysisSubmission({ ...valid(), inputReferences: [] })).toBeUndefined();
    expect(readAnalysisSubmission({ ...valid(), confidence: 2 })).toBeUndefined();
    const h = { rank: 1, hypothesisCode: 'LEAK' };
    expect(readAnalysisSubmission({ ...valid(), hypotheses: [h, h] })).toBeUndefined();
    expect(
      readAnalysisSubmission({ ...valid(), hypotheses: [h, { ...h, rank: 2 }] })?.hypotheses,
    ).toHaveLength(2);
  });
});
