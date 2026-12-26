import type { ServicesView } from './load';

/**
 * How many services are open, as the last full read of this page load counted them: the number beside
 * "Services" in the menu. In memory only. It is unknown until the home or Services page has read it,
 * and forgotten when the person may be changing it (a request, visit or booking page) or changes.
 */
let count: number | undefined;
const listeners = new Set<() => void>();

export const openCount = Object.freeze({
  get: (): number | undefined => count,
  set(next: number | undefined): void {
    if (next === count) return;
    count = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
});

/** Pages where the number can change under the person: a case or a request is being acted on. */
export const mayChangeCount = (path: string): boolean =>
  path.startsWith('/diagnose') || path.startsWith('/service/');

/** The number to show for a whole answer; unknown when older cases may exist or a part was refused. */
export const countOf = (
  view: Pick<ServicesView, 'open' | 'mayHaveOlder' | 'notRead'>,
): number | undefined => (view.mayHaveOlder || view.notRead ? undefined : view.open.length);
