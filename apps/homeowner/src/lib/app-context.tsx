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

import { type ClientReporter, consoleSink, createReporter, silentSink } from './reporting';
import type { ClientSettings } from './settings';
import { createSignInProvider } from './sign-in-provider';

/**
 * The client services of the homeowner app (FIX-HO-001 D3, D7, D12): the sign-in provider, the
 * session controller, the deep-link store, the API client (its credential hook reads the session)
 * and the reporter. Built once per page load from the settings the server passed; the session is
 * restored in an effect, so the server render never shows protected content.
 */
export interface AppServices {
  readonly settings: ClientSettings;
  readonly provider: SignInProvider;
  readonly session: SessionController;
  readonly destinations: DestinationStore;
  readonly api: ApiClient;
  readonly reporter: ClientReporter;
}

const AppContext = createContext<AppServices | null>(null);

function tabStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

function build(settings: ClientSettings): AppServices {
  const storage = tabStorage();
  const provider = createSignInProvider(settings, storage);
  const destinations = createDestinationStore(storage);
  const session = createSessionController({ provider, destinations });
  const api = createApiClient({
    baseUrl: settings.apiBaseUrl,
    client: settings.client,
    credential: () => session.credential(),
  });
  const reporter = createReporter(settings.appEnv === 'development' ? consoleSink : silentSink);
  return { settings, provider, session, destinations, api, reporter };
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
