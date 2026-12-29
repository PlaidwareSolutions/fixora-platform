import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-HO-017 Part 2 against a STUBBED API origin, for the states the real composition cannot reach
 * cheaply (a choice changed under an open confirm, a refusal, a conflict, a lost send, an unreadable
 * read, a refused read, a channel the app has no name for). Every 2xx body is held to the published
 * contract by the control server; none is malformed on purpose. The unmocked journey is
 * `ho-017-preferences-live.spec.ts`.
 */
test.describe.configure({ timeout: 60_000 });

const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
};

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS });
    return;
  }
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

const failure = (status: number, code: string) => ({
  error: { code, message: 'x', retryable: status >= 500, details: {} },
});

interface WireChoice {
  channel: string;
  topic: string;
  enabled: boolean;
  can_enable: boolean;
}
const choice = (topic: string, over: Partial<WireChoice> = {}): WireChoice => ({
  channel: 'in_app',
  topic,
  enabled: false,
  can_enable: true,
  ...over,
});

interface Stub {
  choices: WireChoice[];
  /** The stored rows the read answers beside the choices (never shown). */
  preferences: { channel: string; topic: string; enabled: boolean }[];
  readFailure: { status: number; code: string } | undefined;
  /** What the next PUT answers: 200 (the server applies it), a status and code, or `abort`. */
  put: { status: number; code?: string } | 'abort';
  reads: number;
  readonly sent: { path: string; key: string | undefined; body: unknown }[];
}

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    choices: [
      choice('account_notices'),
      choice('marketing', { can_enable: false }),
      choice('service_updates', { enabled: true }),
    ],
    preferences: [],
    readFailure: undefined,
    put: { status: 200 },
    reads: 0,
    sent: [],
    ...over,
  };
  // the header badge reads the count on every page
  await page.route(`${API_ORIGIN}/api/v1/notifications/unread-count`, (route) =>
    answer(route, 200, { data: { unread_count: 0 } }),
  );
  await page.route(`${API_ORIGIN}/api/v1/me/communication-preferences`, (route) => {
    if (route.request().method() !== 'OPTIONS') stub.reads += 1;
    if (stub.readFailure !== undefined) {
      return answer(
        route,
        stub.readFailure.status,
        failure(stub.readFailure.status, stub.readFailure.code),
      );
    }
    return answer(route, 200, {
      data: { preferences: stub.preferences, choices: stub.choices },
    });
  });
  await page.route(
    new RegExp(`^${API_ORIGIN}/api/v1/me/communication-preferences/[^/]+/[^/]+$`),
    async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const path = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON() as { enabled: boolean };
      stub.sent.push({ path, key: route.request().headers()['idempotency-key'], body });
      const put = stub.put;
      if (put === 'abort') {
        await route.abort('internetdisconnected');
        return;
      }
      if (put.status !== 200) {
        await answer(route, put.status, failure(put.status, put.code ?? 'X'));
        return;
      }
      const [channel, topic] = path.split('/').slice(-2) as [string, string];
      for (const c of stub.choices) {
        if (c.channel === channel && c.topic === topic) c.enabled = body.enabled;
      }
      await answer(route, 200, { data: { channel, topic, enabled: body.enabled } });
    },
  );
  return stub;
}

const open = (page: Page) => page.goto('/account/preferences');
const choiceOn = (page: Page, topic: string) =>
  page.locator(`[data-testid="preference-choice"][data-topic="${topic}"]`);

test('AC-3, D-19: exactly the server choices; a stored email row and a channel without a name', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, {
    preferences: [{ channel: 'email', topic: 'service_updates', enabled: true }],
    choices: [choice('service_updates'), choice('service_updates', { channel: 'other_way' })],
  });
  await open(page);
  await expect(page.getByTestId('preference-choice')).toHaveCount(2);
  await expect(page.getByTestId('preference-channel')).toHaveCount(2);
  await expect(page.locator('[data-channel="email"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: 'other_way' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'In this app' })).toBeVisible();
  await checkAccessibility();
});

