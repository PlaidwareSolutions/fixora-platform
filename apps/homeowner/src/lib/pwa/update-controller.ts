import { CACHE_PREFIX, SKIP_WAITING_MESSAGE } from './sw-script';

/**
 * The update controller (FIX-HO-018 D5 to D7; Client Experience Standard section 11): registers the
 * service worker, notices a new build, and applies it ONLY when the person asks, never during a
 * critical workflow, and never on its own. Pure over injected browser objects, so the unit tests
 * drive every path with fakes.
 *
 * - A new build is "ready" once its worker is installed and waiting while this page is controlled.
 * - While the page is in a critical workflow (`setHeld(true)`: capture and upload, a page holding
 *   typed work in memory) nothing is offered, and `apply` refuses.
 * - `apply` (the person's "Update now") tells the waiting worker to take over, waits for the
 *   controller to change (bounded), then reloads. Every reload re-checks the hold: if the person
 *   has meanwhile moved into a critical workflow, the reload waits until the hold ends (review m5).
 *   The page never reloads for any other reason: a build activated from another tab is only
 *   announced ("updated_elsewhere").
 * - Failures are reported (section 11 item 7, section 29) and never break a screen.
 *
 * `CLIENT_VERSION_UNSUPPORTED` (section 32) is deliberately not handled: the API never sends it,
 * and a forced update could loop on the same build (review m6; plan hand-off H-4).
 */

export type UpdateStatus = 'idle' | 'ready' | 'applying' | 'updated_elsewhere';

export interface UpdateSnapshot {
  readonly status: UpdateStatus;
  readonly held: boolean;
  readonly dismissed: boolean;
}

export interface WorkerLike {
  readonly state: string;
  postMessage(message: unknown): void;
  addEventListener(type: 'statechange', listener: () => void): void;
}

export interface RegistrationLike {
  readonly waiting: WorkerLike | null;
  readonly installing: WorkerLike | null;
  update(): Promise<unknown>;
  unregister(): Promise<boolean>;
  addEventListener(type: 'updatefound', listener: () => void): void;
}

export interface ContainerLike {
  readonly controller: unknown;
  register(url: string, options: RegistrationOptions): Promise<RegistrationLike>;
  getRegistrations(): Promise<readonly RegistrationLike[]>;
  addEventListener(type: 'controllerchange', listener: () => void): void;
}

export interface CacheStorageLike {
  keys(): Promise<readonly string[]>;
  delete(name: string): Promise<boolean>;
}

export type UpdateReport = (
  kind: 'funnel' | 'error',
  name:
    'pwa_update_available' | 'pwa_update_applied' | 'pwa_registration_failed' | 'pwa_update_failed',
  code?: string,
) => void;

export interface UpdateControllerOptions {
  readonly report: UpdateReport;
  /** How long `apply` waits for the new worker to take control before reloading anyway. */
  readonly takeoverTimeoutMs?: number;
}

export interface StartOptions {
  readonly container: ContainerLike | undefined;
  readonly caches: CacheStorageLike | undefined;
  readonly enabled: boolean;
  readonly reload: () => void;
  /** Cancels a load that is still pending (`window.stop`). */
  readonly stopLoading: () => void;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
}

export interface UpdateController {
  /** Registers the worker (or, when disabled, removes every registration and cache of this app). */
  start(options: StartOptions): Promise<void>;
  getSnapshot(): UpdateSnapshot;
  subscribe(listener: () => void): () => void;
  /** True while the page is in a critical workflow; nothing is offered, applied or reloaded. */
  setHeld(held: boolean): void;
  /** Asks the browser to look for a new build now (on return to the tab). */
  check(): Promise<void>;
  /** "Not now": hides the offer until a newer build is found. */
  dismiss(): void;
  /** The person's "Update now". Returns false, and does nothing, while a workflow holds the page. */
  apply(): boolean;
}

