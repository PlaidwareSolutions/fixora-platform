'use client';

import { type ApiClient, createApiClient } from '@fixora/api-client';
import {
  type DestinationStore,
  type SessionController,
  type SessionState,
  type SessionStatus,
  type SignInProvider,
  createDestinationStore,
  createSessionController,
} from '@fixora/auth-client';
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';

import { clearActionIntentsOnSignOut } from './action-intents';
import { clearFindingIntentsOnSignOut } from './finding-intents';
import { clearPartIntentsOnSignOut } from './part-intents';
import { clearScopeChangeIntentsOnSignOut } from './scope-change-intents';
import { clearScopeIntentsOnSignOut } from './scope-intents';
import { type NoticeName, type NoticeStore, createNoticeStore } from './notices';
import { clearOfferIntentsOnSignOut } from './pending-intents';
import { type OfflineQueue, clearOfflineQueueOnSignOut, deviceOfflineQueue } from './offline-queue';
import { type Replayer, createReplayer, startReplayTriggers } from './offline-replay';
import { type ClientReporter, consoleSink, createReporter, silentSink } from './reporting';
import type { ClientSettings } from './settings';
import { createSignInProvider } from './sign-in-provider';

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
  // FIX-TECH-OWNER-BIND: and so do the appointment, availability, profile and visit-time sends and
  // the offer responses (both stores are owner-bound as well)
  clearActionIntentsOnSignOut(session);
  clearOfferIntentsOnSignOut(session);
  const api = createApiClient({
    baseUrl: settings.apiBaseUrl,
    client: settings.client,
    credential: () => session.credential(),
  });
  const reporter = createReporter(settings.appEnv === 'development' ? consoleSink : silentSink);
  // FIX-TECH-016 D-4, D-7 (OD-W5-12 option A): the queue clears at every sign-out; the replayer sends it
  clearOfflineQueueOnSignOut(session);
  const queue = deviceOfflineQueue();
  const offline = { queue, replayer: createReplayer({ api, session, queue, reporter }) };
  session.onSignOut(() => {
    offline.replayer.clear();
  });
  return { settings, provider, session, destinations, api, reporter, notices, offline };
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
  // FIX-TECH-016 D-7: the queue is replayed when the device comes back online or a person signs in
  useEffect(
    () => startReplayTriggers(services.offline.replayer, services.session, window),
    [services],
  );
  return <AppContext.Provider value={services}>{children}</AppContext.Provider>;
}

export function useServices(): AppServices {
  const services = useContext(AppContext);
  if (services === null) throw new Error('useServices outside AppProviders');
  return services;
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