test('D-20: Go back sends nothing; a double tap on Confirm sends one PUT with the confirmed value', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  const service = choiceOn(page, 'service_updates');
  await service.getByTestId('preference-toggle').click();
  await expect(service.getByTestId('preference-confirm')).toContainText(
    'Switch off Service updates (in this app)?',
  );
  // every other control waits while the confirm state is open
  await expect(choiceOn(page, 'account_notices').getByTestId('preference-toggle')).toBeDisabled();
  await checkAccessibility();
  await service.getByTestId('preference-confirm-back').click();
  expect(stub.sent).toHaveLength(0);
  const reads = stub.reads;
  await service.getByTestId('preference-toggle').click();
  await service.getByTestId('preference-confirm-send').dblclick();
  await expect(page.getByTestId('preference-outcome')).toHaveText(
    'Fixora recorded Service updates as off.',
  );
  expect(stub.sent).toHaveLength(1);
  expect(stub.sent[0]).toMatchObject({
    path: '/api/v1/me/communication-preferences/in_app/service_updates',
    body: { enabled: false },
  });
  expect(stub.sent[0]?.key).toBeTruthy();
  // D-21: the page re-reads after the answer and shows the server's state
  await expect(service).toHaveAttribute('data-enabled', 'false');
  expect(stub.reads).toBeGreaterThan(reads);
});

test('D-20: the confirm state closes, says so and sends nothing when a re-read changes the choice', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  const notices = choiceOn(page, 'account_notices');
  await notices.getByTestId('preference-toggle').click();
  await expect(notices.getByTestId('preference-confirm')).toBeVisible();
  // the server now says it cannot be switched on; the page reads it on return to the tab
  const target = stub.choices.find((c) => c.topic === 'account_notices');
  if (target === undefined) throw new Error('fixture');
  target.can_enable = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByTestId('preference-outcome')).toContainText('nothing was sent');
  await expect(notices.getByTestId('preference-confirm')).toHaveCount(0);
  await expect(notices.getByTestId('preference-not-now')).toBeVisible();
  // review MINOR-3: focus moves to that choice, and the confirm state never reopens by itself
  await expect(notices.locator('h3')).toBeFocused();
  target.can_enable = true;
  const reads = stub.reads;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => stub.reads).toBeGreaterThan(reads);
  await expect(notices.getByTestId('preference-toggle')).toBeEnabled();
  await expect(notices.getByTestId('preference-confirm')).toHaveCount(0);
  await expect(page.getByTestId('preference-outcome')).toContainText('nothing was sent');
  expect(stub.sent).toHaveLength(0);
});

test('D-21: a marketing switch-on refused by the server changes nothing and re-reads', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    choices: [choice('marketing')],
    put: { status: 422, code: 'IDENTITY_MARKETING_CONSENT_REQUIRED' },
  });
  await open(page);
  const marketing = choiceOn(page, 'marketing');
  await expect(marketing).toContainText('Needs your marketing consent');
  // the consent was withdrawn elsewhere meanwhile: the server refuses and the re-read says so
  const target = stub.choices[0];
  if (target === undefined) throw new Error('fixture');
  await marketing.getByTestId('preference-toggle').click();
  target.can_enable = false;
  const reads = stub.reads;
  await marketing.getByTestId('preference-confirm-send').click();
  await expect(page.getByTestId('preference-outcome')).toContainText('nothing was changed');
  await expect(marketing).toHaveAttribute('data-enabled', 'false');
  await expect(marketing.getByTestId('preference-not-now')).toBeVisible();
  expect(stub.reads).toBeGreaterThan(reads);
  expect(stub.sent).toHaveLength(1);
});

test('D-21: a 409 re-reads and says nothing was changed', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  const stub = await install(page, { put: { status: 409, code: 'IDEMPOTENCY_KEY_REUSED' } });
  await open(page);
  const reads = stub.reads;
  const service = choiceOn(page, 'service_updates');
  await service.getByTestId('preference-toggle').click();
  await service.getByTestId('preference-confirm-send').click();
  await expect(page.getByTestId('preference-outcome')).toHaveText(
    'Nothing was changed. This page now shows what Fixora has on record.',
  );
  await expect(service).toHaveAttribute('data-enabled', 'true');
  expect(stub.reads).toBeGreaterThan(reads);
});

