import { type Page, expect } from '@playwright/test';

import {
  STAFF_ME,
  TOTP_CODE,
  TOTP_RECOVERY,
  TOTP_SECRET,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';

/**
 * FIX-MGMT-001 AC-3: no secret, session or permission list is stored in browser storage by this
 * application. After sign-in, enrolment, the shell and sign-out, every local and session storage
 * entry, every IndexedDB database, every script-readable cookie, the console and every request URL
 * are searched for the permission list, the authenticator key, the recovery codes, the codes and
 * the bearer the API received.
 *
 * What the identity provider's own SDK keeps is named and left as it is: its `stytch_sdk_state_`
 * entry and its session cookies stay script-readable until FIX-SEC-005's backend-for-frontend (its
 * AC-11; ADR-0013 option C; plan hand-off H-3). This test fails if Fixora code adds any entry or
 * cookie of its own, and if any stored value carries a permission key or a factor secret.
 */

const PROVIDER_KEY = /^stytch_sdk_state_/;
const PROVIDER_COOKIE = /^stytch_session(_jwt)?$/;

async function storageDump(page: Page) {
  return page.evaluate(async () => {
    const dump = (store: Storage): [string, string][] =>
      Array.from({ length: store.length }, (_, i) => {
        const key = store.key(i) ?? '';
        return [key, store.getItem(key) ?? ''] as [string, string];
      });
    const databases = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
    return {
      local: dump(window.localStorage),
      session: dump(window.sessionStorage),
      cookies: document.cookie
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .map((part) => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
      indexedDb: databases.map((db) => db.name ?? ''),
    };
  });
}

test('AC-3: nothing Fixora writes holds a secret, a session or the permission list', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const urls: string[] = [];
  const logs: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  page.on('console', (message) => logs.push(message.text()));
  const stubs = await stub(page, STAFF_ME);
  stubs.requireSecondFactor = true;
  await page.goto('/manage');
  await signInWithEmailCode(page);
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(page.getByTestId('second-factor-secret')).toBeVisible();
  await page.getByLabel('Six-digit code from your authenticator app').fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Management', exact: true })).toBeVisible();

  const signedIn = await storageDump(page);
  // the only keys and cookies are the provider's own
  for (const [key] of [...signedIn.local, ...signedIn.session]) {
    expect(key, `storage key ${key}`).toMatch(PROVIDER_KEY);
  }
  for (const [name] of signedIn.cookies) {
    expect(name, `cookie ${name ?? ''}`).toMatch(PROVIDER_COOKIE);
  }
  expect(signedIn.indexedDb).toEqual([]);

  const permissions = (STAFF_ME.body as { data: { permissions: string[] } }).data.permissions;
  const bearers = stubs.meAuthorizations.map((header) => header.replace(/^Bearer /, ''));
  const stored = [...signedIn.local, ...signedIn.session].map(([k, v]) => `${k}=${v}`).join('\n');
  const haystacks = { stored, urls: urls.join('\n'), logs: logs.join('\n') };
  for (const needle of [...permissions, TOTP_SECRET, ...TOTP_RECOVERY, TOTP_CODE]) {
    for (const [where, text] of Object.entries(haystacks)) {
      expect(text.includes(needle), `${needle} found in ${where}`).toBe(false);
    }
  }
  // the bearer reaches the API in the authorization header only: never a URL or the console
  for (const bearer of bearers) {
    expect(urls.join('\n').includes(bearer), 'bearer in a URL').toBe(false);
    expect(logs.join('\n').includes(bearer), 'bearer in the console').toBe(false);
  }

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  const signedOut = await storageDump(page);
  for (const [key, value] of [...signedOut.local, ...signedOut.session]) {
    expect(key).toMatch(PROVIDER_KEY);
    for (const needle of permissions) expect(value.includes(needle)).toBe(false);
  }
  expect(signedOut.cookies.filter(([name]) => name !== undefined && name !== '')).toEqual(
    signedOut.cookies.filter(([name]) => PROVIDER_COOKIE.test(name ?? '')),
  );
});
