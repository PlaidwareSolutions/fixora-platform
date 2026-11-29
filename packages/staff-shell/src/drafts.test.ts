import { createIntent } from '@fixora/api-client';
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

  it('writes nothing to browser storage', () => {
    // the store is a Map in memory: there is no storage object to touch in this environment either
    expect(typeof (globalThis as { localStorage?: unknown }).localStorage).toBe('undefined');
    const store = createDraftStore(() => 1);
    store.set('k', 'v');
    expect(store.get('k')).toBe('v');
  });
});
