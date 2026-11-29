'use client';

import { type ApiClient, createApiClient } from '@fixora/api-client';
import {
  type SessionController,
  type SessionState,
  type SignInProvider,
  createSessionController,
} from '@fixora/auth-client';
import { type ReactNode, createContext, useContext, useSyncExternalStore } from 'react';

import { type DraftStore, createDraftStore } from './drafts.js';
import { type NoticeName, type NoticeStore, createNoticeStore } from './notices.js';
import { guardDrafts } from './person-guard.js';
import type { StaffShellProfile } from './profile.js';
import { type ClientReporter, consoleSink, createReporter, silentSink } from './reporting.js';
import { guardSessionLimit } from './session-limit.js';

/**
 * The client services of a staff application (FIX-OPSW-001; FIX-MGMT-001; shared since FIX-SEC-005
 * Part 2b): the sign-in provider, the session controller, the API client (its credential hook reads
 * the session), the reporter, the notices and the drafts, with the application's profile. Built once
 * per page load from the settings the server passed; the session is restored in an effect, so the
 * server render never shows the shell. Without configuration there is no API client at all.
 */

/** The settings every staff application's browser receives (each app extends them). */
export interface StaffClientSettings {
  readonly appEnv: 'development' | 'staging' | 'production';
  readonly configured: boolean;
  readonly apiBaseUrl?: string;
  readonly sameOriginApi: boolean;
  readonly authProvider: string;
  readonly client: { readonly app: string; readonly version: string; readonly buildId: string };
}

export interface AppServices<S extends StaffClientSettings = StaffClientSettings> {
  readonly settings: S;
  readonly profile: StaffShellProfile;
  readonly provider: SignInProvider;
  readonly session: SessionController;
  readonly api: ApiClient | undefined;
  readonly reporter: ClientReporter;
  readonly notices: NoticeStore;
  /** What a person typed; above the gate so it outlives the shell (FIX-OPSW-005 D7). */
  readonly drafts: DraftStore;
}

export const AppContext = createContext<AppServices | null>(null);

export interface BuildStaffServicesInput<S extends StaffClientSettings> {
  readonly settings: S;
  readonly profile: StaffShellProfile;
  /** The application's own composition of the sign-in provider (it names the vendor, not this package). */
  readonly createProvider: (extras: { readonly onRevokeFailed: () => void }) => SignInProvider;
}

/** The composition root, shared; each app's `build` calls it and may add its own wiring. */
export function buildStaffServices<S extends StaffClientSettings>(
  input: BuildStaffServicesInput<S>,
): AppServices<S> {
  const { settings } = input;
  const notices = createNoticeStore();
  const provider = input.createProvider({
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
  return { settings, profile: input.profile, provider, session, api, reporter, notices, drafts };
}

export function StaffServicesProvider({
  services,
  children,
}: {
  readonly services: AppServices;
  readonly children: ReactNode;
}) {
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

/** Whether a notice is raised (see `notices.ts`); empty during the server render. */
export function useNotice(name: NoticeName): boolean {
  const { notices } = useServices();
  return useSyncExternalStore(
    (listener) => notices.subscribe(listener),
    () => notices.has(name),
    () => false,
  );
}
