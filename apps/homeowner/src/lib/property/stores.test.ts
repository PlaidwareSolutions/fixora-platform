import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { scriptedProvider } from '../test-services';

import { propertyStores } from './stores';

describe('the property stores', () => {
  it('is one set per session and is cleared at sign-out', async () => {
    const session = createSessionController({ provider: scriptedProvider() });
    const first = propertyStores(session);
    expect(propertyStores(session)).toBe(first);
    first.recentCreation.add('p');
    first.unansweredHomes.keep('me', { key: 'k', household: 'h', at: '2026-12-01T09:00:00.000Z' });
    await session.signOut();
    expect(first.recentCreation.has('p')).toBe(false);
    expect(first.unansweredHomes.all('me')).toEqual([]);
  });

  it('a page that finds nobody signed in drops what the tab kept', async () => {
    const provider = scriptedProvider({ restore: () => Promise.resolve('signed_out') });
    const session = createSessionController({ provider });
    const { unansweredHomes } = propertyStores(session);
    unansweredHomes.keep('me', { key: 'k', household: 'h', at: '2026-12-01T09:00:00.000Z' });
    await session.restore();
    expect(session.getState().status).toBe('signed_out');
    expect(unansweredHomes.all('me')).toEqual([]);
  });

  it('gives another session its own set', () => {
    const a = createSessionController({ provider: scriptedProvider() });
    const b = createSessionController({ provider: scriptedProvider() });
    propertyStores(a).recentCreation.add('p');
    expect(propertyStores(b).recentCreation.has('p')).toBe(false);
  });
});
