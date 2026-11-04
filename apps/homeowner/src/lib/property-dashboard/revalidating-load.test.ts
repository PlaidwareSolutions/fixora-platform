import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  INITIAL,
  type DataState,
  dropsData,
  initialKeyed,
  reduceData,
  reduceKeyed,
  viewKeyed,
} from './revalidating-load';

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

describe('keyed data (no frame of the previous property)', () => {
  it('shows loading under a new key at once and starts its state from nothing', () => {
    const a = reduceKeyed(initialKeyed<string>('a'), {
      key: 'a',
      event: { type: 'loaded', data: 'home A' },
    });
    expect(viewKeyed(a, 'a')).toEqual({
      state: { phase: 'success', data: 'home A', stale: false },
      loads: 1,
    });
    expect(viewKeyed(a, 'b')).toEqual({ state: { phase: 'loading' }, loads: 0 });
    const b = reduceKeyed(a, { key: 'b', event: { type: 'failed', state: 'offline', failure } });
    // a failure under B must not keep A's data as stale data
    expect(b.value.phase).toBe('error');
    expect(JSON.stringify(b)).not.toContain('home A');
  });

  it('counts successful loads under one key so children holding fetched data can be re-keyed', () => {
    let k = initialKeyed<string>('a');
    k = reduceKeyed(k, { key: 'a', event: { type: 'loaded', data: '1' } });
    k = reduceKeyed(k, { key: 'a', event: { type: 'loaded', data: '2' } });
    expect(k.loads).toBe(2);
  });

  it('drops the data when a child reports a 404', () => {
    const k = reduceKeyed(initialKeyed<string>('a'), {
      key: 'a',
      event: { type: 'loaded', data: 'x' },
    });
    const gone = reduceKeyed(k, {
      key: 'a',
      event: { type: 'failed', state: 'not_found', failure },
    });
    expect(gone.value.phase).toBe('error');
  });
});
