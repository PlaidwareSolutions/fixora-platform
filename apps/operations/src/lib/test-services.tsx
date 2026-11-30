import type { SignInProvider } from '@fixora/auth-client';
import { createSessionController } from '@fixora/auth-client';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { createDraftStore } from '@fixora/staff-shell';
import { AppContext, type AppServices, PROFILE } from './app-context';
import { createNoticeStore } from '@fixora/staff-shell';
import { type ClientReport, createReporter } from '@fixora/staff-shell';
import type { ClientSettings } from './settings';

/**
 * Test support for the component and integration tests (no DOM library, as the homeowner app's plan
 * D15): a scripted provider, the real session controller and the real reporter over a recording
 * sink, rendered to static markup.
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

export const CONFIGURED: ClientSettings = Object.freeze({
  appEnv: 'development',
  configured: true,
  apiBaseUrl: 'http://127.0.0.1:1',
  sameOriginApi: false,
  authProvider: 'fixture',
  client: Object.freeze({ app: 'operations-web', version: 't', buildId: 't' }),
});

export function testServices(
  provider: SignInProvider = scriptedProvider(),
  settings: ClientSettings = CONFIGURED,
) {
  const reports: ClientReport[] = [];
  const session = createSessionController({ provider });
  const services: AppServices = {
    settings,
    profile: PROFILE,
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
