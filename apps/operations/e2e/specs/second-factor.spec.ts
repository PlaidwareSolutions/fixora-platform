import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { withoutRandomIds } from '@fixora/test-utils/leak-check';

import {
  type Stubs,
  TOTP_CODE,
  TOTP_RECOVERY,
  TOTP_SECRET,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { REVIEWER_ME, ReviewStub, review } from '../review-stub';

/**
 * FIX-SEC-004 Part 3 in a real browser: the gate learns the missing second factor from the staff
 * read (D7), the reviewer enrols an authenticator or enters its code, and only then reaches the
 * review screens of FIX-OPSW-005 (AC-05, AC-08, AC-09); a session past the staff limit is signed out
 * (D16); the staff form never creates a provider user (AC-10); no secret, recovery code or code
 * reaches a URL, storage, the console or a report (AC-15); axe on every state (AC-16).
 *
 * The provider is the app server's adapter (FIX-SEC-005) against a real-shaped stub of the vendor's
 * documented backend endpoints, and the API a stub that refuses every `/manage` call without a
 * session JWT the provider issued after a TOTP code. They prove this application, not the provider
 * (live proof AC-14 is not done).
 */

const REFUSED_STATUS = /Failed to load resource/;

async function axe(page: Page): Promise<void> {
  // a client-side navigation re-renders the head: wait for the title, so a scan in that gap does
  // not report `document-title` (a page with no title still fails here)
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

interface World {
  readonly stubs: Stubs;
  readonly rs: ReviewStub;
  readonly urls: string[];
  readonly logs: string[];
}

/** Opens the queue with one review waiting and the API requiring a second factor, then signs in. */
async function enter(page: Page, setup: (stubs: Stubs) => void = () => undefined): Promise<World> {
  const urls: string[] = [];
  const logs: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  page.on('console', (message) => logs.push(message.text()));
  const stubs = await stub(page, REVIEWER_ME);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  stubs.handler = rs.handler;
  stubs.requireSecondFactor = true;
  setup(stubs);
  await page.goto('/ops/ai-review');
  await signInWithEmailCode(page);
  return { stubs, rs, urls, logs };
}

const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const codeField = (page: Page) => page.getByLabel('Six-digit code from your authenticator app');
const queueRows = (page: Page) => page.locator('[data-section="queue"] tbody tr');

test('AC-05: without a second factor the gate shows the second-factor state and no case', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page);
  await expect(heading(page, 'A second sign-in step is required')).toBeVisible();
  await expect(heading(page, 'Set up an authenticator app')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await expect(page.locator('[data-section="queue"]')).toHaveCount(0);
  // the context, then the one staff read that answered the missing factor; nothing else
  expect(stubs.apiRequests).toEqual(['GET /api/v1/me', 'GET /api/v1/manage/diagnostic-reviews']);
  await axe(page);
});

test('AC-08, AC-09: enrol an authenticator, survive a wrong code, then reach the review queue', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page);
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(heading(page, 'Add Fixora to your authenticator app')).toBeVisible();
  await expect(page.getByTestId('second-factor-secret')).toHaveText(TOTP_SECRET);
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  for (const code of TOTP_RECOVERY) {
    await expect(page.getByTestId('second-factor-recovery')).toContainText(code);
  }
  await axe(page);

  await codeField(page).fill('135791');
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  const error = page.getByTestId('second-factor-error');
  await expect(error).toContainText('That code was not accepted');
  // the error is tied to the field, and the refused code is not kept
  await expect(codeField(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(codeField(page)).toHaveValue('');
  await axe(page);

  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  await expect(heading(page, 'AI review')).toBeVisible();
  await expect(queueRows(page)).toHaveCount(1);
  // the secret is gone from the page once the step ended
  await expect(page.getByText(TOTP_SECRET)).toHaveCount(0);
  expect(stubs.providerRequests).toContain('POST /totps');
  expect(stubs.providerRequests).toContain('POST /totps/authenticate');
  await axe(page);
});

test('AC-09: a reviewer with an authenticator enters its code by keyboard and reaches the queue', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page, (s) => {
    s.totpEnrolled = true;
  });
  await expect(heading(page, 'Enter the code from your authenticator app')).toBeVisible();
  await axe(page);
  await codeField(page).fill('000000');
  await codeField(page).press('Enter');
  await expect(page.getByTestId('second-factor-error')).toContainText('not accepted');
  await codeField(page).fill(TOTP_CODE);
  await codeField(page).press('Enter');
  await expect(queueRows(page)).toHaveCount(1);
  // no enrolment was started for a person who already has an authenticator
  expect(stubs.providerRequests).not.toContain('POST /totps');
});

test('TOTP not enabled in the provider project: fails closed with a support path, nothing half-created', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page, (s) => {
    s.totpEnabled = false;
  });
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(page.getByTestId('second-factor-not-supported')).toContainText('not available yet');
  await expect(page.getByTestId('second-factor-support')).toBeVisible();
  expect(stubs.providerRequests).not.toContain('POST /totps/authenticate');
  await expect(page.locator('[data-section="queue"]')).toHaveCount(0);
  await axe(page);
});

test('a conflict: another window enrolled meanwhile, so the screen asks for that code', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  await enter(page, (s) => {
    s.enrolElsewhereOnCreate = true;
  });
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(page.getByTestId('second-factor-conflict')).toBeVisible();
  await expect(heading(page, 'Enter the code from your authenticator app')).toBeVisible();
  await axe(page);
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(queueRows(page)).toHaveCount(1);
});

