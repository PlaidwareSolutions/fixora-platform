import { type Page, expect, test as base } from '@playwright/test';
import {
  type MeAnswer,
  type StaffSessionStubOptions,
  type Stubs,
  resetStaffSessionStubs,
} from '@fixora/test-utils/staff-session-stubs';

import { API_PORT, PROVIDER_PORT, WEB_ORIGIN } from './playwright.config';

export { TOTP_CODE, TOTP_RECOVERY, TOTP_SECRET } from '@fixora/test-utils/staff-session-stubs';
export type {
  ApiAnswer,
  ApiRequestView,
  MeAnswer,
  StubStreamConnection,
  Stubs,
} from '@fixora/test-utils/staff-session-stubs';

/**
 * Stubs of the identity provider's backend API and of the API (FIX-OPSW-001 review M2; FIX-SEC-005
 * M9; shared with the management suite since Part 2, `@fixora/test-utils/staff-session-stubs`). With the backend-for-frontend both are called by the operations app's Next.js server, not by
 * the browser, so the stubs are two HTTP servers on loopback ports inside the Playwright worker
 * process (one worker), which the server under test is configured with (`playwright.config.ts`).
 * Each test's `stub()` gives the servers that test's state. The provider's answers follow the shapes
 * its public reference documents for the calls the server adapter makes; they are unverified against
 * a live project, like the adapter itself (G-SEC-005-1).
 */

const ENTRY = 'diagnostic.review.read';

export const STAFF_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: '11111111-1111-4111-8111-111111111111',
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: [ENTRY],
    },
    meta: {},
  },
};

export const HOMEOWNER_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: '22222222-2222-4222-8222-222222222222',
      account_status: 'ACTIVE',
      version: 1,
      households: [
        { household_id: '33333333-3333-4333-8333-333333333333', household_role: 'owner' },
      ],
      permissions: ['account.read'],
    },
    meta: {},
  },
};

export const FORBIDDEN_ME: MeAnswer = {
  status: 403,
  body: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
};

/**
 * `test` fails a test that logs a browser console error or throws a page error, unless the test
 * declares it expected (`expectConsoleErrors(pattern)`): a provider or API shape the stubs get wrong
 * shows up as a console error, not as a silent pass.
 */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => {
        errors.push(error.message);
      });
      await use(errors);
      const allowed = test
        .info()
        .annotations.filter((note) => note.type === 'expect-console-errors')
        .map((note) => new RegExp(note.description ?? '$^'));
      const unexpected = errors.filter((text) => !allowed.some((pattern) => pattern.test(text)));
      expect(unexpected, 'unexpected browser console errors').toEqual([]);
    },
    { auto: true },
  ],
});

/** Declares the console errors a test expects (the browser's own report of a 4xx or 5xx it was sent). */
export function expectConsoleErrors(pattern: RegExp): void {
  test.info().annotations.push({ type: 'expect-console-errors', description: pattern.source });
}

/**
 * For a test that switches the network off on purpose: the browser's own message, exactly. Next.js
 * prefetches the pages of the navigation when the browser is idle, so on a busy machine some of those
 * requests start just after the switch and are logged as errors.
 */
export const DISCONNECTED = /^Failed to load resource: net::ERR_INTERNET_DISCONNECTED$/;

/** Requests the browser itself sent, for the transport checks (FIX-SEC-005 AC-11). */
export interface BrowserRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
}

/** Records every request the page sends from now on. */
export function recordBrowserRequests(page: Page): BrowserRequest[] {
  const seen: BrowserRequest[] = [];
  page.on('request', (request) => {
    seen.push({ url: request.url(), method: request.method(), headers: request.headers() });
  });
  return seen;
}

/** The application origin, for specs that address its own routes. */
export const APP_ORIGIN = WEB_ORIGIN;

/** The Operations stubs (P2-D5): the API's second admission read is the review queue (FIX-SEC-004 D7). */
const STUBS: StaffSessionStubOptions = Object.freeze({
  apiPort: API_PORT,
  providerPort: PROVIDER_PORT,
  admission: {
    path: '/api/v1/manage/diagnostic-reviews',
    body: {
      data: {
        reviews: [],
        safety_answers: { waiting_count: 0, not_ready_count: 0, newest_submitted_at: null },
      },
      meta: {},
    },
  },
});

export async function stub(page: Page, me: MeAnswer): Promise<Stubs> {
  const stubs = await resetStaffSessionStubs(STUBS, me);
  // each test starts with no session cookie of an earlier test (one browser context per test anyway)
  await page.context().clearCookies();
  return stubs;
}

/** Signs in through the real form: email, then the code. */
export async function signInWithEmailCode(page: Page): Promise<void> {
  await page.getByLabel('Work email').fill('staff@example.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('The code we emailed you').fill('123456');
  await page.getByRole('button', { name: 'Continue' }).click();
}

/**
 * Holds the reads whose path ends so until the returned function lets them go; they are then answered
 * as the stub says at that moment. Later reads are not held. With `POST`: the same for a command.
 */
export async function holdReads(
  page: Page,
  end: string,
  method: 'GET' | 'POST' = 'GET',
): Promise<() => void> {
  const waiting: (() => void)[] = [];
  let held = true;
  await page.route(
    (url) => url.pathname.endsWith(end),
    async (route) => {
      if (held && route.request().method() === method)
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
      await route.fallback();
    },
  );
  return () => {
    held = false;
    for (const go of waiting) go();
  };
}

/**
 * Makes the access check of the layout fail as it starts, after the sign-in page is drawn: nothing below
 * the layout can answer for that, so `global-error.tsx` replaces the whole page.
 */
export async function breakTheLayout(page: Page): Promise<void> {
  await page.evaluate(() => {
    const real = document.addEventListener.bind(document);
    document.addEventListener = (type: string, listener: EventListener, options?: unknown) => {
      if (type === 'visibilitychange') throw new Error('the layout cannot be drawn');
      real(type, listener, options as AddEventListenerOptions);
    };
  });
}
