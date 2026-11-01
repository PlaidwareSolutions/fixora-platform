import {
  type StatusNotice,
  type StreamResource,
  readStatusNotice,
  readStreamResource,
} from './notice.js';

export type StatusListener = (notice: StatusNotice) => void;

/**
 * The port an owning domain publishes through after its transaction commits, and a stream subscribes
 * through (FIX-API-006, decision D7). Delivery is a hint: a listener may miss a notice (another
 * instance published it, the stream reconnected), which is safe because every connection starts by
 * refetching the authoritative resource.
 */
export interface StatusNotifier {
  /** Tells every current subscriber of the notice's resource that it changed. Never throws for a listener's failure. */
  publish(notice: StatusNotice): void;
  /** Listens for one resource's notices; returns the function that stops listening (idempotent). */
  subscribe(resource: StreamResource, listener: StatusListener): () => void;
}

export interface LocalStatusNotifier extends StatusNotifier {
  /** How many listeners are subscribed, over all resources: for tests and diagnostics. */
  readonly subscribers: () => number;
}

const keyOf = (resource: StreamResource): string => `${resource.type}\u0000${resource.id}`;

/**
 * The process-local notifier: a notice reaches the listeners of this process only. Cross-instance
 * fan-out (Redis purpose `fanout`) arrives behind the same port with the first stream whose publisher
 * runs in another process. A listener that throws is isolated: the others still receive the notice.
 */
export function createLocalStatusNotifier(): LocalStatusNotifier {
  const listeners = new Map<string, Set<StatusListener>>();
  let count = 0;
  return Object.freeze({
    subscribers: () => count,
    publish(notice: StatusNotice): void {
      const read = readStatusNotice(notice);
      if (read === undefined) {
        throw new TypeError(
          'StatusNotifier.publish: notice must be { resource: { type, id }, version? }',
        );
      }
      for (const listener of [...(listeners.get(keyOf(read.resource)) ?? [])]) {
        try {
          listener(read);
        } catch {
          // one stream's failure is that stream's; it never stops the others
        }
      }
    },
    subscribe(resource: StreamResource, listener: StatusListener): () => void {
      const read = readStreamResource(resource);
      if (read === undefined || typeof listener !== 'function') {
        throw new TypeError(
          'StatusNotifier.subscribe: needs a { type, id } resource and a listener',
        );
      }
      const key = keyOf(read);
      const set = listeners.get(key) ?? new Set<StatusListener>();
      listeners.set(key, set);
      const own: StatusListener = (notice) => {
        listener(notice);
      };
      set.add(own);
      count += 1;
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        set.delete(own);
        count -= 1;
        if (set.size === 0) listeners.delete(key);
      };
    },
  });
}
