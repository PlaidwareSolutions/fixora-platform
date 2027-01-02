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

import { type NoticeName, type NoticeStore, createNoticeStore } from './notices';
import { type KeptReads, browserCaches, createKeptReads } from './offline/kept-reads';
import { startNetworkReports } from './offline/network';
import { wireKeptReads } from './offline/wire';
import { observeFirstTask } from './pwa/critical';
import { type InstallController, createInstallController } from './pwa/install-controller';
import { type UpdateController, createUpdateController } from './pwa/update-controller';
import { SERVICE_WORKER_ENABLED } from './pwa/identity';
import {
  type ClientReporter,
  appStamp,
  consoleSink,
  createReporter,
  silentSink,
} from './reporting';
import { propertyStores } from './property/stores';
import type { ClientSettings } from './settings';
import { startPwa } from './pwa/start';
import { observeApi, startPageTelemetry } from './telemetry/field-telemetry';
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
  readonly notices: NoticeStore;
  /** FIX-HO-018: the service worker's update flow and the install offer (started in an effect). */
  readonly pwa: { readonly updates: UpdateController; readonly install: InstallController };
  /** FIX-HO-019: the reads kept on this device for offline viewing (cleared when the session ends). */
  readonly kept: KeptReads;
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
  // FIX-HO-020: the strict reporter, stamped with the app, its version and this page load's session
  const base = createReporter(
    settings.appEnv === 'development' ? consoleSink : silentSink,
    appStamp(settings.client.version),
  );
  const route = (): string => (typeof window === 'undefined' ? '' : window.location.pathname);
  const updates = createUpdateController({
    report: (kind, name, code) => {
      base.report({ kind, name, route: route(), ...(code === undefined ? {} : { code }) });
    },
  });
  const install = createInstallController({
    report: (kind, name, code) => {
      base.report({ kind, name, route: route(), ...(code === undefined ? {} : { code }) });
    },
  });
  // FIX-HO-020 D-7: every failed call reports `api_failed` with the correlation id it sent
  const api = observeApi(
    createApiClient({
      baseUrl: settings.apiBaseUrl,
      client: settings.client,
      credential: () => session.credential(),
    }),
    (fields) => {
      base.report(fields);
    },
  );
  // FIX-HO-018: a server-confirmed first task allows the install offer
  const reporter = observeFirstTask(base, () => {
    install.firstTaskCompleted();
  });
  // FIX-HO-019 D-3: written only by the two approved screens; D-9: cleared when the session ends
  const kept = createKeptReads({
    enabled: SERVICE_WORKER_ENABLED,
    caches: browserCaches(),
    origin: typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
    onReject: (reason) => {
      base.report({ kind: 'error', name: 'kept_read_rejected', route: route(), code: reason });
    },
    onClearFailed: () => {
      base.report({
        kind: 'error',
        name: 'kept_read_clear_failed',
        route: route(),
        code: 'refused',
      });
    },
  });
  if (typeof window !== 'undefined') wireKeptReads(session, kept);
  // what they keep in this tab ends with the person on every page, not only on the property pages
  propertyStores(session, () => storage);
  return {
    settings,
    provider,
    session,
    destinations,
    api,
    reporter,
    notices,
    pwa: { updates, install },
    kept,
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
  useEffect(
    () => startPwa(services.pwa, services.session, services.settings.serviceWorkerRuntime),
    [services],
  );
  useEffect(() => startNetworkReports(services.reporter), [services]);
  // FIX-HO-020 D-7, D-8: runtime errors and the service worker switch's exposure
  useEffect(
    () =>
      startPageTelemetry(window, {
        report: (fields) => {
          services.reporter.report(fields);
        },
        serviceWorkerEnabled: SERVICE_WORKER_ENABLED,
      }),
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