test('offline: the step says so before calling anyone, and works once back online', async ({
  page,
  context,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page);
  await expect(heading(page, 'Set up an authenticator app')).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(page.getByTestId('second-factor-error')).toContainText('You are offline');
  expect(stubs.providerRequests).not.toContain('POST /totps');
  await axe(page);
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(page.getByTestId('second-factor-secret')).toBeVisible();
});

test('D16: a session past the staff limit is signed out, says why and starts a new session', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page, (s) => {
    s.sessionTooOld = true;
  });
  await expect(page.locator('[data-state="staff_session_limit"]')).toContainText(
    'reached its 8-hour limit',
  );
  await expect(page.getByLabel('Work email')).toBeVisible();
  await expect(page.locator('[data-section="queue"]')).toHaveCount(0);
  expect(stubs.providerRequests).toContain('POST /sessions/revoke');
  await axe(page);
  // a new sign-in is a new session; the server accepts it
  stubs.sessionTooOld = false;
  stubs.requireSecondFactor = false;
  await signInWithEmailCode(page);
  await expect(queueRows(page)).toHaveCount(1);
});

test('AC-10: the staff form never creates a provider user and does not reveal an unknown address', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await stub(page, REVIEWER_ME);
  stubs.unknownAddress = true;
  await page.goto('/ops');
  await page.getByLabel('Work email').fill('nobody@example.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  // the same next step as for a known address
  await expect(page.getByLabel('The code we emailed you')).toBeVisible();
  await page.getByLabel('The code we emailed you').fill('123456');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByLabel('The code we emailed you')).toBeVisible();
  expect(stubs.providerRequests).toContain('POST /otps/email/send');
  expect(stubs.providerRequests.some((r) => r.includes('login_or_create'))).toBe(false);
  expect(stubs.apiRequests).toEqual([]);
  await axe(page);
});

test('AC-15: no secret, recovery code or one-time code in a URL, storage, a cookie, the console or a report', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { urls, logs } = await enter(page);
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(page.getByTestId('second-factor-secret')).toBeVisible();
  await codeField(page).fill('135791');
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  await expect(page.getByTestId('second-factor-error')).toBeVisible();
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  await expect(queueRows(page)).toHaveCount(1);
  const stored = await page.evaluate(() => {
    const dump = (store: Storage): string =>
      Array.from({ length: store.length }, (_, i) => {
        const key = store.key(i) ?? '';
        return `${key}=${store.getItem(key) ?? ''}`;
      }).join('\n');
    return [dump(window.localStorage), dump(window.sessionStorage), document.cookie].join('\n');
  });
  const haystacks = { urls: urls.join('\n'), stored, logs: logs.join('\n') };
  for (const needle of [TOTP_SECRET, ...TOTP_RECOVERY]) {
    for (const [where, text] of Object.entries(haystacks)) {
      expect(text.includes(needle), `${needle} found in ${where}`).toBe(false);
    }
  }
  // a random id can hold the same six digits by chance, so random ids are taken out first
  for (const needle of [TOTP_CODE, '135791']) {
    for (const [where, text] of Object.entries(haystacks)) {
      expect(withoutRandomIds(text).includes(needle), `${needle} found in ${where}`).toBe(false);
    }
  }
  // the reporter's development sink is the console: the second-factor events carry names only
  expect(logs.some((line) => line.includes('second_factor_enrolled'))).toBe(true);
});

test('m-4: a data screen that loses the second factor hands over to the gate flow, not a reload', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page, (s) => {
    s.totpEnrolled = true;
  });
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(queueRows(page)).toHaveCount(1);
  // the server no longer accepts this session's factor: the next read is refused
  stubs.secondFactorJwts.splice(0);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(heading(page, 'A second sign-in step is required')).toBeVisible();
  await axe(page);
  await page.getByRole('button', { name: 'Enter the code' }).click();
  await expect(heading(page, 'Enter the code from your authenticator app')).toBeVisible();
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(queueRows(page)).toHaveCount(1);
});

test('m-4: a draft typed on the workbench survives losing the second factor and re-entering through the gate', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page, (s) => {
    s.totpEnrolled = true;
  });
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await queueRows(page).first().getByRole('link').first().click();
  const note = page.locator('[data-action="complete"]').getByLabel(/Private note/);
  await note.fill('kept through the second factor');
  // the server stops accepting this session's factor; the workbench's next read is refused
  stubs.secondFactorJwts.splice(0);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(heading(page, 'A second sign-in step is required')).toBeVisible();
  await expect(note).toHaveCount(0);
  // the data screen's "Enter the code" hands over to the gate; the gate may already have re-asked
  // on its own (the m-4 button itself is covered by the queue test above)
  const handOver = page.getByRole('button', { name: 'Enter the code' });
  // the button can leave between being seen and being clicked (the gate re-asking removes it), so
  // a click that finds it gone is not a failure: the next line holds either way
  if ((await handOver.count()) > 0) await handOver.click({ timeout: 2000 }).catch(() => undefined);
  await expect(heading(page, 'Enter the code from your authenticator app')).toBeVisible();
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(note).toHaveValue('kept through the second factor');
  // a read was refused, no command: the person is at the top of the page
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test('a command refused for the code: after the gate its line is open and its button has the focus', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const { stubs } = await enter(page, (s) => {
    s.totpEnrolled = true;
  });
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await queueRows(page).first().getByRole('link').first().click();
  await page.locator('details:not([open]) > summary', { hasText: 'Not enough evidence?' }).click();
  const form = page.locator('[data-action="send-back"]');
  const first = form.locator('> button');
  await first.click();
  stubs.secondFactorJwts.splice(0);
  await form.getByRole('button', { name: /^Confirm: / }).click();
  await page.getByRole('button', { name: 'Enter the code' }).click();
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(first).toBeFocused();
});
