import type { SessionController } from '@fixora/auth-client';

import {
  type UnansweredHomes,
  createUnansweredHomes,
} from '../onboarding-property/unanswered-homes';
import type { StorageLike } from '../pwa/local-state';
import { type RecentCreationStore, createRecentCreationStore } from './recent-creation';

/**
 * The property stores of the homeowner app (FIX-HO-002 D9; shared kernel K1). One set per session
 * controller (a `WeakMap`), cleared at sign-out and when the page finds nobody signed in, so a
 * different person signing in never sees the first person's ids. In memory, except the homes without an
 * answer, which are kept in this tab over a reload (`unanswered-homes.ts`); the composition root asks
 * for the set at start, so that they end with the person on every page.
 */
export interface PropertyStores {
  readonly recentCreation: RecentCreationStore;
  readonly unansweredHomes: UnansweredHomes;
}

const registry = new WeakMap<object, PropertyStores>();

export function propertyStores(
  session: Pick<SessionController, 'onSignOut' | 'subscribe'>,
  /** This tab's storage, given by the composition root. */
  storage: () => StorageLike | undefined = () => undefined,
): PropertyStores {
  const known = registry.get(session);
  if (known !== undefined) return known;
  const stores: PropertyStores = {
    recentCreation: createRecentCreationStore(),
    unansweredHomes: createUnansweredHomes(storage),
  };
  const clear = (): void => {
    stores.recentCreation.clear();
    stores.unansweredHomes.clear();
  };
  session.onSignOut(clear);
  session.subscribe((state) => {
    if (state.status === 'signed_out') clear();
  });
  registry.set(session, stores);
  return stores;
}
