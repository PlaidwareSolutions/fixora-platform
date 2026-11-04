import { describe, expect, it } from 'vitest';

import { createRecentCreationStore } from './recent-creation';

describe('the recent-creation store', () => {
  it('remembers, forgets and clears ids', () => {
    const store = createRecentCreationStore();
    store.add('a');
    store.add('b');
    expect(store.has('a')).toBe(true);
    store.remove('a');
    expect(store.has('a')).toBe(false);
    store.clear();
    expect(store.has('b')).toBe(false);
  });

  it('stays bounded, dropping the oldest', () => {
    const store = createRecentCreationStore();
    for (let i = 0; i < 60; i += 1) store.add(`id-${String(i)}`);
    expect(store.has('id-0')).toBe(false);
    expect(store.has('id-59')).toBe(true);
  });
});
