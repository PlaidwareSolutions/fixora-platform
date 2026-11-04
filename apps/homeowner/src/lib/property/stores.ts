import type { SessionController } from '@fixora/auth-client';

import { type RecentCreationStore, createRecentCreationStore } from './recent-creation';

/**
 * The in-memory property stores of the homeowner app (FIX-HO-002 D9; shared kernel K1). One set per
 * session controller (a `WeakMap`), cleared by `session.onSignOut`, registered once, so no change to
 * `app-context.tsx` is needed and a different person signing in never sees the first person's ids.
 */
export interface PropertyStores {
  readonly recentCreation: RecentCreationStore;
}

const registry = new WeakMap<object, PropertyStores>();

export function propertyStores(session: Pick<SessionController, 'onSignOut'>): PropertyStores {
  const known = registry.get(session);
  if (known !== undefined) return known;
  const stores: PropertyStores = { recentCreation: createRecentCreationStore() };
  session.onSignOut(() => {
    stores.recentCreation.clear();
  });
  registry.set(session, stores);
  return stores;
}
