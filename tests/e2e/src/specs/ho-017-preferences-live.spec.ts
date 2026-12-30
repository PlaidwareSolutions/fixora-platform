import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  CONTROL_ORIGIN,
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  api,
  createHouseholdFor,
  data,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-017 Part 2 against the REAL E2E composition (plan D-26): no `page.route` and no stub of
 * the API origin anywhere in this file. The page shows the choices Customer & Identity's real read
 * states; each change is confirmed in place and sent once to the real route; and the next notice is
 * delivered or withheld by the real Engagement recheck (the control route of D-12), so the change
 * is reflected before the next delivery (acceptance criterion 2). No email choice appears
 * (acceptance criterion 3), and marketing follows the real marketing consent (invariant 4).
 */
test.describe.configure({ timeout: 60_000 });

interface Choice {
  readonly channel: string;
  readonly topic: string;
  readonly enabled: boolean;
  readonly can_enable: boolean;
}

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

async function homeowner(): Promise<TestPrincipal> {
  const principal = await mintPrincipal('homeowner');
  await createHouseholdFor(principal);
  return principal;
}

const choices = async (principal: TestPrincipal): Promise<Choice[]> =>
  data<{ choices: Choice[] }>(
    await api(principal, 'GET', '/me/communication-preferences'),
    200,
    'getCommunicationPreferences',
  ).choices;

/** A preference set through the real route, outside the page (the email row of AC-3). */
async function putPreference(
  principal: TestPrincipal,
  channel: string,
  topic: string,
  enabled: boolean,
): Promise<void> {
  const response = await fetch(
    `${API_ORIGIN}/api/v1/me/communication-preferences/${channel}/${topic}`,
    {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${principal.token}`,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify({ enabled }),
    },
  );
  expect(response.status, await response.text()).toBe(200);
}

/** One notice delivered (or withheld) through the real Engagement commands and recheck. */
async function deliver(
  principal: TestPrincipal,
  notificationType: string,
): Promise<{ notification_id: string; state: string }> {
  const response = await fetch(`${CONTROL_ORIGIN}/engagement/notices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: principal.token,
      notification_type: notificationType,
      related_record_id: randomUUID(),
    }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as { notification_id: string; state: string };
}

async function ensureTemplate(staff: TestPrincipal, templateKey: string): Promise<void> {
  const made = await api(staff, 'POST', '/manage/message-template-versions', {
    template_key: templateKey,
    channel: 'IN_APP',
    subject: 'An update from Fixora',
    body: 'You have an update in Fixora.',
  });
  const exists =
    made.status === 400 &&
    JSON.stringify((made.body.error as { details?: unknown } | undefined)?.details ?? {}).includes(
      'expected_version',
    );
  if (made.status !== 201 && !exists) {
    throw new Error(`createMessageTemplateVersion answered ${String(made.status)}`);
  }
}

/** Every preference PUT the page sent to the API; no stub is installed. */
function puts(page: Page): { path: string; key: string | undefined; body: unknown }[] {
  const seen: { path: string; key: string | undefined; body: unknown }[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (
      request.method() === 'PUT' &&
      url.startsWith(`${API_ORIGIN}/api/v1/me/communication-preferences/`)
    ) {
      seen.push({
        path: new URL(url).pathname,
        key: request.headers()['idempotency-key'],
        body: request.postDataJSON() as unknown,
      });
    }
  });
  return seen;
}

const choiceOn = (page: Page, topic: string) =>
  page.locator(`[data-testid="preference-choice"][data-topic="${topic}"]`);

test('AC-3: the page shows exactly the server choices, no email choice even with an email row stored', async ({
  page,
  checkAccessibility,
}) => {
  const owner = await homeowner();
  await putPreference(owner, 'email', 'service_updates', true);
  const real = await choices(owner);
  expect(real.map((c) => c.channel)).not.toContain('email');
  await signIn(page, owner);
  await page.goto('/account/preferences');
  const shown = page.getByTestId('preference-choice');
  await expect(shown).toHaveCount(real.length);
  expect(
    await shown.evaluateAll((els) =>
      els.map((e) => [
        e.getAttribute('data-channel'),
        e.getAttribute('data-topic'),
        e.getAttribute('data-enabled'),
        e.getAttribute('data-can-enable'),
      ]),
    ),
  ).toEqual(real.map((c) => [c.channel, c.topic, String(c.enabled), String(c.can_enable)]));
  await expect(page.locator('[data-channel="email"]')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/email/i);
  await checkAccessibility();
});

