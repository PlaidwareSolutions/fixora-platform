import { describe, expect, it } from 'vitest';

import type { CaseRefusal, CaseRefusalEffect } from './cases/refusals';
import { dropUnlessRetry } from './exceptions/use-exception-data';
import { type Loaded, afterFailure, newestAnswer } from './use-read';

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

describe('a late answer', () => {
  /** Answers given by hand, in any order. */
  function asked() {
    const answers = newestAnswer();
    const used: string[] = [];
    const ask = () => {
      const { promise, resolve } = Promise.withResolvers<string>();
      answers.take(promise, (value) => used.push(value));
      return async (value: string) => {
        resolve(value);
        await promise;
      };
    };
    return { answers, used, ask };
  }

  it('is not used after a newer question was asked, whichever answers first', async () => {
    const { used, ask } = asked();
    const first = ask();
    const second = ask();
    await second('refused');
    await first('the words');
    expect(used).toEqual(['refused']);

    const third = ask();
    const fourth = ask();
    await third('the words');
    await fourth('newest');
    expect(used).toEqual(['refused', 'newest']);
  });

  it('is not used once it was superseded, also before the next question', async () => {
    const { answers, used, ask } = asked();
    const answer = ask();
    answers.supersede();
    await answer('the words');
    expect(used).toEqual([]);
    await ask()('newest');
    expect(used).toEqual(['newest']);
  });
});
