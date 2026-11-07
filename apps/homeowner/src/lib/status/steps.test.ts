import { describe, expect, it } from 'vitest';

import { doc, enumOf, schema, validate } from '../property-dashboard/contract-schema.test-support';
import { nextDelayMs, nextRefreshMs, nextUnchanged, POLL } from './polling';
import { STEP_VIEWS, viewOf } from './steps';

/**
 * FIX-HO-006 AC-01, AC-05: every step the contract can return has one view, an unknown step is the
 * neutral view, and the refresh rule never keeps a timer where the step cannot change.
 */
const CONTRACT_STEPS = enumOf('AnalysisStatusResponse', 'step');

describe('the step table (AC-01)', () => {
  it('holds exactly the steps of the generated contract, each with one view', () => {
    expect(Object.keys(STEP_VIEWS).sort()).toEqual([...CONTRACT_STEPS].sort());
    for (const step of CONTRACT_STEPS) expect(viewOf(step).kind, step).not.toBe('neutral');
  });

  it('an unknown step, or a prototype name, is the neutral view and never refreshes', () => {
    for (const step of ['SOMETHING_NEW', '', 'constructor', 'toString', '__proto__']) {
      expect(viewOf(step)).toEqual({ kind: 'neutral', polls: false });
    }
  });

  it('only the in-progress steps refresh by themselves; a stop, a result and an idle draft do not', () => {
    const polling = CONTRACT_STEPS.filter((s) => viewOf(s).polls).sort();
    expect(polling).toEqual(
      [
        'RECEIVED',
        'PROCESSING',
        'ANALYSING',
        'WAITING_FOR_PERSON',
        'WITH_A_PERSON',
        'PREPARING_RESULT',
      ].sort(),
    );
    expect(viewOf('STOPPED').kind).toBe('stop');
    expect(viewOf('READY').kind).toBe('ready');
  });

  it('offers a way forward only where the person must act', () => {
    const acting = CONTRACT_STEPS.filter((s) => viewOf(s).action !== undefined);
    expect(acting.sort()).toEqual(['MORE_EVIDENCE', 'NOT_SENT', 'READY']);
    // FIX-HO-007: the result is reached from READY only; PREPARING_RESULT has no way to a result
    expect(viewOf('READY').action).toBe('result');
    expect(viewOf('PREPARING_RESULT').action).toBeUndefined();
    expect(viewOf('MORE_EVIDENCE').action).toBe('capture');
    expect(viewOf('NOT_SENT').action).toBe('questions');
  });

  it('the generated document names the status operation as a bearer GET', () => {
    const op = Object.values(doc.paths['/api/v1/diagnostics/{diagnosticId}/analysis-status'] ?? {});
    expect(op).toHaveLength(1);
    expect(op[0]?.operationId).toBe('getAnalysisStatus');
    expect(validate(schema('AnalysisStatusResponse'), { step: 'x' }).length).toBeGreaterThan(0);
  });
});

describe('the refresh rule (AC-05)', () => {
  it('starts at the first delay, doubles while nothing changes and stops at the ceiling', () => {
    expect(nextDelayMs(0)).toBe(POLL.firstMs);
    expect(nextDelayMs(1)).toBe(POLL.firstMs * POLL.factor);
    expect(nextDelayMs(2)).toBe(POLL.firstMs * POLL.factor ** 2);
    expect(nextDelayMs(1000)).toBe(POLL.ceilingMs);
    expect(nextDelayMs(-3)).toBe(POLL.firstMs);
    for (let i = 0; i < 20; i += 1)
      expect(nextDelayMs(i + 1)).toBeGreaterThanOrEqual(nextDelayMs(i));
  });

  it('starts over when the version moves and counts reads that show the same version', () => {
    const a = nextUnchanged(undefined, 3);
    expect(a).toEqual({ version: 3, unchanged: 0 });
    expect(nextUnchanged(a, 3)).toEqual({ version: 3, unchanged: 1 });
    expect(nextUnchanged({ version: 3, unchanged: 5 }, 4)).toEqual({ version: 4, unchanged: 0 });
  });

  it('a timer exists only for a shown status whose step can change', () => {
    expect(nextRefreshMs({ phase: 'loading' }, 0)).toBeUndefined();
    expect(nextRefreshMs({ phase: 'error' }, 0)).toBeUndefined();
    expect(nextRefreshMs({ phase: 'pending' }, 0)).toBeUndefined();
    for (const step of ['RECEIVED', 'WITH_A_PERSON']) {
      expect(nextRefreshMs({ phase: 'success', data: { step } }, 0)).toBe(POLL.firstMs);
    }
    for (const step of ['READY', 'STOPPED', 'CANCELLED', 'NOT_SENT', 'MORE_EVIDENCE', 'NEW']) {
      expect(nextRefreshMs({ phase: 'success', data: { step } }, 0), step).toBeUndefined();
    }
  });
});