test('AC-2: a confirmed change is the server answer, sent once, and the next notice follows it', async ({
  page,
}) => {
  await ensureTemplate(await mintPlatformAdmin(), 'WORK_COMPLETED');
  const owner = await homeowner();
  const sent = puts(page);
  await signIn(page, owner);
  await page.goto('/account/preferences');
  const service = choiceOn(page, 'service_updates');
  await expect(service).toHaveAttribute('data-enabled', 'false');

  // nothing is sent until Confirm; Go back sends nothing
  await service.getByTestId('preference-toggle').click();
  await expect(service.getByTestId('preference-confirm')).toBeVisible();
  await expect(page.locator('#preference-confirm-heading')).toBeFocused();
  await service.getByTestId('preference-confirm-back').click();
  await expect(service.getByTestId('preference-confirm')).toHaveCount(0);
  await expect(service.getByTestId('preference-toggle')).toBeFocused();
  expect(sent).toHaveLength(0);

  // switch on: one PUT for a double tap on Confirm, and the server's answer shown
  await service.getByTestId('preference-toggle').click();
  await service.getByTestId('preference-confirm-send').dblclick();
  await expect(page.getByTestId('preference-outcome')).toHaveText(
    'Fixora recorded Service updates as on.',
  );
  await expect(service).toHaveAttribute('data-enabled', 'true');
  await expect(service.locator('h3')).toBeFocused();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.path).toBe('/api/v1/me/communication-preferences/in_app/service_updates');
  expect(sent[0]?.body).toEqual({ enabled: true });
  expect((await choices(owner)).find((c) => c.topic === 'service_updates')?.enabled).toBe(true);
  const delivered = await deliver(owner, 'WORK_COMPLETED');
  expect(delivered.state).toBe('DELIVERED');

  // switch off: confirmed, then the next notice is withheld by the real recheck
  await service.getByTestId('preference-toggle').click();
  await expect(service.getByTestId('preference-confirm')).toContainText(
    'Switch off Service updates (in this app)?',
  );
  await service.getByTestId('preference-confirm-send').click();
  await expect(page.getByTestId('preference-outcome')).toHaveText(
    'Fixora recorded Service updates as off.',
  );
  await expect(service).toHaveAttribute('data-enabled', 'false');
  expect(sent).toHaveLength(2);
  expect(sent[1]?.body).toEqual({ enabled: false });
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
  const withheld = await deliver(owner, 'WORK_COMPLETED');
  expect(withheld.state).toBe('QUEUED');

  // the inbox lists the delivered notice only
  await page.getByTestId('notifications-link').click();
  await expect(page.getByTestId('inbox-item')).toHaveCount(1);
  await expect(page.getByTestId('inbox-item')).toHaveAttribute(
    'data-id',
    delivered.notification_id,
  );
  await expect(page.getByTestId('inbox-preferences-link')).toHaveAttribute(
    'href',
    '/account/preferences',
  );
});

test('invariant 4: marketing offers no switch-on until the real marketing consent is granted, and withdrawal switches it off', async ({
  page,
}) => {
  const owner = await homeowner();
  const sent = puts(page);
  await signIn(page, owner);
  await page.goto('/account/preferences');
  const marketing = choiceOn(page, 'marketing');
  await expect(marketing).toHaveAttribute('data-can-enable', 'false');
  await expect(marketing.getByTestId('preference-toggle')).toHaveCount(0);
  await expect(marketing.getByTestId('preference-not-now')).toBeVisible();
  await marketing.getByTestId('preference-consent-link').click();
  await expect(page).toHaveURL(/\/account\/privacy$/);
  await page.goBack();
  await expect(marketing).toHaveAttribute('data-can-enable', 'false');

  data(await api(owner, 'POST', '/me/consents/marketing/grant', {}), 200, 'grantConsent');
  await page.reload();
  await expect(marketing).toHaveAttribute('data-can-enable', 'true');
  await marketing.getByTestId('preference-toggle').click();
  await marketing.getByTestId('preference-confirm-send').click();
  await expect(marketing).toHaveAttribute('data-enabled', 'true');
  expect(sent).toHaveLength(1);

  data(await api(owner, 'POST', '/me/consents/marketing/withdraw', {}), 200, 'withdrawConsent');
  await page.reload();
  await expect(marketing).toHaveAttribute('data-enabled', 'false');
  await expect(marketing.getByTestId('preference-toggle')).toHaveCount(0);
  expect((await choices(owner)).find((c) => c.topic === 'marketing')).toEqual({
    channel: 'in_app',
    topic: 'marketing',
    enabled: false,
    can_enable: false,
  });
});
