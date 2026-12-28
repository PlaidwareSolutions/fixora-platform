import { type ApiFailure, createIntent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createDraftStore } from './drafts.js';

/** The draft store (FIX-OPSW-005 D7; AC-10, AC-11): in memory, per person, cleared on sign-out. */
describe('createDraftStore', () => {
  it('keeps what was typed and gives it back', () => {
    const store = createDraftStore(() => 1);
    store.set('review-a:note', 'typed words');
    expect(store.get('review-a:note')).toBe('typed words');
    expect(store.get('review-a:other')).toBeUndefined();
    store.set('review-a:note', '');
    expect(store.get('review-a:note')).toBeUndefined();
  });

  it('does not give one person what another typed (B13)', () => {
    let epoch = 1;
    const store = createDraftStore(() => epoch);
    store.set('review-a:note', 'first person');
    epoch = 2;
    expect(store.get('review-a:note')).toBeUndefined();
    store.set('review-a:note', 'second person');
    epoch = 1;
    expect(store.get('review-a:note')).toBeUndefined();
  });

  it('clear drops every value and every submission (B12)', () => {
    const store = createDraftStore(() => 1);
    store.set('review-a:note', 'x');
    const first = store.intentFor('review-a:close', 'body', createIntent);
    store.clear();
    expect(store.get('review-a:note')).toBeUndefined();
    expect(store.intentFor('review-a:close', 'body', createIntent)).not.toBe(first);
  });

  it('clearScope drops one review and leaves the others', () => {
    const store = createDraftStore(() => 1);
    store.set('review-a:note', 'a');
    store.set('review-b:note', 'b');
    store.clearScope('review-a');
    expect(store.get('review-a:note')).toBeUndefined();
    expect(store.get('review-b:note')).toBe('b');
  });

  it('a submission keeps its key for the same body and renews it for an edited one (AC-10, B9)', () => {
    const store = createDraftStore(() => 1);
    const a = store.intentFor('review-a:close', '{"v":1}', createIntent);
    expect(store.intentFor('review-a:close', '{"v":1}', createIntent)).toBe(a);
    const b = store.intentFor('review-a:close', '{"v":2}', createIntent);
    expect(b).not.toBe(a);
    expect(b.idempotencyKey).not.toBe(a.idempotencyKey);
    store.forgetIntent('review-a:close');
    expect(store.intentFor('review-a:close', '{"v":2}', createIntent)).not.toBe(b);
  });

  describe('a submission whose outcome is not known (openBody)', () => {
    const api = (status: number, code: string): ApiFailure => ({
      kind: 'api',
      status,
      code,
      message: 'm',
      retryable: false,
      details: {},
      correlationId: 'ref-1',
    });
    const body = (expected_version: number, text = 'x') => ({ expected_version, text });
    const lost = { kind: 'timeout', correlationId: 'ref-1' } as const;
    const sent = (epoch: () => number = () => 1) => {
      const store = createDraftStore(epoch);
      store.intentFor('s', JSON.stringify(body(1)), createIntent);
      return store;
    };

    it('is sent again as it was after the record moved on; other content is a new request', () => {
      const store = sent();
      expect(store.openBody('s', body(2))).toEqual(body(2));
      store.recordFailure('s', lost);
      expect(store.openBody('s', body(2))).toEqual(body(1));
      expect(store.openBody('s', body(2, 'y'))).toEqual(body(2, 'y'));
      expect(store.openBody('other', body(2))).toEqual(body(2));
    });

    it.each([401, 403, 429])(
      'stays open when the next try is turned away unread (%s)',
      (status) => {
        const store = sent();
        store.recordFailure('s', api(status, 'TURNED_AWAY'));
        expect(store.openBody('s', body(2))).toEqual(body(2));
        store.recordFailure('s', lost);
        store.recordFailure('s', api(status, 'TURNED_AWAY'));
        expect(store.openBody('s', body(2))).toEqual(body(1));
      },
    );

    it('stays open when the next try is not sent; one never sent is not open', () => {
      const store = sent();
      const notSent = { kind: 'aborted', correlationId: 'ref-1', notSent: true } as const;
      store.recordFailure('s', notSent);
      expect(store.openBody('s', body(2))).toEqual(body(2));
      store.recordFailure('s', lost);
      store.recordFailure('s', notSent);
      expect(store.openBody('s', body(2))).toEqual(body(1));
    });

    it('ends with a clear refusal, so the next one is a new request', () => {
      const store = sent();
      store.recordFailure('s', lost);
      store.recordFailure('s', api(409, 'VERSION_CONFLICT'));
      expect(store.openBody('s', body(2))).toEqual(body(2));
    });

    it('is never sent for another person, nor after it succeeded', () => {
      let person = 1;
      const store = sent(() => person);
      store.recordFailure('s', lost);
      person = 2;
      expect(store.openBody('s', body(2))).toEqual(body(2));
      person = 1;
      store.forgetIntent('s');
      expect(store.openBody('s', body(2))).toEqual(body(2));
    });
  });

  it('writes nothing to browser storage', () => {
    // the store is a Map in memory: there is no storage object to touch in this environment either
    expect(typeof (globalThis as { localStorage?: unknown }).localStorage).toBe('undefined');
    const store = createDraftStore(() => 1);
    store.set('k', 'v');
    expect(store.get('k')).toBe('v');
  });
});
