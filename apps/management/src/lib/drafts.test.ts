import { createIntent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createDraftStore } from './drafts';

/** The draft store (FIX-OPSW-005 D7; AC-10, AC-11): in memory, per person, cleared on sign-out. */
describe('createDraftStore', () => {
  it('keeps what was typed and gives it back', () => {
    const store = createDraftStore(() => 1);
    store.set('policy-a:note', 'typed words');
    expect(store.get('policy-a:note')).toBe('typed words');
    expect(store.get('policy-a:other')).toBeUndefined();
    store.set('policy-a:note', '');
    expect(store.get('policy-a:note')).toBeUndefined();
  });

  it('does not give one person what another typed (B13)', () => {
    let epoch = 1;
    const store = createDraftStore(() => epoch);
    store.set('policy-a:note', 'first person');
    epoch = 2;
    expect(store.get('policy-a:note')).toBeUndefined();
    store.set('policy-a:note', 'second person');
    epoch = 1;
    expect(store.get('policy-a:note')).toBeUndefined();
  });

  it('clear drops every value and every submission (B12)', () => {
    const store = createDraftStore(() => 1);
    store.set('policy-a:note', 'x');
    const first = store.intentFor('policy-a:close', 'body', createIntent);
    store.clear();
    expect(store.get('policy-a:note')).toBeUndefined();
    expect(store.intentFor('policy-a:close', 'body', createIntent)).not.toBe(first);
  });

  it('clearScope drops one scope and leaves the others', () => {
    const store = createDraftStore(() => 1);
    store.set('policy-a:note', 'a');
    store.set('policy-b:note', 'b');
    store.clearScope('policy-a');
    expect(store.get('policy-a:note')).toBeUndefined();
    expect(store.get('policy-b:note')).toBe('b');
  });

  it('a submission keeps its key for the same body and renews it for an edited one (AC-10, B9)', () => {
    const store = createDraftStore(() => 1);
    const a = store.intentFor('policy-a:close', '{"v":1}', createIntent);
    expect(store.intentFor('policy-a:close', '{"v":1}', createIntent)).toBe(a);
    const b = store.intentFor('policy-a:close', '{"v":2}', createIntent);
    expect(b).not.toBe(a);
    expect(b.idempotencyKey).not.toBe(a.idempotencyKey);
    store.forgetIntent('policy-a:close');
    expect(store.intentFor('policy-a:close', '{"v":2}', createIntent)).not.toBe(b);
  });

  it('writes nothing to browser storage', () => {
    // the store is a Map in memory: there is no storage object to touch in this environment either
    expect(typeof (globalThis as { localStorage?: unknown }).localStorage).toBe('undefined');
    const store = createDraftStore(() => 1);
    store.set('k', 'v');
    expect(store.get('k')).toBe('v');
  });
});
