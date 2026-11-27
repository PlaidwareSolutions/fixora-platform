/**
 * An in-memory signal from the inbox to the header badge (FIX-HO-017 D-7): after the server recorded
 * a read, the badge reads the count again. It carries no count and no data (the badge always asks
 * the server); nothing is stored.
 */
type Listener = () => void;

export interface InboxSignal {
  subscribe(listener: Listener): () => void;
  changed(): void;
}

export function createInboxSignal(): InboxSignal {
  const listeners = new Set<Listener>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    changed() {
      for (const listener of [...listeners]) listener();
    },
  };
}

/** The app's one signal (a module value: one per page load, never persisted). */
export const inboxSignal: InboxSignal = createInboxSignal();
