import { describe, expect, it } from 'vitest';

import type { CaseRefusal, CaseRefusalEffect } from './cases/refusals';
import { dropUnlessRetry } from './exceptions/use-exception-data';
import { type Loaded, afterFailure } from './use-read';

/**
 * What a failed read leaves of an earlier answer (FIX-OPSW-006 D-3; for a confidential list
 * FIX-HO-014 plan section 13, S-4).
 */
const refusal = (effect: CaseRefusalEffect): CaseRefusal => ({
  id: 'forbidden',
  reference: 'ref',
  effect,
});
const READY: Loaded<string, CaseRefusal> = { phase: 'ready', data: 'the words' };
const LOST = refusal('retry');

describe('a failed read', () => {
  it('keeps what an ordinary list showed, marked, whatever the failure', () => {
    for (const effect of ['retry', 'keep', 'refetch', 'second_factor'] as const) {
      expect(afterFailure(READY, refusal(effect))).toEqual({
        phase: 'ready',
        data: 'the words',
        stale: refusal(effect),
      });
    }
  });

  it('keeps a confidential list on a lost answer', () => {
    expect(afterFailure(READY, LOST, dropUnlessRetry)).toEqual({
      phase: 'ready',
      data: 'the words',
      stale: LOST,
    });
  });

  it('drops a confidential list on a refusal, and no later lost answer brings it back', () => {
    for (const effect of ['keep', 'refetch', 'second_factor', 'step_up'] as const) {
      const refused = afterFailure(READY, refusal(effect), dropUnlessRetry);
      expect(refused).toEqual({ phase: 'failed', refusal: refusal(effect) });
      const later = afterFailure(refused, LOST, dropUnlessRetry);
      expect(later).toEqual({ phase: 'failed', refusal: LOST });
      expect(JSON.stringify(later)).not.toContain('the words');
    }
  });

  it('drops a list that a lost answer had already marked', () => {
    const marked = afterFailure(READY, LOST, dropUnlessRetry);
    expect(afterFailure(marked, refusal('keep'), dropUnlessRetry)).toEqual({
      phase: 'failed',
      refusal: refusal('keep'),
    });
  });
});
