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

export function startPwa(
  pwa: { readonly updates: UpdateController; readonly gate: ReplayGate },
  queue: Pick<OfflineQueue, 'hasAny' | 'subscribe'>,
  builtRuntime: boolean,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  // D6: a pending queue, or a replay in flight, holds a waiting build
  const syncPending = (): void => {
    pwa.updates.setPending(queue.hasAny() || pwa.gate.inFlight());
  };
  syncPending();
  const stopQueue = queue.subscribe(syncPending);
  const stopGate = pwa.gate.subscribe(syncPending);
  if (!builtRuntime) {
    return () => {
      stopQueue();
      stopGate();
    };
  }
  const supported = window.isSecureContext && 'serviceWorker' in navigator;
  void pwa.updates.start({
    container: supported ? navigator.serviceWorker : undefined,
    caches: 'caches' in window ? window.caches : undefined,
    enabled: SERVICE_WORKER_ENABLED,
    reload: () => {
      window.location.reload();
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
    stopQueue();
    stopGate();
    document.removeEventListener('visibilitychange', onVisible);
  };
}
