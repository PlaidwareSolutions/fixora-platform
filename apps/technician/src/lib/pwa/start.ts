import type { OfflineQueue } from '../offline-queue';
import { SERVICE_WORKER_ENABLED } from './identity';
import type { ReplayGate } from './replay-gate';
import type { UpdateController } from './update-controller';

/**
 * The browser glue of FIX-TECH-015 (run once, in an effect of `AppProviders`, BEFORE the replay
 * triggers start): keeps the update hold in step with the offline queue (D6 `pending`), registers
 * the service worker and looks for a new build on the return to the tab. The worker is registered
 * only in built apps (the server says so in the settings; `next dev` registers nothing) and only
 * where the browser has service workers in a secure context. The app shows no install prompt of
 * its own (OD-TECH-015-01 placeholder): `beforeinstallprompt` is not intercepted. Returns the
 * cleanup of its listeners.
 */

/** A return to the tab looks for a new build at most this often (an engineering value, not a founder one). */
export const CHECK_INTERVAL_MS = 15 * 60 * 1000;
/** While something waits, the queue is looked at again this often (an engineering value). */
export const LOOK_AGAIN_MS = 15 * 1000;

/**
 * D6 `pending` (review M1): a waiting build is held while the device keeps a queued change, while a
 * replay is in flight (its answer may hand words back), and while this tab holds words the device
 * no longer keeps (a conflict or refusal not yet back on its screen; with FIX-TECH-017 also the
 * Sync Center's log of them). Recomputed whenever the queue or the gate says something changed, and
 * again and again while something holds it: a device that could not be read tells nobody when it can be.
 */
export function connectPendingHold(
  updates: Pick<UpdateController, 'setPending' | 'setWordsHeld'>,
  queue: Pick<OfflineQueue, 'hasAny' | 'hasReadable' | 'readsNow' | 'subscribe'>,
  gate: Pick<ReplayGate, 'inFlight' | 'subscribe'> & {
    readonly replayer: Pick<ReplayGate['replayer'], 'holdsWords'>;
  },
  later: (look: () => void) => () => void = (look) => {
    const timer = setTimeout(look, LOOK_AGAIN_MS);
    return () => {
      clearTimeout(timer);
    };
  },
): () => void {
  let stopLooking: (() => void) | undefined;
  const sync = (): void => {
    stopLooking?.();
    const words = gate.replayer.holdsWords();
    updates.setWordsHeld(words);
    const waits = queue.hasAny();
    stopLooking = waits ? later(sync) : undefined;
    const other = gate.inFlight() || words;
    // nothing is known to wait: the page then says only that it cannot be read
    const unread = waits && !other && !queue.readsNow() && !queue.hasReadable();
    updates.setPending(waits || other, unread);
  };
  sync();
  const stopQueue = queue.subscribe(sync);
  const stopGate = gate.subscribe(sync);
  return () => {
    stopLooking?.();
    stopQueue();
    stopGate();
  };
}

export function startPwa(
  pwa: { readonly updates: UpdateController; readonly gate: ReplayGate },
  queue: Pick<OfflineQueue, 'hasAny' | 'hasReadable' | 'readsNow' | 'subscribe'>,
  builtRuntime: boolean,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const stopHold = connectPendingHold(pwa.updates, queue, pwa.gate);
  if (!builtRuntime) return stopHold;
  const supported = window.isSecureContext && 'serviceWorker' in navigator;
  void pwa.updates.start({
    container: supported ? navigator.serviceWorker : undefined,
    caches: 'caches' in window ? window.caches : undefined,
    enabled: SERVICE_WORKER_ENABLED,
    reload: () => {
      window.location.reload();
    },
    stopLoading: () => {
      window.stop();
    },
  });
  let lastCheck = Date.now();
  const onVisible = (): void => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastCheck < CHECK_INTERVAL_MS) return;
    lastCheck = Date.now();
    void pwa.updates.check();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    stopHold();
    document.removeEventListener('visibilitychange', onVisible);
  };
}
