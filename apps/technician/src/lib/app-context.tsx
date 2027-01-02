'use client';

import { type ApiClient, createApiClient } from '@fixora/api-client';
import {
  type BoundSession,
  type DestinationStore,
  type SessionController,
  type SessionState,
  type SessionStatus,
  type SignInProvider,
  createDestinationStore,
  createSessionController,
} from '@fixora/auth-client';
import { usePathname } from 'next/navigation';
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { clearActionIntentsOnSignOut } from './action-intents';
import { clearFindingIntentsOnSignOut } from './finding-intents';
import { clearPartIntentsOnSignOut } from './part-intents';
import { clearTaskIntentsOnSignOut } from './task-intents';
import { clearScopeChangeIntentsOnSignOut } from './scope-change-intents';
import { clearScopeIntentsOnSignOut } from './scope-intents';
import { type NoticeName, type NoticeStore, createNoticeStore } from './notices';
import { clearOfferIntentsOnSignOut } from './pending-intents';
import { type OfflineQueue, clearOfflineQueueOnSignOut, deviceOfflineQueue } from './offline-queue';
import { type Replayer, startReplayTriggers } from './offline-replay';
import {
  type LocalStateNotice,
  checkDeviceLocalStateOnce,
  createLocalStateNotice,
} from './pwa/local-state';
import { type ReplayGate, createAppReplayGate } from './pwa/replay-gate';
import { startPwa } from './pwa/start';
import { type UpdateController, createUpdateController } from './pwa/update-controller';
import {
  type ClientReporter,
  appStamp,
  consoleSink,
  createReporter,
  silentSink,
} from './reporting';
import type { ClientSettings } from './settings';
import { createSignInProvider } from './sign-in-provider';
import {
  type AbandonmentTracker,
  createAbandonmentTracker,
  startDepartureWatch,
} from './telemetry/abandonment';
import { observeApi, startFieldTelemetry } from './telemetry/field-telemetry';
import { SERVICE_WORKER_ENABLED } from './pwa/identity';
import { followSignIns } from './shown-send';

/**
 * The client services of the technician app (FIX-TECH-001 D1; the shape of FIX-HO-001 D3, D7,
 * D12): the sign-in provider, the session controller, the deep-link store, the API client (its
 * credential hook reads the session) and the reporter. Built once per page load from the settings
 * the server passed; the session is restored in an effect, so the server render never shows
 * protected content.
 */
export interface AppServices {
  readonly settings: ClientSettings;
  readonly provider: SignInProvider;
  readonly session: SessionController;
  readonly destinations: DestinationStore;
  readonly api: ApiClient;
  readonly reporter: ClientReporter;
  readonly notices: NoticeStore;
  /** FIX-TECH-016: the offline queue and its replayer (one per page load). */
  readonly offline: { readonly queue: OfflineQueue; readonly replayer: Replayer };
  /**
   * FIX-TECH-015: the update flow, the replay gate wrapped around `offline.replayer` (a stale page
   * sends nothing by itself; a replay in flight holds an update) and the local-state notice.
   */
  readonly pwa: {
    readonly updates: UpdateController;
    readonly gate: ReplayGate;
    readonly localState: LocalStateNotice;
  };
  /** FIX-TECH-019 Part 2: what the form screens hold unsent, reported only on a real departure. */
  readonly abandonment: AbandonmentTracker;
}

export const AppContext = createContext<AppServices | null>(null);

function tabStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

