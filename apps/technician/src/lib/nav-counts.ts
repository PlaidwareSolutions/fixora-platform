/**
 * The two small numbers in the menu: open job offers and unread notices. Each is the last thing the
 * server answered, held in this page's memory and dropped when the person leaves; a read that failed
 * shows no number, never an old one. The numbers decide nothing: every page reads its own list.
 */
export interface NavCounts {
  readonly offers: number | undefined;
  readonly unread: number | undefined;
}
export const NO_COUNTS: NavCounts = Object.freeze({ offers: undefined, unread: undefined });

export interface NavCountStore {
  get(): NavCounts;
  set(part: Partial<NavCounts>): void;
  clear(): void;
  /** Asks whoever reads the counts to read them again. */
  ask(): void;
  onAsk(listener: () => void): () => void;
  subscribe(listener: () => void): () => void;
}

export function createNavCounts(): NavCountStore {
  let current = NO_COUNTS;
  const listeners = new Set<() => void>();
  const askers = new Set<() => void>();
  const listen = (to: Set<() => void>, listener: () => void) => {
    to.add(listener);
    return () => {
      to.delete(listener);
    };
  };
  const put = (next: NavCounts): void => {
    if (next.offers === current.offers && next.unread === current.unread) return;
    current = next;
    for (const listener of [...listeners]) listener();
  };
  return Object.freeze({
    get: () => current,
    set: (part: Partial<NavCounts>) => {
      put(Object.freeze({ ...current, ...part }));
    },
    clear: () => {
      put(NO_COUNTS);
    },
    ask: () => {
      for (const listener of [...askers]) listener();
    },
    onAsk: (listener: () => void) => listen(askers, listener),
    subscribe: (listener: () => void) => listen(listeners, listener),
  });
}

/** One per page load; never stored. */
export const navCounts: NavCountStore = createNavCounts();

/** What is drawn beside a name ("9+" from ten on) and what is said with it; nothing for none. */
export function countView(
  count: number | undefined,
  one: string,
  many: string,
): { readonly shown: string; readonly said: string } | undefined {
  if (count === undefined || !Number.isSafeInteger(count) || count <= 0) return undefined;
  return {
    shown: count > 9 ? '9+' : String(count),
    said: `${String(count)} ${count === 1 ? one : many}`,
  };
}
