import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { INITIAL, type DataState, dropsData, reduceData } from './revalidating-load';

const failure = { kind: 'network', correlationId: 'c' } as unknown as ApiFailure;
const loaded: DataState<string> = { phase: 'success', data: 'home', stale: false };

describe('revalidating load (AC-07, AC-09)', () => {
  it('starts loading and shows data once loaded', () => {
    expect(reduceData(INITIAL as DataState<string>, { type: 'loaded', data: 'home' })).toEqual(
      loaded,
    );
  });

  it('keeps the previous data, labelled stale, only through a retryable failure', () => {
    for (const state of ['unavailable', 'timeout', 'offline', 'unexpected'] as const) {
      expect(reduceData(loaded, { type: 'failed', state, failure })).toMatchObject({
        phase: 'success',
        data: 'home',
        stale: true,
        state,
      });
    }
  });

  it('drops the data on 403, 404, an ended session and any other state', () => {
    for (const state of [
      'forbidden',
      'not_found',
      'session_expired',
      'account_restricted',
      'validation',
    ] as const) {
      const next = reduceData(loaded, { type: 'failed', state, failure });
      expect(next.phase).toBe('error');
      expect(JSON.stringify(next)).not.toContain('home');
      expect(dropsData(state)).toBe(true);
    }
  });

  it('drops everything on sign-out and recovers when a later load succeeds', () => {
    expect(reduceData(loaded, { type: 'signed_out' })).toEqual({ phase: 'loading' });
    const stale = reduceData(loaded, { type: 'failed', state: 'offline', failure });
    expect(reduceData(stale, { type: 'loaded', data: 'again' })).toEqual({
      phase: 'success',
      data: 'again',
      stale: false,
    });
  });

  it('is an error, not stale, when a first load fails', () => {
    expect(
      reduceData(INITIAL as DataState<string>, { type: 'failed', state: 'offline', failure }).phase,
    ).toBe('error');
  });
});
