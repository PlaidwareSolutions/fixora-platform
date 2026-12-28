import type { SignInProvider } from '@fixora/auth-client';
import { createSessionController } from '@fixora/auth-client';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { AppContext, type AppServices } from './app-context';
import { createNoticeStore } from './notices';
import { createKeptReads } from './offline/kept-reads';
import { createInstallController } from './pwa/install-controller';
import { createUpdateController } from './pwa/update-controller';
import { type ClientReport, createReporter } from './reporting';

/**
 * Test support for the component tests (no DOM library, plan D15): a scripted provider, real
 * session controller and reporter over a recording sink, rendered to static markup.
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

export function testServices(provider: SignInProvider = scriptedProvider()) {
  const reports: ClientReport[] = [];
  const session = createSessionController({ provider });
  const services = {
    settings: {
      appEnv: 'development',
      apiBaseUrl: 'http://127.0.0.1:1',
      authProvider: 'none',
      labelPhoto: false,
      client: { app: 'homeowner-web', version: 't', buildId: 't' },
      release: { deployedAt: 'unknown', apiContractRange: '>=1.0.0 <2.0.0' },
      serviceWorkerRuntime: false,
    },
    provider,
    session,
    destinations: { remember: () => undefined, take: () => undefined, clear: () => undefined },
    api: { call: () => Promise.reject(new Error('no network in a component test')) },
    reporter: createReporter((report) => reports.push(report)),
    notices: createNoticeStore(),
    pwa: {
      updates: createUpdateController({ report: () => undefined }),
      install: createInstallController({ report: () => undefined }),
    },
    kept: createKeptReads({ enabled: true, caches: undefined, origin: 'http://localhost' }),
  } as unknown as AppServices;
  return { services, session, reports };
}

export function render(services: AppServices, tree: ReactNode): string {
  return renderToStaticMarkup(<AppContext.Provider value={services}>{tree}</AppContext.Provider>);
}
