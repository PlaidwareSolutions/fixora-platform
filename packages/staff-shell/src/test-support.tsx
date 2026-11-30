import type { SignInProvider } from '@fixora/auth-client';
import { createSessionController } from '@fixora/auth-client';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { AccessState } from './access.js';
import { createDraftStore } from './drafts.js';
import { createNoticeStore } from './notices.js';
import type { StaffShellProfile } from './profile.js';
import { type ClientReport, createReporter } from './reporting.js';
import { AppContext, type AppServices, type StaffClientSettings } from './services.js';

/**
 * Test support of the package (not exported): a scripted provider, the real session controller and
 * the real reporter over a recording sink, rendered to static markup (no DOM library, as the apps'
 * own suites), and a test profile.
 */
export function scriptedProvider(overrides: Partial<SignInProvider> = {}): SignInProvider {
  return {
    name: 'scripted',
    methods: ['email_code'],
    oauthProviders: [],
    contentSecurityOrigins: { connect: [], frame: [], script: [] },
    restore: () => Promise.resolve('signed_in'),
    signIn: () => Promise.resolve({ kind: 'signed_in' }),
    // the deployed adapters always name the person (FIX-AUTH-CLIENT-RENEWAL-SUBJECT); an unknown
    // subject makes the session controller fail closed, so a test of that case overrides it
    subject: () => 'test-subject',
    credential: () => Promise.resolve('c'),
    signOut: () => Promise.resolve(),
    ...overrides,
  };
}

export const CONFIGURED: StaffClientSettings = Object.freeze({
  appEnv: 'development',
  configured: true,
  apiBaseUrl: 'http://127.0.0.1:1',
  sameOriginApi: false,
  authProvider: 'fixture',
  client: Object.freeze({ app: 'staff-test', version: 't', buildId: 't' }),
});

export const TEST_PROFILE: StaffShellProfile = Object.freeze({
  brand: 'Fixora test',
  homePath: '/test',
  idPrefix: 'test',
  loadAccess: (): Promise<AccessState> => Promise.resolve({ phase: 'checking' }),
  ShellFrame: ({ children }: { readonly children: ReactNode }) => (
    <div data-testid="shell">{children}</div>
  ),
  SessionNotice: () => null,
});

export function testServices(
  provider: SignInProvider = scriptedProvider(),
  settings: StaffClientSettings = CONFIGURED,
  profile: StaffShellProfile = TEST_PROFILE,
) {
  const reports: ClientReport[] = [];
  const session = createSessionController({ provider });
  const services: AppServices = {
    settings,
    profile,
    provider,
    session,
    api: undefined,
    reporter: createReporter((report) => reports.push(report)),
    notices: createNoticeStore(),
    drafts: createDraftStore(() => session.getState().epoch ?? 0),
  };
  return { services, session, reports };
}

export function render(services: AppServices, tree: ReactNode): string {
  return renderToStaticMarkup(<AppContext.Provider value={services}>{tree}</AppContext.Provider>);
}
