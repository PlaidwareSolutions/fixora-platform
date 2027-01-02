import { type Locator, type Page, expect } from '@playwright/test';

import {
  CANARY,
  ENTITLEMENT_ID,
  EcosystemStub,
  INTEGRATION_ID,
  ITEM_ID,
  NO_PARTNERS_ME,
  PARTNERS_ME,
  PARTNER_ID,
  PARTNER_READER_ME,
} from '../ecosystem-stub';
import {
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';

/**
 * The partners screen in a real browser (FIX-MGMT-009 D-14): sign in, the partner with its
 * entitlements and integration, the items needing a person, every integration leg of the audited
 * script (AC-1), no secret anywhere (AC-2), the power-action refusal answered with the sign-in in
 * place (AC-3), a refused destination showing its stable code (AC-4), offline and the gates. The API
 * is a stateful, real-shaped stub that checks the bearer, the `Idempotency-Key` and the closed body
 * fields; each test asserts what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, es: EcosystemStub, me = PARTNERS_ME): Promise<string[]> {
  const logged: string[] = [];
  page.on('console', (message) => {
    logged.push(message.text());
  });
  const stubs = await stub(page, me);
  stubs.handler = es.handler;
  await page.goto('/manage/partners');
  await signInWithEmailCode(page);
  return logged;
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const posts = (es: EcosystemStub) => es.requests.filter((r) => r.method === 'POST');
const I = `/api/v1/manage/integrations/${INTEGRATION_ID}`;

async function review(page: Page, id: string): Promise<Locator> {
  await openPanel(page, id);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

async function run(page: Page, id: string, outcome: string | RegExp): Promise<void> {
  await review(page, id);
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(page.getByTestId('outcome')).toContainText(outcome);
}

const ready = async (page: Page): Promise<void> => {
  await expect(
    page.getByRole('heading', { level: 1, name: 'Partners and integrations' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 4, name: 'Scripted webhook', exact: true }),
  ).toBeVisible();
  await openAll(page);
};

const state = (page: Page): Locator =>
  page.locator('[data-integration="scripted-webhook"]').getByTestId('integration-state');

test.describe('the partners screen (FIX-MGMT-009)', () => {
  test('lists the partner, its entitlements and integration, and the open items; axe', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    await enter(page, es);
    await ready(page);
    await expect(page.getByRole('heading', { level: 2, name: 'Scripted partner' })).toBeVisible();
    await expect(state(page)).toHaveText('Draft');
    await expect(page.getByTestId('last-test')).toHaveText('Not tested yet');
    await expect(
      page.locator('[data-entitlement="INTEGRATION_ACTIVATED"]').getByTestId('entitlement-state'),
    ).toHaveText('Current');
    await expect(page.getByTestId('attention')).toContainText('DELIVERY_FAILED_FINAL');
    await expect(page.getByTestId('no-secrets')).toBeVisible();
    // a DRAFT integration offers configure but no test, activation or move
    await expect(panel(page, `configure-${INTEGRATION_ID}`)).toHaveCount(1);
    await expect(panel(page, `test-${INTEGRATION_ID}`)).toHaveCount(0);
    await expect(panel(page, `activate-${INTEGRATION_ID}`)).toHaveCount(0);
    await expect(panel(page, `disable-${INTEGRATION_ID}`)).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Partners and integrations' })).toBeVisible();
    await axe(page);
    expect(es.violations).toEqual([]);
  });

  test('every integration leg of the audited script can be done from the screen (AC-1)', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    await enter(page, es);
    await ready(page);

    // an endpoint, then an outbound signing reference for it, by variable name only
    await page
      .getByLabel('Endpoint address for Scripted webhook')
      .fill('https://hooks.example/in/abc');
    await run(page, `register-endpoint-${INTEGRATION_ID}`, 'The endpoint was registered');
    await expect(page.locator('[data-endpoint]').first()).toContainText('https://hooks.example');
    const rotate = `rotate-${INTEGRATION_ID}`;
    await page.getByLabel('Purpose of the new reference').selectOption('OUTBOUND_SIGNING');
    await page.getByLabel('Endpoint it signs for').selectOption({ index: 1 });
    await page
      .getByLabel('Railway variable name for Scripted webhook')
      .fill('INTEGRATION_SECRET_SCRIPTED_OUT');
    await expect((await review(page, rotate)).getByTestId(`${rotate}-variable`)).toHaveText(
      'INTEGRATION_SECRET_SCRIPTED_OUT',
    );
    await panel(page, rotate)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.getByTestId('outcome')).toContainText('credential references were changed');
    // the reference is listed by purpose; its variable name is never shown back
    await expect(page.locator('[data-reference="OUTBOUND_SIGNING"]')).toHaveCount(1);
    await expect(page.getByText('INTEGRATION_SECRET_SCRIPTED_OUT')).toHaveCount(0);

    await run(page, `configure-${INTEGRATION_ID}`, 'The integration was configured');
    await expect(state(page)).toHaveText('Configured');
    await run(page, `test-${INTEGRATION_ID}`, 'The test answered: passed');
    await expect(state(page)).toHaveText('Testing');
    await run(page, `activate-${INTEGRATION_ID}`, 'The integration was activated');
    await expect(state(page)).toHaveText('Active');

    await openPanel(page, `degrade-${INTEGRATION_ID}`);
    await page.getByLabel('Reason code to degrade Scripted webhook').fill('SLOW_ANSWERS');
    await run(page, `degrade-${INTEGRATION_ID}`, 'Degrade: done');
    await expect(state(page)).toHaveText('Degraded');
    await openPanel(page, `recover-${INTEGRATION_ID}`);
    await page.getByLabel('Reason code to recover Scripted webhook').fill('ANSWERS_NORMAL');
    await run(page, `recover-${INTEGRATION_ID}`, 'Recover: done');
    await expect(state(page)).toHaveText('Active');

    // rotation: a new reference and the old one retired in one command
    const old = es.integration().references[0]?.id ?? '';
    await page.getByLabel('Purpose of the new reference').selectOption('OUTBOUND_SIGNING');
    await page.getByLabel('Endpoint it signs for').selectOption({ index: 1 });
    await page
      .getByLabel('Railway variable name for Scripted webhook')
      .fill('INTEGRATION_SECRET_SCRIPTED_OUT_V2');
    await page.getByLabel('Reference to retire').selectOption(old);
    await run(page, rotate, 'credential references were changed');

    await openPanel(page, `disable-${INTEGRATION_ID}`);
    await page.getByLabel('Reason code to disable Scripted webhook').fill('TEST_FINISHED');
    const disable = await review(page, `disable-${INTEGRATION_ID}`);
    await expect(disable).toContainText('core journeys');
    await expect(disable).toContainText('Scripted webhook (scripted-webhook)');
    await panel(page, `disable-${INTEGRATION_ID}`)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(state(page)).toHaveText('Disabled');

    // entitlements, a new partner and integration, and an item needing a person
    await page
      .getByLabel('Entitlement to grant to Scripted partner')
      .selectOption('INTEGRATION_DISABLED');
    await page.getByLabel('Reason code for the grant to Scripted partner').fill('HEALTH_EVENTS');
    await run(page, `grant-${PARTNER_ID}`, 'The entitlement was granted');
    await page.getByLabel('Reason code for revoking Integration activated').fill('NOT_NEEDED');
    await run(page, `revoke-${ENTITLEMENT_ID}`, 'The entitlement was revoked');
    await page
      .getByLabel('Resolution code for this Delivery failed final item')
      .fill('PARTNER_TOLD');
    await run(page, `resolve-${ITEM_ID}`, 'The item was resolved');
    await expect(page.getByTestId('attention')).toContainText('No open item.');
    await page.getByLabel('Integration label for Scripted partner').fill('scripted-poll');
    await run(page, `create-integration-${PARTNER_ID}`, 'The integration was created');
    await expect(
      page.getByRole('heading', { level: 4, name: 'Scripted poll', exact: true }),
    ).toBeVisible();
    await page.getByLabel('Partner label').fill('second-test');
    await page.getByLabel('Partner display name').fill('Second test partner');
    await expect(await review(page, 'create-partner')).toContainText(
      'Only the scripted test partner exists for now: create no real partner here.',
    );
    await panel(page, 'create-partner').getByRole('button', { name: 'Go back' }).click();
    await run(page, 'create-partner', 'The partner was created');
    await expect(
      page.getByRole('heading', { level: 2, name: 'Second test partner' }),
    ).toBeVisible();

    expect(posts(es).map((r) => r.path.replace(INTEGRATION_ID, 'I'))).toEqual([
      '/api/v1/manage/integrations/I/webhook-endpoints',
      '/api/v1/manage/integrations/I/credential-rotations',
      '/api/v1/manage/integrations/I/configure',
      '/api/v1/manage/integrations/I/test',
      '/api/v1/manage/integrations/I/activate',
      '/api/v1/manage/integrations/I/degrade',
      '/api/v1/manage/integrations/I/recover',
      '/api/v1/manage/integrations/I/credential-rotations',
      '/api/v1/manage/integrations/I/disable',
      `/api/v1/manage/partners/${PARTNER_ID}/entitlements/v2`,
      `/api/v1/manage/partners/${PARTNER_ID}/entitlements/${ENTITLEMENT_ID}/revoke/v2`,
      `/api/v1/manage/integrations/attention-items/${ITEM_ID}/resolve`,
      '/api/v1/manage/integrations',
      '/api/v1/manage/partners',
    ]);
    expect(posts(es)[1]?.body).toEqual({
      expected_version: 2,
      add: {
        purpose: 'OUTBOUND_SIGNING',
        webhook_endpoint_id: es.integration().endpoints[0]?.id,
        variable_name: 'INTEGRATION_SECRET_SCRIPTED_OUT',
      },
    });
    expect(new Set(posts(es).map((r) => r.key)).size).toBe(posts(es).length);
    expect(es.violations).toEqual([]);
  });

  test('a canary secret in any response never reaches the page, the console or the reports (AC-2)', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    es.canary = true;
    const logged = await enter(page, es);
    await ready(page);
    await page
      .getByLabel('Endpoint address for Scripted webhook')
      .fill('https://hooks.example/in/abc');
    await run(page, `register-endpoint-${INTEGRATION_ID}`, 'The endpoint was registered');
    await expect(page.locator('body')).not.toContainText(CANARY);
    expect(await page.content()).not.toContain(CANARY);
    // the reports went through (the screen-opened report), and none carries the canary or the path
    expect(logged.some((line) => line.includes('[fixora report]'))).toBe(true);
    expect(logged.filter((line) => line.includes(CANARY))).toEqual([]);
    expect(logged.filter((line) => line.includes('/in/abc'))).toEqual([]);
    // the stub returned the full address this time: the screen shows the scheme and host only
    await expect(page.locator('[data-endpoint]').first()).toContainText('https://hooks.example');
    await expect(page.locator('[data-integration]')).not.toContainText('/in/abc');
    // a reference is added by variable name: nothing of it or of the canary is kept in the tab
    await page.getByLabel('Purpose of the new reference').selectOption('OUTBOUND_SIGNING');
    await page.getByLabel('Endpoint it signs for').selectOption({ index: 1 });
    await page
      .getByLabel('Railway variable name for Scripted webhook')
      .fill('INTEGRATION_SECRET_SCRIPTED_OUT');
    await run(page, `rotate-${INTEGRATION_ID}`, 'credential references were changed');
    const kept = await page.evaluate(() =>
      [window.sessionStorage, window.localStorage]
        .flatMap((store) =>
          Array.from({ length: store.length }, (_, i) => {
            const name = store.key(i) ?? '';
            return `${name}=${store.getItem(name) ?? ''}`;
          }),
        )
        .join('\n'),
    );
    expect(kept).not.toContain(CANARY);
    expect(kept).not.toContain('INTEGRATION_SECRET_SCRIPTED_OUT');
    expect(kept).not.toContain('/in/abc');
    // no form field is a password or secret field
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
  });

  test('an endpoint whose answer is lost and that is confirmed again after a new read is registered once', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    const answer = es.handler;
    let lose = true;
    es.handler = (request) => {
      const given = answer(request);
      if (request.method !== 'POST' || !lose) return given;
      lose = false;
      return { status: 200, body: {} };
    };
    await enter(page, es);
    await ready(page);
    const id = `register-endpoint-${INTEGRATION_ID}`;
    await page.getByLabel('Endpoint address for Scripted webhook').fill('https://hooks.example/in');
    await review(page, id);
    await panel(page, id)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.locator('[data-refusal="unconfirmed"]')).toContainText(
      'read the record again first',
    );
    await page.getByRole('button', { name: 'Refresh the partners' }).click();
    await expect(page.locator('[data-endpoint]')).toHaveCount(1);
    await run(page, id, 'nothing was applied twice');
    expect(posts(es)).toHaveLength(2);
    expect(new Set(posts(es).map((r) => r.key)).size).toBe(1);
    expect(es.integration().endpoints).toHaveLength(1);
  });

  test('an entitlement whose try had no answer and arrived late: the refusal says that the earlier try may have written it', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    const answer = es.handler;
    // the first try is on its way while the page reads again, and is carried out before the second
    let late: (() => unknown) | undefined;
    es.handler = (request) => {
      if (request.method !== 'POST') return answer(request);
      if (late === undefined) {
        late = () => answer(request);
        return { status: 200, body: {} };
      }
      late();
      return answer(request);
    };
    expectConsoleErrors(/409/);
    await enter(page, es);
    await ready(page);
    const id = `grant-${PARTNER_ID}`;
    await page.getByLabel('Entitlement to grant to Scripted partner').selectOption('WEBHOOK_TEST');
    await page.getByLabel('Reason code for the grant to Scripted partner').fill('TEST_DELIVERIES');
    const confirm = async () => {
      await review(page, id);
      await panel(page, id)
        .getByRole('button', { name: /^Confirm: / })
        .click();
    };
    await confirm();
    await expect(page.locator('[data-refusal="unconfirmed"]')).toBeVisible();
    await confirm();
    await expect(page.locator('[data-refusal="write_conflict"]')).toContainText(
      'An earlier try had no clear answer and may have written it.',
    );
    expect(posts(es)).toHaveLength(2);
  });

  test('two endpoints on one host are told apart wherever one is chosen or retired (review M-1)', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    await enter(page, es);
    await ready(page);
    const address = page.getByLabel('Endpoint address for Scripted webhook');
    await address.fill('https://hooks.example/in/old');
    await run(page, `register-endpoint-${INTEGRATION_ID}`, 'The endpoint was registered');
    await expect(page.locator('[data-endpoint]')).toHaveCount(1);
    await address.fill('https://hooks.example/in/new');
    await run(page, `register-endpoint-${INTEGRATION_ID}`, 'The endpoint was registered');
    await expect(page.locator('[data-endpoint]')).toHaveCount(2);
    const [first, second] = es.integration().endpoints.map((e) => e.id);
    await page.getByLabel('Purpose of the new reference').selectOption('OUTBOUND_SIGNING');
    const options = await page
      .getByLabel('Endpoint it signs for')
      .locator('option')
      .allTextContents();
    expect(options).toHaveLength(3);
    expect(new Set(options).size).toBe(3);
    const titles = await Promise.all(
      [first, second].map((id) =>
        panel(page, `retire-endpoint-${id ?? ''}`)
          .getByRole('heading')
          .first()
          .textContent(),
      ),
    );
    expect(titles[0]).not.toEqual(titles[1]);
    // retiring the second one retires that one only
    await run(page, `retire-endpoint-${second ?? ''}`, 'The endpoint was retired');
    expect(es.integration().endpoints.map((e) => e.retired_at === null)).toEqual([true, false]);
  });

  test('a test delivery is offered only to an operating, entitled integration, and queues one WEBHOOK_TEST delivery (Part 2)', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    const i = es.integration();
    i.state = 'ACTIVE';
    i.endpoints.push({
      id: '71000000-0000-4000-8000-000000000001',
      address: 'https://hooks.example/in/abc',
      retired_at: null,
      created_at: '2026-11-30T09:00:00.000Z',
    });
    await enter(page, es);
    await ready(page);
    const send = `test-delivery-${i.endpoints[0]?.id ?? ''}`;
    // no WEBHOOK_TEST entitlement yet: nothing is offered
    await expect(panel(page, send)).toHaveCount(0);
    await page.getByLabel('Entitlement to grant to Scripted partner').selectOption('WEBHOOK_TEST');
    await page.getByLabel('Reason code for the grant to Scripted partner').fill('TEST_DELIVERIES');
    await run(page, `grant-${PARTNER_ID}`, 'The entitlement was granted');
    // the statement names the endpoint and the test event; the send queues one delivery
    const statement = await review(page, send);
    await expect(statement).toContainText(
      'signed test delivery of Scripted webhook (scripted-webhook)',
    );
    await expect(statement).toContainText('https://hooks.example (registered Nov 30, 2026');
    await panel(page, send)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.getByTestId('outcome')).toContainText('The test delivery was queued');
    expect(es.deliveries.map((d) => [d.event_type, d.webhook_endpoint_id, d.state])).toEqual([
      ['WEBHOOK_TEST', i.endpoints[0]?.id, 'PENDING'],
    ]);
    // the version 2 routes only; the body names the endpoint and nothing else
    expect(es.violations).toEqual([]);
    expect(posts(es).at(-1)?.path).toBe(`${I}/test-deliveries`);
    expect(posts(es).at(-1)?.body).toEqual({ webhook_endpoint_id: i.endpoints[0]?.id });

    // the same words again are another answer: they are kept back and given again
    const words = page.getByTestId('outcome').locator('> div');
    await expect(words).toHaveCSS('visibility', 'visible');
    const said = await words.innerText();
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      new MutationObserver(() => {
        const now = document.querySelector('[data-testid="outcome"] > div');
        if (now !== null) seen.push(getComputedStyle(now).visibility);
      }).observe(document.body, { childList: true, subtree: true, attributes: true });
    });
    await review(page, send);
    await panel(page, send)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect.poll(() => es.deliveries.length).toBe(2);
    const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    await expect.poll(async () => (await seen()).includes('hidden')).toBe(true);
    await expect.poll(async () => (await seen()).at(-1)).toBe('visible');
    expect(await words.innerText()).toBe(said);
  });

  test('a test delivery the server no longer permits reads the page again and queues nothing (Part 2)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const es = new EcosystemStub();
    const i = es.integration();
    i.state = 'ACTIVE';
    i.endpoints.push({
      id: '71000000-0000-4000-8000-000000000001',
      address: 'https://hooks.example/in/abc',
      retired_at: null,
      created_at: '2026-11-30T09:00:00.000Z',
    });
    es.entitlements.push({
      id: '73000000-0000-4000-8000-000000000009',
      partner_id: PARTNER_ID,
      entitlement_key: 'WEBHOOK_TEST',
      current: true,
      grant_reason_code: 'TEST_DELIVERIES',
      granted_at: '2026-11-30T09:00:00.000Z',
      revoke_reason_code: null,
      revoked_at: null,
      version: 1,
    });
    await enter(page, es);
    await ready(page);
    const send = `test-delivery-${i.endpoints[0]?.id ?? ''}`;
    await review(page, send);
    // the entitlement is revoked by someone else meanwhile
    const held = es.entitlements.at(-1);
    if (held !== undefined) held.current = false;
    await panel(page, send)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.locator('[data-refusal="delivery_not_permitted"]')).toBeVisible();
    expect(es.deliveries).toEqual([]);
    // read again: the partner no longer holds it, so no test is offered
    await expect(panel(page, send)).toHaveCount(0);
  });

  test('without a recent sign-in the sign-in opens in place, the reason is kept, and the same request is sent after (AC-3)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const es = new EcosystemStub();
    es.integration().state = 'ACTIVE';
    es.recentSignIn = false;
    await enter(page, es);
    await ready(page);
    await page.getByLabel('Reason code to disable Scripted webhook').fill('TEST_FINISHED');
    await review(page, `disable-${INTEGRATION_ID}`);
    await panel(page, `disable-${INTEGRATION_ID}`)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(posts(es)).toHaveLength(1);
    es.recentSignIn = true;
    await signInWithEmailCode(page);
    await ready(page);
    await expect(page.getByLabel('Reason code to disable Scripted webhook')).toHaveValue(
      'TEST_FINISHED',
    );
    await run(page, `disable-${INTEGRATION_ID}`, 'Disable: done');
    const [first, second] = posts(es);
    expect(second?.path).toBe(`${I}/disable`);
    expect(second?.key).toBe(first?.key);
    expect(es.integration().state).toBe('DISABLED');
    expect(es.violations).toEqual([]);
  });

  test("a refused destination shows the server's stable code and keeps the address (AC-4)", async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const es = new EcosystemStub();
    await enter(page, es);
    await ready(page);
    const field = page.getByLabel('Endpoint address for Scripted webhook');
    await field.fill('https://internal.example/hook');
    await review(page, `register-endpoint-${INTEGRATION_ID}`);
    await panel(page, `register-endpoint-${INTEGRATION_ID}`)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    const refusal = page.locator('[data-refusal="endpoint_refused"]');
    await expect(refusal).toContainText('INTEGRATION_ENDPOINT_REFUSED');
    await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
    await expect(field).toHaveValue('https://internal.example/hook');
    expect(es.integration().endpoints).toEqual([]);
    // once the cause is fixed, the same request is accepted: a refusal is not replayed (review m-3)
    es.refusedHosts = [];
    await run(page, `register-endpoint-${INTEGRATION_ID}`, 'The endpoint was registered');
    expect(es.integration().endpoints).toHaveLength(1);
    const [refused, accepted] = posts(es);
    expect(accepted?.key).toBe(refused?.key);
    // the client's own check: an address with a query is never sent
    await field.fill('https://hooks.example/in?token=1');
    await expect(
      panel(page, `register-endpoint-${INTEGRATION_ID}`).getByRole('button', {
        name: 'Review and confirm',
      }),
    ).toBeDisabled();
    expect(posts(es)).toHaveLength(2);
  });

  test('a move the server refuses reads the integration again and resends nothing', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const es = new EcosystemStub();
    await enter(page, es);
    await ready(page);
    // configure needs a credential reference first: the server says so
    await review(page, `configure-${INTEGRATION_ID}`);
    await panel(page, `configure-${INTEGRATION_ID}`)
      .getByRole('button', { name: /^Confirm: / })
      .click();
    await expect(page.locator('[data-refusal="credential_required"]')).toBeVisible();
    expect(posts(es)).toHaveLength(1);
    expect(es.integration().state).toBe('DRAFT');
  });

  test('offline: no change control is offered; back online everything is read again', async ({
    page,
    context,
  }) => {
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const es = new EcosystemStub();
    await enter(page, es);
    await ready(page);
    await expect(page.getByRole('button', { name: 'Review and confirm' }).first()).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.locator('[data-action]')).toHaveCount(0);
    const reads = es.requestsTo(/^GET \/api\/v1\/manage\/integrations\/7/).length;
    await context.setOffline(false);
    await expect(page.getByRole('button', { name: 'Review and confirm' }).first()).toBeVisible();
    await expect
      .poll(() => es.requestsTo(/^GET \/api\/v1\/manage\/integrations\/7/).length)
      .toBeGreaterThan(reads);
  });

  test('a reader of partners only sees no integration, no item and no command', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    await enter(page, es, PARTNER_READER_ME);
    await expect(page.getByRole('heading', { level: 2, name: 'Scripted partner' })).toBeVisible();
    await expect(page.locator('[data-action]')).toHaveCount(0);
    await expect(page.getByTestId('attention')).toHaveCount(0);
    expect(es.requestsTo(/integrations/)).toEqual([]);
  });

  test('a person admitted to the shell without ecosystem.partner.read sees the refusal and no read is sent', async ({
    page,
  }) => {
    const es = new EcosystemStub();
    await enter(page, es, NO_PARTNERS_ME);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Partners and integrations' })).toHaveCount(0);
    expect(es.requestsTo(/partners|integrations/)).toEqual([]);
  });
});
