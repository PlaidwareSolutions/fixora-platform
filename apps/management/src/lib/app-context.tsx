'use client';

import { type ApiClient, createApiClient } from '@fixora/api-client';
import {
  type SessionController,
  type SessionState,
  type SignInProvider,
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

import { type DraftStore, createDraftStore } from './drafts';
import { guardDrafts } from './person-guard';
import { type NoticeName, type NoticeStore, createNoticeStore } from './notices';
import { type ClientReporter, consoleSink, createReporter, silentSink } from './reporting';
import type { ClientSettings } from './settings';
import { guardSessionLimit } from './session-limit';
import { createSignInProvider } from './sign-in-provider';

/**
 * The client services of the management app (FIX-OPSW-001; FIX-MGMT-001): the sign-in provider, the session
 * controller, the API client (its credential hook reads the session) and the reporter. Built once
 * per page load from the settings the server passed; the session is restored in an effect, so the
 * server render never shows the shell. Without configuration there is no API client at all.
 */
export interface AppServices {
  readonly settings: ClientSettings;
  readonly provider: SignInProvider;
  readonly session: SessionController;
  readonly api: ApiClient | undefined;
  readonly reporter: ClientReporter;
  readonly notices: NoticeStore;
  /** What an administrator typed; above the gate so it outlives the shell (A-43; FIX-MGMT-001 D8). */
  readonly drafts: DraftStore;
}

export const AppContext = createContext<AppServices | null>(null);

function tabStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** The composition root, exported so a test can prove its wiring (sign-out and person guard). */
export function build(settings: ClientSettings): AppServices {
  const notices = createNoticeStore();
  // the tab's storage is handed to the provider only for the development fixture, which keeps its
  // test token there; Fixora code itself never reads or writes it
  const provider = createSignInProvider(settings, tabStorage(), {
    onRevokeFailed: () => {
      notices.raise('provider_session_may_be_live');
    },
  });
  const session = createSessionController({ provider });
  const reporter = createReporter(settings.appEnv === 'development' ? consoleSink : silentSink);
  // FIX-SEC-004 D16: a refusal for the staff session's age signs the person out (session-limit.ts)
  const api =
    settings.configured && settings.apiBaseUrl !== undefined
      ? guardSessionLimit(
          createApiClient({
            baseUrl: settings.apiBaseUrl,
            client: settings.client,
            credential: () => session.credential(),
            // FIX-SEC-005: the cookie goes to this application's own origin only, never to the API
            ...(settings.sameOriginApi ? { credentials: 'same-origin' as const } : {}),
          }),
          session,
          notices,
          reporter,
        )
      : undefined;
  const drafts = createDraftStore(() => session.getState().epoch ?? 0);
  // an unknown person after an ended session drops what was typed (fails closed)
  guardDrafts(session, provider, drafts);
  // an explicit sign-out drops everything that was typed
  session.onSignOut(() => {
    drafts.clear();
  });
  // FIX-MGMT-001 D10: the "sign in again to confirm it is you" notice belongs to one step-up only
  session.subscribe((state) => {
    if (state.status === 'signed_in' || state.status === 'signed_out') {
      notices.dismiss('recent_sign_in_required');
    }
  });
  return { settings, provider, session, api, reporter, notices, drafts };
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

const RESTORING: SessionState = Object.freeze({ status: 'restoring' });

/** The whole session state (status, how a sign-out came about, the person epoch). */
export function useSessionState(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.getState(),
    () => RESTORING,
  );
}

/** Whether a notice is raised (see `lib/notices.ts`); empty during the server render. */
export function useNotice(name: NoticeName): boolean {
  const { notices } = useServices();
  return useSyncExternalStore(
    (listener) => notices.subscribe(listener),
    () => notices.has(name),
    () => false,
  );
}
