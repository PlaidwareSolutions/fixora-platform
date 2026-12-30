import { type Page, expect } from '@playwright/test';

import { withoutRandomIds } from '@fixora/test-utils/leak-check';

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
 * Since FIX-SEC-005 Part 2 (P2-D4) no vendor SDK is loaded: the server holds the provider session and
 * the browser holds only the HttpOnly cookie, which no script can read. The test is therefore
 * stricter than FIX-MGMT-001's: no storage entry and no script-readable cookie of anyone remain.
 */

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
  // nothing at all: no storage entry and no script-readable cookie
  expect([...signedIn.local, ...signedIn.session]).toEqual([]);
  expect(signedIn.cookies).toEqual([]);
  expect(signedIn.indexedDb).toEqual([]);

  const permissions = (STAFF_ME.body as { data: { permissions: string[] } }).data.permissions;
  const bearers = stubs.meAuthorizations.map((header) => header.replace(/^Bearer /, ''));
  const stored = [...signedIn.local, ...signedIn.session].map(([k, v]) => `${k}=${v}`).join('\n');
  const haystacks = { stored, urls: urls.join('\n'), logs: logs.join('\n') };
  for (const needle of [...permissions, TOTP_SECRET, ...TOTP_RECOVERY]) {
    for (const [where, text] of Object.entries(haystacks)) {
      expect(text.includes(needle), `${needle} found in ${where}`).toBe(false);
    }
  }
  // a random id can hold the same six digits by chance, so random ids are taken out first
  for (const [where, text] of Object.entries(haystacks)) {
    expect(withoutRandomIds(text).includes(TOTP_CODE), `the code found in ${where}`).toBe(false);
  }
  // the bearer reaches the API in the authorization header only: never a URL or the console
  for (const bearer of bearers) {
    expect(urls.join('\n').includes(bearer), 'bearer in a URL').toBe(false);
    expect(logs.join('\n').includes(bearer), 'bearer in the console').toBe(false);
  }

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  const signedOut = await storageDump(page);
  expect([...signedOut.local, ...signedOut.session]).toEqual([]);
  expect(signedOut.cookies).toEqual([]);
  // the server-side session is gone too: the HttpOnly cookie was removed at sign-out
  expect(await page.context().cookies()).toEqual([]);
});
