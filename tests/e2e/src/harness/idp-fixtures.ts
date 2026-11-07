import type { CDPSession, Page } from '@playwright/test';

import { IdentitySimulator, installIdentityProvider } from './idp.js';
import { expect, test as base } from './fixtures.js';

/**
 * FIX-HO-021: the fixtures of the password and passkey specs. `idp` is a fresh identity-provider
 * simulator whose SDK stand-in is installed in the page before any app script runs; the page is
 * served by the second homeowner server (identity provider adapter, reached as `localhost`).
 * `leaks` records everything a secret could reach in the browser.
 */
export interface IdpFixtures {
  readonly idp: IdentitySimulator;
  readonly leaks: LeakRecorder;
  readonly authenticator: () => Promise<CDPSession>;
}

export class LeakRecorder {
  readonly urls: string[] = [];
  readonly headers: string[] = [];
  readonly bodies: string[] = [];
  readonly console: string[] = [];
  readonly referers: string[] = [];
  attach(page: Page): void {
    page.on('request', (request) => {
      this.urls.push(request.url());
      this.headers.push(
        Object.entries(request.headers())
          .filter(([name]) => name !== 'authorization') // the session credential travels here by design (ADR-0013)
          .map(([name, value]) => `${name}: ${value}`)
          .join('\n'),
      );
      const referer = request.headers().referer;
      if (referer !== undefined) this.referers.push(referer);
      const body = request.postData();
      if (body !== null) this.bodies.push(body);
    });
    page.on('console', (message) => this.console.push(message.text()));
    page.on('pageerror', (error) => this.console.push(error.message));
  }
  async storage(page: Page): Promise<string> {
    return page.evaluate(() => {
      const dump = (store: Storage) =>
        JSON.stringify(Object.fromEntries(Object.keys(store).map((k) => [k, store.getItem(k)])));
      return dump(localStorage) + dump(sessionStorage) + document.cookie;
    });
  }
  /** Everything recorded so far, joined, for a "this secret appears nowhere" assertion. */
  all(): string {
    return [...this.urls, ...this.headers, ...this.bodies, ...this.console, ...this.referers].join(
      '\n',
    );
  }
}

export const test = base.extend<IdpFixtures>({
  idp: async ({ page }, use) => {
    const idp = new IdentitySimulator();
    await installIdentityProvider(page, idp);
    await use(idp);
  },
  leaks: async ({ page }, use) => {
    const leaks = new LeakRecorder();
    leaks.attach(page);
    await use(leaks);
  },
  authenticator: async ({ page }, use) => {
    await use(async () => {
      const client = await page.context().newCDPSession(page);
      await client.send('WebAuthn.enable');
      await client.send('WebAuthn.addVirtualAuthenticator', {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
        },
      });
      return client;
    });
  },
});

export { expect };
