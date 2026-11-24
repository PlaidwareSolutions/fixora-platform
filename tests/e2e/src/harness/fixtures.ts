import AxeBuilder from '@axe-core/playwright';
import { type Page, test as base, expect } from '@playwright/test';

import { type E2eProfile, type TestPrincipal, mintPrincipal, restoreProvider } from './control.js';

/**
 * The Playwright fixtures of the homeowner suites (FIX-HO-001 D14, frozen for FIX-HO-002/003).
 *
 * - `signInAs(profile)`: mints a principal and signs this tab in through the fixture adapter's
 *   session key, exactly as the fixture sign-in screen does (the screen itself is proven by its own
 *   spec), then returns the principal.
 * - `checkAccessibility()`: runs the WCAG 2.2 AA rules of axe on the current page (AC-15).
 * - The provider is switched back on after every test.
 */

/** The fixture adapter's tab-storage key (`@fixora/auth-client/fixture`). */
export const FIXTURE_SESSION_KEY = 'fixora.fixture-session';

export interface HomeownerFixtures {
  readonly signInAs: (profile: E2eProfile) => Promise<TestPrincipal>;
  readonly checkAccessibility: () => Promise<void>;
}

async function storeSession(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

export const test = base.extend<HomeownerFixtures>({
  signInAs: async ({ page }, use) => {
    await use(async (profile) => {
      const principal = await mintPrincipal(profile);
      await storeSession(page, principal.token);
      return principal;
    });
  },
  checkAccessibility: async ({ page }, use) => {
    await use(async () => {
      // a client-side navigation re-renders the head: the scan waits for the title to be back, so a
      // scan in that gap does not report `document-title` (a page with no title still fails, here)
      await expect(page).toHaveTitle(/\S/);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(results.violations.map((violation) => violation.id)).toEqual([]);
    });
  },
});

test.afterEach(async () => {
  await restoreProvider();
});

export { expect };