export const SERVICE_WORKER_URL = '/sw.js';
const TAKEOVER_TIMEOUT_MS = 10_000;

export function createUpdateController(options: UpdateControllerOptions): UpdateController {
  let snapshot: UpdateSnapshot = Object.freeze({ status: 'idle', held: false, dismissed: false });
  const listeners = new Set<() => void>();
  let registration: RegistrationLike | undefined;
  let started: StartOptions | undefined;
  let requested = false;
  let reloaded = false;
  /** A newer build took control of this page (`controllerchange`). */
  let takenOver = false;
  /**
   * The reload ran before the new worker took control (the bounded wait ran out). If the takeover
   * then happens while that reload is still loading, the reload is asked again once
   * (G-TECH-015-FLAKE-1, ported from the technician controller; see `controllerchange` below).
   */
  let reloadedBeforeTakeover = false;
  /** A reload is due but the page entered a critical workflow: it runs when the hold ends. */
  let reloadDeferred = false;
  /** The first reload is hung and must be replaced: the next reload cancels it first. */
  let replaceHungLoad = false;

  const set = (change: Partial<UpdateSnapshot>): void => {
    const next = { ...snapshot, ...change };
    if (
      next.status === snapshot.status &&
      next.held === snapshot.held &&
      next.dismissed === snapshot.dismissed
    )
      return;
    snapshot = Object.freeze(next);
    for (const listener of [...listeners]) listener();
  };

  const report: UpdateReport = (kind, name, code) => {
    try {
      options.report(kind, name, code);
    } catch {
      // reporting never breaks the update flow
    }
  };

  /** Every reload goes through here: never while the page is in a critical workflow (m5). */
  const reloadWhenFree = (): void => {
    if (reloaded || started === undefined) return;
    if (snapshot.held) {
      reloadDeferred = true;
      return;
    }
    reloaded = true;
    reloadDeferred = false;
    reloadedBeforeTakeover = requested && !takenOver;
    if (replaceHungLoad) {
      replaceHungLoad = false;
      report('error', 'pwa_update_failed', 'reload_retried');
      // G-HO-018-FLAKE-2: the browser drops a reload identical to one still pending, so the hung one
      // is cancelled first. Only here, right before the reload: it also cancels every request the
      // page is sending
      started.stopLoading();
    }
    started.reload();
  };

  const ready = (): void => {
    if (snapshot.status === 'applying') return;
    if (snapshot.status !== 'ready') report('funnel', 'pwa_update_available');
    set({ status: 'ready', dismissed: false });
  };

  const watch = (registered: RegistrationLike, container: ContainerLike): void => {
    if (registered.waiting !== null && container.controller !== null) ready();
    registered.addEventListener('updatefound', () => {
      const worker = registered.installing;
      if (worker === null) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && container.controller !== null) ready();
        if (worker.state === 'redundant' && snapshot.status === 'applying') {
          report('error', 'pwa_update_failed', 'worker_redundant');
        }
      });
    });
    container.addEventListener('controllerchange', () => {
      takenOver = true;
      // G-TECH-015-FLAKE-1: Chromium stops the old worker before the new one takes over; a request
      // from any open page in that moment (Next's link prefetches right after a load, a poll) starts
      // it again and the takeover stalls until a navigation arrives. The fallback reload is that
      // navigation: it is handed to the old worker, which is then stopped under it, and the load can
      // hang for minutes. This page is still here, so the takeover happened during that reload:
      // asking for the reload again replaces the hung load with one the new worker serves. A reload
      // that already replaced the page never runs this.
      if (reloadedBeforeTakeover) {
        // the person may have moved into a critical workflow since: then it waits, like every reload
        reloadedBeforeTakeover = false;
        replaceHungLoad = true;
        reloaded = false;
        reloadWhenFree();
        return;
      }
      if (requested) {
        reloadWhenFree();
        return;
      }
      if (snapshot.status !== 'applying') set({ status: 'updated_elsewhere', dismissed: false });
    });
  };

  const removeEverything = async (start: StartOptions): Promise<void> => {
    try {
      const registrations = await (start.container?.getRegistrations() ?? Promise.resolve([]));
      await Promise.all(registrations.map((each) => each.unregister()));
      const caches = start.caches;
      if (caches !== undefined) {
        const names = await caches.keys();
        await Promise.all(
          names.filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name)),
        );
      }
    } catch {
      report('error', 'pwa_update_failed', 'unregister_failed');
    }
  };

  const check = async (): Promise<void> => {
    if (registration === undefined) return;
    try {
      await registration.update();
    } catch {
      report('error', 'pwa_update_failed', 'update_check_failed');
    }
  };

  const controller: UpdateController = {
    async start(start) {
      started = start;
      if (!start.enabled) {
        await removeEverything(start);
        return;
      }
      const container = start.container;
      if (container === undefined) return;
      try {
        registration = await container.register(SERVICE_WORKER_URL, {
          scope: '/',
          updateViaCache: 'none',
        });
      } catch {
        report('error', 'pwa_registration_failed', 'register_rejected');
        return;
      }
      // a browser (or a test harness) that blocks workers may resolve with no registration at all
      const resolved = registration as RegistrationLike | undefined | null;
      if (resolved === undefined || resolved === null) {
        registration = undefined;
        report('error', 'pwa_registration_failed', 'no_registration');
        return;
      }
      watch(registration, container);
      // Switched on again while a page from before the switch-off is still open: the browser brings
      // that page's registration back, the old worker still active and the switched-off one waiting
      // to replace it, and looks for nothing newer. The next load is then handed to the old worker,
      // which is stopped under it, and hangs. Asking for the newest build here puts it in the
      // switched-off one's place. For an ordinary waiting build this is the check every load does
      if (registration.waiting !== null) await check();
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setHeld(held) {
      set({ held });
      if (!held && reloadDeferred) reloadWhenFree();
    },
    check,
    dismiss() {
      if (snapshot.status === 'ready' || snapshot.status === 'updated_elsewhere') {
        set({ dismissed: true });
      }
    },
    apply() {
      if (snapshot.held) return false;
      if (snapshot.status !== 'ready' && snapshot.status !== 'updated_elsewhere') return false;
      if (started === undefined) return false;
      const start = started;
      report('funnel', 'pwa_update_applied', 'offered');
      set({ status: 'applying' });
      const waiting = registration?.waiting ?? null;
      if (waiting === null) {
        // nothing waiting (a build activated elsewhere): a reload loads the newest pages, which
        // are never cached
        reloadWhenFree();
        return true;
      }
      requested = true;
      try {
        waiting.postMessage({ type: SKIP_WAITING_MESSAGE });
      } catch {
        report('error', 'pwa_update_failed', 'message_failed');
        reloadWhenFree();
        return true;
      }
      const timer = start.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
      timer(() => {
        if (!reloaded && !reloadDeferred) {
          report('error', 'pwa_update_failed', 'takeover_timeout');
          reloadWhenFree();
        }
      }, options.takeoverTimeoutMs ?? TAKEOVER_TIMEOUT_MS);
      return true;
    },
  };
  return Object.freeze(controller);
}

/**
 * What the page shows for a snapshot. `applying` is shown even on a critical page (the person
 * asked for it); there it says the reload waits until they have finished (`applying_held`).
 */
export type UpdateNotice = 'none' | 'ready' | 'updated_elsewhere' | 'applying' | 'applying_held';

export function updateNoticeFor(snapshot: UpdateSnapshot): UpdateNotice {
  if (snapshot.status === 'applying') return snapshot.held ? 'applying_held' : 'applying';
  if (snapshot.held || snapshot.dismissed) return 'none';
  if (snapshot.status === 'ready') return 'ready';
  if (snapshot.status === 'updated_elsewhere') return 'updated_elsewhere';
  return 'none';
}
