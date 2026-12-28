import { SERVICE_WORKER_ENABLED } from './identity';
import { type DeferredPrompt, type InstallController, detectPlatform } from './install-controller';
import type { StorageLike } from './local-state';
import type { UpdateController } from './update-controller';

/**
 * The browser glue of FIX-HO-018 (run once, in an effect of `AppProviders`): registers the service
 * worker, listens for the install prompt and for the return to the tab. Built apps only (the
 * server says so in the settings; `next dev` registers nothing: its rebuilds are not releases), and only where the browser has
 * service workers in a secure context. Returns the cleanup of its listeners.
 */

/** A return to the tab looks for a new build at most this often (an engineering value, not a founder one). */
export const CHECK_INTERVAL_MS = 15 * 60 * 1000;

/** This device's storage, or nothing where the browser refuses it. */
export function deviceStorage(): StorageLike | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function standalone(): boolean {
  const iosStandalone = (navigator as Navigator & { readonly standalone?: boolean }).standalone;
  return (
    iosStandalone === true ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches)
  );
}

export function startPwa(
  pwa: { readonly updates: UpdateController; readonly install: InstallController },
  session: {
    getState(): { readonly status: string };
    subscribe(listener: () => void): () => void;
  },
  builtRuntime: boolean,
): () => void {
  if (typeof window === 'undefined' || !builtRuntime) return () => undefined;
  pwa.install.start({
    storage: deviceStorage(),
    standalone: standalone(),
    platform: detectPlatform(navigator.userAgent, navigator.maxTouchPoints),
  });
  // review m11: the first-task flag belongs to the signed-in person; a signed-out device drops it
  const onSession = (): void => {
    if (session.getState().status === 'signed_out') pwa.install.signedOut();
  };
  onSession();
  const unsubscribe = session.subscribe(onSession);
  const onPrompt = (event: Event): void => {
    pwa.install.promptAvailable(event as unknown as DeferredPrompt);
  };
  const onInstalled = (): void => {
    pwa.install.installed();
  };
  window.addEventListener('beforeinstallprompt', onPrompt);
  window.addEventListener('appinstalled', onInstalled);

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
    unsubscribe();
    window.removeEventListener('beforeinstallprompt', onPrompt);
    window.removeEventListener('appinstalled', onInstalled);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
