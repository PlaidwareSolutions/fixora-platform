import { type Page, type Route, expect } from '@playwright/test';

import { mintPrincipal } from './control.js';

/**
 * G-CMD-RETRY-PERSON-1, technician half (FIX-TECH-CMD-RETRY-PERSON plan section 3): the helpers of
 * the browser states where a send's first POST answers 503 with a wait, and the person signed in
 * changes during that wait without a page load (the earlier run's closure stays alive), so the
 * state can count that the earlier run sent nothing more.
 */

/** The server's wait in these states: long enough to change the person, under the runner's 10 s cap. */
export const RETRY_AFTER_SECONDS = 6;

/** Answers a send with 503 and a `Retry-After` the runner sleeps through. */
export async function unavailableWithWait(route: Route, origin: string): Promise<void> {
  await route.fulfill({
    status: 503,
    contentType: 'application/json',
    headers: {
      'access-control-allow-origin': origin,
      'access-control-expose-headers': 'x-correlation-id, retry-after',
      'retry-after': String(RETRY_AFTER_SECONDS),
      'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
    },
    body: JSON.stringify({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
    }),
  });
}

/** Every uncaught error of the page (a stale send that threw would land here). */
export function pageErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  return errors;
}

/**
 * Within the page (client-side navigation only): A signs out with the shell's button, and B signs
 * in through the fixture sign-in screen. Returns when B's session has left the sign-in screen.
 */
export async function signOutThenSignInB(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/');
  const b = await mintPrincipal('homeowner');
  await page.getByRole('link', { name: 'Sign in', exact: true }).first().click();
  await page.getByLabel('Test sign-in token (development only)').fill(b.token);
  await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
  await expect.poll(() => new URL(page.url()).pathname).not.toBe('/sign-in');
}

/** Waits until the runner's wait has surely passed since `startedAt` (plus a margin for its retry). */
export async function pastTheWait(page: Page, startedAt: number): Promise<void> {
  await page.waitForTimeout(
    Math.max(0, (RETRY_AFTER_SECONDS + 2) * 1_000 - (Date.now() - startedAt)),
  );
}