for (const [title, put, topic, said] of [
  [
    'a 409',
    { status: 409, code: 'IDEMPOTENCY_KEY_REUSED' },
    'service_updates',
    'Nothing was changed. The newest details could not be read just now. Try again in a moment.',
  ],
  [
    'a refused switch-on',
    { status: 422, code: 'IDENTITY_MARKETING_CONSENT_REQUIRED' },
    'account_notices',
    'Fixora did not switch this on, so nothing was changed. The newest details could not be read just now. Try again in a moment.',
  ],
] as const) {
  test(`D-21: ${title} while the choices cannot be read again: the page never says that it shows the newest`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const stub = await install(page, { put });
    await open(page);
    const row = choiceOn(page, topic);
    await row.getByTestId('preference-toggle').click();
    stub.readFailure = { status: 503, code: 'DATABASE_UNAVAILABLE' };
    await row.getByTestId('preference-confirm-send').click();
    await expect(page.getByTestId('preferences-stale')).toBeVisible();
    await expect(page.getByTestId('preference-outcome')).toHaveText(said);
    // read again: now the page shows it, and says so
    stub.readFailure = undefined;
    await page.getByTestId('preferences-stale').getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('preferences-stale')).toHaveCount(0);
    await expect(page.locator('#preferences-heading')).toBeFocused();
    await expect(page.getByTestId('preference-outcome')).toContainText(
      'This page now shows what Fixora has on record.',
    );
  });
}

test('D-21, D-24: a change sent offline fails in place, nothing is queued, and the retry reuses the key', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { put: 'abort' });
  await open(page);
  const service = choiceOn(page, 'service_updates');
  await service.getByTestId('preference-toggle').click();
  await service.getByTestId('preference-confirm-send').click();
  await expect(service.locator('.state')).toBeVisible();
  await expect(service).toHaveAttribute('data-enabled', 'true');
  await expect(page.getByTestId('preference-outcome')).toHaveText('');
  expect(stub.sent.length).toBeGreaterThanOrEqual(1);
  stub.put = { status: 200 };
  await service.getByTestId('preference-toggle').click();
  await service.getByTestId('preference-confirm-send').click();
  await expect(service).toHaveAttribute('data-enabled', 'false');
  const keys = new Set(stub.sent.map((s) => s.key));
  expect(keys.size).toBe(1);
});

test('D-19: a list it cannot read whole (a repeated choice) shows no choice and offers a retry', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  // two choices for one channel and topic: valid for the schema, unreadable for the screen
  const stub = await install(page);
  stub.choices.push({ ...choice('account_notices') });
  await open(page);
  await expect(page.getByTestId('preferences-unreadable')).toBeVisible();
  await expect(page.getByTestId('preference-choice')).toHaveCount(0);
});

test('a refused read is the shared refusal; nothing is offered', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, { readFailure: { status: 403, code: 'AUTH_FORBIDDEN' } });
  await open(page);
  await expect(page.locator('main')).toContainText('You do not have access');
  await expect(page.getByTestId('preference-choice')).toHaveCount(0);
  await checkAccessibility();
});

test('no choice stated: the page says so and offers nothing', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await install(page, { choices: [] });
  await open(page);
  await expect(page.getByTestId('preferences-none')).toBeVisible();
  await expect(page.getByTestId('preference-toggle')).toHaveCount(0);
});

test('choices that cannot be read again: every press of Try again is answered, also when nothing newer comes', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  await expect(page.getByTestId('preference-choice')).toHaveCount(2);
  stub.readFailure = { status: 503, code: 'DATABASE_UNAVAILABLE' };
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const note = page.getByTestId('preferences-stale');
  await expect(note).toBeVisible();
  // no answer of a change came before: the note itself says what the press does
  let release = (): void => undefined;
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route(`${API_ORIGIN}/api/v1/me/communication-preferences`, async (route) => {
    await held;
    await route.fallback();
  });
  const again = note.getByRole('button', { name: 'Try again' });
  const said = note.getByTestId('try-again-said');
  await again.click();
  await expect(said).toHaveText('Reading the newest details.');
  await expect(again).toHaveAttribute('aria-disabled', 'true');
  release();
  await expect(said).toHaveText('Nothing new yet. Try again in a moment.');
  stub.readFailure = undefined;
  await again.click();
  await expect(note).toHaveCount(0);
});
