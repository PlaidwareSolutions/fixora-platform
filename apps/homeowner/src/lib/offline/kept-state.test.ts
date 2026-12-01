import type { ClientState } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { DataState } from '../property-dashboard/revalidating-load';
import { forgetsKept, freshAnswer, keptMode } from './kept-state';

/** FIX-HO-019 plan D-4 to D-6 (T-KS-*): when a kept read is shown, written and forgotten. */

const failure = { kind: 'network', correlationId: 'c' } as const;
const error = (state: ClientState): DataState<string> => ({ phase: 'error', state, failure });

describe('the kept read is shown only while the server has not answered or cannot be reached', () => {
  it('T-KS-1 checking while the first load is in flight', () => {
    expect(keptMode({ phase: 'loading' })).toBe('checking');
  });

  it.each(['offline', 'timeout', 'unavailable', 'unexpected'] as const)(
    'T-KS-2 offline after a failure that may pass (%s)',
    (state) => {
      expect(keptMode(error(state))).toBe('offline');
    },
  );

  it.each(['forbidden', 'not_found', 'session_expired'] as const)(
    'T-KS-3 never after a failure that drops the data (%s)',
    (state) => {
      expect(keptMode(error(state))).toBeUndefined();
    },
  );

  it('T-KS-4 never over the server answer, fresh or held in memory and already labelled stale', () => {
    expect(keptMode({ phase: 'success', data: 'x', stale: false })).toBeUndefined();
    expect(
      keptMode({ phase: 'success', data: 'x', stale: true, state: 'offline' }),
    ).toBeUndefined();
    expect(keptMode({ phase: 'pending' })).toBeUndefined();
  });
});

describe('writing and forgetting', () => {
  it('T-KS-5 only a fresh answer is written (never data already marked stale, D-5)', () => {
    expect(freshAnswer({ phase: 'success', data: 'x', stale: false })).toBe(true);
    expect(freshAnswer({ phase: 'success', data: 'x', stale: true, state: 'offline' })).toBe(false);
    expect(freshAnswer({ phase: 'loading' })).toBe(false);
  });

  it('T-KS-6 a 403 or 404 forgets the home; other failures do not', () => {
    expect(forgetsKept('forbidden')).toBe(true);
    expect(forgetsKept('not_found')).toBe(true);
    expect(forgetsKept('offline')).toBe(false);
    expect(forgetsKept('session_expired')).toBe(false);
  });
});
