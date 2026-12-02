import { describe, expect, test } from 'vitest';

import {
  type RolloutVersionSet,
  classifyRolloutChange,
  isEvidenceReference,
  isRolloutReason,
} from './ai-rollout.js';

const SET: RolloutVersionSet = {
  modelVersionId: 'm1',
  promptVersionId: 'p1',
  ruleVersionId: 'r1',
  providerKey: 'fixture-provider',
};

/** FIX-DIAG-011 plan D-10, D-11: what a proposal changes against the active set (OD-W9-17). */
describe('classifyRolloutChange', () => {
  test('a prompt or a rule change is only that', () => {
    expect(classifyRolloutChange(SET, { ...SET, promptVersionId: 'p2' })).toEqual({
      providerChange: false,
      modelSwitch: false,
      promptChange: true,
      ruleChange: false,
      noChange: false,
    });
    expect(classifyRolloutChange(SET, { ...SET, ruleVersionId: 'r2' }).ruleChange).toBe(true);
  });

  test('the same set is no change', () => {
    expect(classifyRolloutChange(SET, { ...SET }).noChange).toBe(true);
  });

  test('another model version is a switch, and so is the first rollout of an environment', () => {
    expect(classifyRolloutChange(SET, { ...SET, modelVersionId: 'm2' }).modelSwitch).toBe(true);
    const first = classifyRolloutChange(undefined, SET);
    expect(first.modelSwitch).toBe(true);
    expect(first.noChange).toBe(false);
  });

  test('a model of another provider than the active set is a provider change (ADR-0016)', () => {
    const other = { ...SET, modelVersionId: 'm2', providerKey: 'another-provider' };
    expect(classifyRolloutChange(SET, other).providerChange).toBe(true);
    expect(classifyRolloutChange(other, SET).providerChange).toBe(true);
    // with no active set the first rollout is a model switch, refused on its own (OD-DIAG-011-01)
    expect(classifyRolloutChange(undefined, other)).toMatchObject({
      providerChange: false,
      modelSwitch: true,
    });
  });
});

describe('the evidence reference and the reason', () => {
  test('an evidence reference is an opaque token, never free text', () => {
    expect(isEvidenceReference('docs/evaluations/2026-12-01.md#run-3')).toBe(true);
    expect(isEvidenceReference('EVAL:42')).toBe(true);
    expect(isEvidenceReference('')).toBe(false);
    expect(isEvidenceReference('looks good to me')).toBe(false);
    expect(isEvidenceReference('x'.repeat(201))).toBe(false);
    expect(isEvidenceReference(42)).toBe(false);
  });

  test('a reason is 1 to 1000 characters, not blank, with no control character', () => {
    expect(isRolloutReason('evaluation reviewed')).toBe(true);
    expect(isRolloutReason('   ')).toBe(false);
    expect(isRolloutReason('a\u0000b')).toBe(false);
    expect(isRolloutReason('x'.repeat(1000))).toBe(true);
    expect(isRolloutReason('x'.repeat(1001))).toBe(false);
  });
});