function build(settings: ClientSettings): AppServices {
  const storage = tabStorage();
  const notices = createNoticeStore();
  const provider = createSignInProvider(settings, storage, {
    onRevokeFailed: () => {
      notices.raise('provider_session_may_be_live');
    },
  });
  const destinations = createDestinationStore(storage);
  const session = createSessionController({ provider, destinations });
  // FIX-TECH-007 review M1 (OD-W5-12 option A): this device's finding sends clear at every sign-out
  clearFindingIntentsOnSignOut(session);
  // FIX-TECH-008 D-6 (OD-W5-12 option A): and so do its scope sends
  clearScopeIntentsOnSignOut(session);
  // FIX-TECH-009 D-8 (OD-W5-12 option A): and so do its scope-change sends
  clearScopeChangeIntentsOnSignOut(session);
  // FIX-TECH-011 D-6 (OD-W5-12 option A): and so do its part sends
  clearPartIntentsOnSignOut(session);
  // FIX-TECH-022 D-6 (OD-W5-12 option A): and so do its task sends
  clearTaskIntentsOnSignOut(session);
  // FIX-TECH-OWNER-BIND: and so do the appointment, availability, profile and visit-time sends and
  // the offer responses (both stores are owner-bound as well)
  clearActionIntentsOnSignOut(session);
  clearOfferIntentsOnSignOut(session);
  // and a sign-in on an open page counts as opening it: what others left on the device goes
  followSignIns(session);
  // FIX-TECH-019 D-5, D-6: the strict reporter, stamped with the app, the build id and the network
  const reporter = createReporter(
    settings.appEnv === 'development' ? consoleSink : silentSink,
    appStamp(settings.client.buildId),
  );
  // FIX-TECH-019 D-7: every API failure is reported with the correlation id its call sent
  const api = observeApi(
    createApiClient({
      baseUrl: settings.apiBaseUrl,
      client: settings.client,
      credential: () => session.credential(),
    }),
    (fields) => {
      reporter.report(fields);
    },
  );
  // FIX-TECH-015 D12: update and local-state reports carry a name, the route and a closed code only
  const pwaReport = (kind: 'error' | 'funnel', name: string, code?: string): void => {
    const route = typeof window === 'undefined' ? '' : window.location.pathname;
    reporter.report({ kind, name, route, ...(code === undefined ? {} : { code }) });
  };
  // FIX-TECH-015 D8: pending local state of another build is rejected visibly, before anything reads it
  const localState = createLocalStateNotice(
    checkDeviceLocalStateOnce((reason) => {
      pwaReport('error', 'local_state_rejected', reason);
    }),
  );
  const updates = createUpdateController({ report: pwaReport });
  // FIX-TECH-016 D-4, D-7 (OD-W5-12 option A): the queue clears at every sign-out; the replayer sends it
  clearOfflineQueueOnSignOut(session);
  const queue = deviceOfflineQueue();
  // FIX-TECH-015 D6, D7: every replay goes through the gate
  const gate = createAppReplayGate({
    replayer: { api, session, queue, reporter },
    updates,
    report: (name, code) => {
      pwaReport('error', name, code);
    },
  });
  const offline = { queue, replayer: gate.replayer };
  session.onSignOut(() => {
    offline.replayer.clear();
  });
  const pwa = { updates, gate, localState };
  // FIX-TECH-019 Part 2 D-6, D-7: one tracker per page load, reporting through the strict reporter
  const abandonment = createAbandonmentTracker((fields) => {
    reporter.report(fields);
  });
  return {
    settings,
    provider,
    session,
    destinations,
    api,
    reporter,
    notices,
    offline,
    pwa,
    abandonment,
  };
}

export function AppProviders({
  settings,
  children,
}: {
  readonly settings: ClientSettings;
  readonly children: ReactNode;
}) {
  const [services] = useState(() => build(settings));
  useEffect(() => {
    void services.session.restore();
  }, [services]);
  // FIX-TECH-015 D6: the update hold follows the queue; the worker registers in built apps
  useEffect(
    () => startPwa(services.pwa, services.offline.queue, services.settings.serviceWorkerRuntime),
    [services],
  );
  // FIX-TECH-016 D-7: the queue is replayed when the device comes back online or a person signs in
  useEffect(
    () => startReplayTriggers(services.offline.replayer, services.session, window),
    [services],
  );
  // FIX-TECH-019 D-7, D-8: runtime errors, network transitions and the service worker switch,
  // registered once per page load, after the replay triggers
  useEffect(
    () =>
      startFieldTelemetry(window, {
        report: (fields) => {
          services.reporter.report(fields);
        },
        serviceWorkerEnabled: SERVICE_WORKER_ENABLED,
      }),
    [services],
  );
  // FIX-TECH-019 Part 2 D-3: a departure is a route change or the page being hidden (pagehide); a
  // screen that unmounts in the same commit as the route change is still seen (abandonment.ts)
  const path = usePathname();
  const lastPath = useRef(path);
  useEffect(() => {
    if (lastPath.current === path) return;
    lastPath.current = path;
    services.abandonment.depart();
  }, [path, services]);
  useEffect(() => startDepartureWatch(window, services.abandonment), [services]);
  return <AppContext.Provider value={services}>{children}</AppContext.Provider>;
}

export function useServices(): AppServices {
  const services = useContext(AppContext);
  if (services === null) throw new Error('useServices outside AppProviders');
  return services;
}

/**
 * G-CMD-RETRY-PERSON-1 (FIX-TECH-CMD-RETRY-PERSON plan section 0): the ONE binding of a mounted
 * screen. Taken once, at mount; every send of the screen (its owner gate, its helpers, its loops)
 * goes through it. Only for screens rendered inside `Protected`, whose children are keyed by the
 * session epoch: every generation move (a person-changing arrival, any sign-out) unmounts or
 * remounts them, so a new mount binds the new person (plan section 0.2).
 */
export function useMountBinding(): BoundSession {
  const { session } = useServices();
  const [bound] = useState(() => session.bind());
  return bound;
}

/** The session status; `restoring` during the server render and until the provider answers. */
export function useSessionStatus(): SessionStatus {
  const { session } = useServices();
  return useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getState().status,
    () => 'restoring',
  );
}

/** The whole session state (status and how a sign-out came about). */
export function useSessionState(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getState(),
    () => RESTORING,
  );
}

const RESTORING: SessionState = Object.freeze({ status: 'restoring' });

/** Whether a notice is raised (see `lib/notices.ts`); empty during the server render. */
export function useNotice(name: NoticeName): boolean {
  const { notices } = useServices();
  return useSyncExternalStore(
    (listener) => notices.subscribe(listener),
    () => notices.has(name),
    () => false,
  );
}
