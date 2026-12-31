import { type Locator, type Page, expect } from '@playwright/test';

import * as access from '../../src/lib/access';
import { ACTION_KEY as CLAIM_ACTION_KEY } from '../../src/lib/claims/offer';
import { COMPLAINT_STEP_KEY } from '../../src/lib/complaints/offer';
import * as credentialKeys from '../../src/lib/credentials/permissions';
import * as caseLink from '../../src/lib/dispatch/case-link';
import { ACTION_KEY as PAYMENT_ACTION_KEY } from '../../src/lib/payments/offer';
import { CASE_ADMIN_ME, CASE_ID, CaseStub, auditRow, timelineEntry } from '../case-stub';
import {
  CREDENTIAL_REVIEWER_ME,
  CredentialStub,
  contractorId,
  credential,
  technician,
  technicianId,
} from '../credential-stub';
import { DISPATCHER_ME, DispatchStub } from '../dispatch-stub';
import { ExceptionsStub, meWith } from '../exceptions-stub';
import {
  FORBIDDEN_ME,
  type MeAnswer,
  type Stubs,
  TOTP_CODE,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import {
  type LeftOut,
  READ_AGAIN,
  eachReadCounts,
  holdAll,
  holdKey,
  listen,
  pressHeld,
  quiet,
  readsOf,
} from '../place-checks';
import { STORAGE_ORIGIN } from '../playwright.config';
import { PAYMENTS_ME, PaymentStub, paymentId, stubItem, stubPayment } from '../payment-stub';
import { QUEUE_AGENT_ME, QueueStub, queueId, stubCase } from '../queue-stub';
import { REVIEWER_ME, ReviewStub, assetId, caseId, review, reviewId } from '../review-stub';
import { type Handler, SCREENS, type ScreenRow } from '../screens';

/**
 * Place kept, told once (FIX-OPSW-015, section 22 item 7): on every page that has "Refresh", and with
 * every other button and link that reads, the focus stays where it is or goes on to what took its
 * place, and a screen reader is told once. Then the steps of the sign-in. Rule R-1: stubs only.
 */

const IMAGE = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';
const NIL = '00000000-0000-4000-8000-000000000000';
const failure = {
  status: 503,
  body: {
    error: { code: 'DATABASE_UNAVAILABLE', message: 'SERVER PROSE', retryable: true, details: {} },
    meta: { request_id: NIL, correlation_id: NIL },
  },
};

/** Pages with no "Refresh", and why. */
const NO_REFRESH: Readonly<Record<string, string>> = {
  '/ops/search': 'it reads only when somebody searches',
};

/** What the access check reads: "Refresh" may ask that again, and its answer has its own words. */
const ACCESS = /^\/api\/v1\/(me|manage\/diagnostic-reviews)$/;

const ACCESS_READ = '/api/v1/manage/diagnostic-reviews';

/** Reads that "Refresh" leaves out, and why. */
const LEFT_OUT: Readonly<Record<string, readonly LeftOut[]>> = {
  '/ops/ai-review/[reviewId]': [
    {
      match: /\/safety-answers$/,
      why: 'the answers of a case that was sent do not change, and each read of them is recorded',
    },
  ],
  '/ops/credentials': [
    {
      match: /\/contractors\/[^/]+$/,
      why: 'only the name of a company, for the rows that name it',
    },
  ],
  '/ops/credentials/[technicianId]': [
    { match: /\/contractors\/[^/]+$/, why: 'only the name of the company' },
  ],
};

/**
 * Every key a screen of this app asks for, so that no part of a page is hidden for want of one. A new key
 * that is neither in an account of `SCREENS` nor in these modules as `..._PERMISSION` must be added here.
 */
const EVERY_KEY: readonly string[] = [
  ...SCREENS.flatMap((row) => keysOf(row.me)),
  ...[access, credentialKeys, caseLink].flatMap((module) =>
    Object.entries(module).flatMap(([name, key]) =>
      name.endsWith('_PERMISSION') && typeof key === 'string' ? [key] : [],
    ),
  ),
  ...Object.values(PAYMENT_ACTION_KEY),
  ...Object.values(CLAIM_ACTION_KEY),
  COMPLAINT_STEP_KEY,
];

function keysOf(me: MeAnswer): readonly string[] {
  return (me.body as { data: { permissions: string[] } }).data.permissions;
}

function withEveryKey(me: MeAnswer): MeAnswer {
  const body = me.body as { data: Record<string, unknown> };
  return {
    ...me,
    body: { ...body, data: { ...body.data, permissions: [...new Set(EVERY_KEY)] } },
  };
}

/** The page's own stub, and for what it does not know the stub of the screen that does. */
function everyStub(row: ScreenRow): Handler {
  const payments = new PaymentStub();
  payments.companySetup = 'NOT_STARTED';
  const setup: Handler = (request) =>
    request.path.startsWith('/api/v1/manage/payees/') ? payments.handler(request) : undefined;
  const handlers = [setup, ...[row, ...SCREENS].map((one) => one.handler())];
  return (request) => {
    for (const handler of handlers) {
      const answer = handler(request);
      if (answer !== undefined) return answer;
    }
    return undefined;
  };
}

/** Reads a page makes only for an account with more keys than its row has. */
const ONLY_WITH_MORE_KEYS: Readonly<Record<string, readonly RegExp[]>> = {
  '/ops/credentials/companies/[contractorId]': [/\/payees\/[^/]+\/onboarding$/],
  '/ops/complaints': [/\/ops\/queues$/],
};

/** The reads the page sends to the API, without who is signed in. */
function apiReads(page: Page): { readonly take: () => string[] } {
  let seen: string[] = [];
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url());
    if (request.method() === 'GET' && pathname.startsWith('/api/') && pathname !== '/api/v1/me')
      seen.push(pathname + search);
  });
  return {
    take: () => {
      const taken = seen;
      seen = [];
      return taken;
    },
  };
}

/** The browser tab is looked at again, and then the browser is online again: one read of each. */
async function comesBack(page: Page, reads: { readonly take: () => string[] }): Promise<void> {
  for (const event of ['visibilitychange', 'online']) {
    await page.evaluate((name) => {
      (name === 'online' ? window : document).dispatchEvent(new Event(name));
    }, event);
    await quiet(page);
    await expect(refresh(page)).not.toHaveAttribute('aria-disabled');
    await quiet(page);
    const again = reads.take();
    // the access check asks this one on every page; a second is the page's own
    expect(again, 'the access is checked again').toContain(ACCESS_READ);
    again.splice(again.indexOf(ACCESS_READ), 1);
    expect(
      again.filter((one, i) => again.indexOf(one) !== i),
      `read twice on ${event}`,
    ).toEqual([]);
    expect(again, `${event} reads the page again`).not.toEqual([]);
  }
}

/** The page's own read fails; the access check, which a page may ask again after that, does not. */
const failing =
  (read: RegExp, real: Handler): Handler =>
  (request) =>
    request.method === 'GET' && read.test(request.path) ? failure : real(request);

const refresh = (page: Page) => page.locator('main').getByRole('button', { name: /^Refresh\b/ });

async function enter(page: Page, path: string, me: MeAnswer, handler: Handler): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  await expect(page.getByRole('navigation').first()).toBeVisible();
  return stubs;
}

async function openRow(page: Page, row: ScreenRow): Promise<Stubs> {
  const stubs = await enter(page, row.path, row.me, row.handler());
  if (row.type !== undefined) await page.locator(row.type.field).fill(row.type.text);
  await expect(page.locator(row.ready).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  return stubs;
}

for (const row of SCREENS) {
  const why = NO_REFRESH[row.page];
  if (why !== undefined) {
    test(`${row.page}: no Refresh, because ${why}`, async ({ page }) => {
      await enter(page, row.path, row.me, row.handler());
      await expect(page.getByRole('heading', { level: 1, name: row.heading })).toBeVisible();
      await expect(refresh(page)).toHaveCount(0);
    });
    continue;
  }

  test(`${row.page}: Refresh keeps its place and is told once`, async ({ page }) => {
    await openRow(page, row);
    const button = refresh(page);
    const { said } = await listen(page);

    await pressHeld(page, button);
    await expect(button).not.toHaveAttribute('aria-disabled');
    await expect.poll(said).toContain(READ_AGAIN);
    await quiet(page);
    expect(await said(), 'told once, and nothing else').toEqual([READ_AGAIN]);
    await expect(button).toBeFocused();

    // each press is told, not only the first
    await page.keyboard.press('Enter');
    await expect.poll(said).toEqual([READ_AGAIN, READ_AGAIN]);
    await quiet(page);
    expect(await said()).toHaveLength(2);
    await expect(button).toBeFocused();
  });

  test(`${row.page}: a person who has moved on during Refresh stays where they are`, async ({
    page,
  }) => {
    await openRow(page, row);
    const reads = await holdAll(page);
    await refresh(page).focus();
    await page.keyboard.press('Enter');
    await expect.poll(reads.asked).toBeGreaterThan(0);
    const elsewhere = page.getByRole('link', { name: /^Skip to/ });
    await elsewhere.focus();
    await reads.letGo();
    await expect(refresh(page)).not.toHaveAttribute('aria-disabled');
    await quiet(page);
    await expect(elsewhere).toBeFocused();
  });

  test(`${row.page}: a Refresh that fails says so, not that the page was read`, async ({
    page,
  }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await openRow(page, row);
    const { said } = await listen(page);
    stubs.handler = failing(row.read?.match ?? /./, row.handler());
    await refresh(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('main [data-refusal]').first()).toBeVisible();
    await expect(refresh(page)).not.toHaveAttribute('aria-disabled');
    await quiet(page);
    const words = await said();
    expect(words).not.toEqual([]);
    expect(words).not.toContain(READ_AGAIN);
    await expect(refresh(page)).toBeFocused();
  });

  test(`${row.page}: each read that Refresh repeats counts, and what it leaves out has a reason`, async ({
    page,
  }) => {
    test.slow();
    expectConsoleErrors(/^Failed to load resource/);
    const reads = readsOf(page);
    await openRow(page, row);
    // on the pages whose own read is also one of the access check, the test above fails it
    await eachReadCounts(page, refresh(page), reads.take(), LEFT_OUT[row.page] ?? [], ACCESS);
  });

  test(`${row.page}: coming back to the tab, or online, reads nothing twice, for its own account`, async ({
    page,
  }) => {
    const reads = apiReads(page);
    await openRow(page, row);
    reads.take();
    await comesBack(page, reads);
  });

  test(`${row.page}: coming back to the tab, or online, reads nothing twice, for an account with every key`, async ({
    page,
  }) => {
    const reads = apiReads(page);
    const unanswered: string[] = [];
    const answer = everyStub(row);
    const handler: Handler = (request) => {
      const answered = answer(request);
      if (answered === undefined && !ACCESS.test(request.path)) unanswered.push(request.path);
      return answered;
    };
    await openRow(page, { ...row, me: withEveryKey(row.me), handler: () => handler });
    const onOpen = reads.take();
    for (const read of ONLY_WITH_MORE_KEYS[row.page] ?? [])
      expect(onOpen, 'the part is on the page').toContainEqual(expect.stringMatching(read));
    await comesBack(page, reads);
    expect(unanswered, 'reads no stub answers').toEqual([]);
  });
}

test('a payment whose card hold is kept: coming back to the tab, or online, reads nothing twice', async ({
  page,
}) => {
  const ps = new PaymentStub();
  ps.payments = [
    stubPayment(1, { reconciliation_items: [stubItem(1, { kind: 'HOLD_NOT_RELEASED' })] }),
  ];
  const reads = apiReads(page);
  await enter(page, `/ops/payments/${paymentId(1)}`, PAYMENTS_ME, ps.handler);
  await expect(page.getByTestId('kept-hold')).toHaveAttribute('aria-busy', 'false');
  await quiet(page);
  expect(reads.take()).toContainEqual(expect.stringMatching(/\/kept-hold$/));
  await comesBack(page, reads);
});

for (const [what, path, me, stubbed] of [
  ['the home', '/ops', QUEUE_AGENT_ME, new QueueStub()],
  ['a queue', `/ops/queues/${queueId(0)}`, QUEUE_AGENT_ME, new QueueStub()],
  ['a case', `/ops/cases/${CASE_ID}`, CASE_ADMIN_ME, new CaseStub()],
] as const) {
  test(`${what} with its live connection open: coming back to the tab, or online, reads nothing twice`, async ({
    page,
  }) => {
    stubbed.streams = true;
    const reads = apiReads(page);
    await enter(page, path, me, stubbed.handler);
    await expect.poll(() => stubbed.openStreams.length).toBe(1);
    await expect(refresh(page)).not.toHaveAttribute('aria-disabled');
    await quiet(page);
    reads.take();
    await comesBack(page, reads);
  });
}

test('a read the page makes by itself says nothing and moves nobody', async ({ page }) => {
  const qs = new QueueStub();
  qs.streams = true;
  qs.cases = [stubCase(1, 0)];
  await enter(page, `/ops/queues/${queueId(0)}`, QUEUE_AGENT_ME, qs.handler);
  await expect(page.locator('[data-case]')).toHaveCount(1);
  await expect.poll(() => qs.liveStreams().length).toBe(1);
  const { said } = await listen(page);
  await refresh(page).focus();
  qs.cases.push(stubCase(2, 0));
  qs.notifyQueue(0);
  await expect(page.locator('[data-case]')).toHaveCount(2);
  await quiet(page);
  expect(await said()).toEqual([]);
  await expect(refresh(page)).toBeFocused();
});

test('a case that is being read again never says that it could not be; one that could not does', async ({
  page,
}) => {
  expectConsoleErrors(/^Failed to load resource/);
  const cs = new CaseStub();
  const stubs = await enter(page, `/ops/cases/${CASE_ID}`, CASE_ADMIN_ME, cs.handler);
  await expect(page.getByTestId('case-state')).toBeVisible();
  await page.waitForLoadState('networkidle');
  const failed = page.locator('main').getByText(/could not be read again/);
  await expect(failed).toHaveCount(0);

  const reads = await holdAll(page);
  await refresh(page).click();
  await expect.poll(reads.asked).toBeGreaterThan(0);
  await expect(refresh(page)).toHaveAttribute('aria-disabled', 'true');
  await quiet(page);
  await expect(failed).toHaveCount(0);
  await reads.letGo();
  await expect(refresh(page)).not.toHaveAttribute('aria-disabled');
  await expect(failed).toHaveCount(0);

  stubs.handler = failing(/\/ops\/cases\/[^/]+$/, cs.handler);
  await refresh(page).click();
  await expect(failed.first()).toBeVisible();
});

/** Presses by keyboard, lets every read end, and gives the words said since `listen`. */
async function press(page: Page, control: Locator): Promise<void> {
  await control.focus();
  await page.keyboard.press('Enter');
  await page.waitForLoadState('networkidle');
  await quiet(page);
}

test('the filters of a queue: what was chosen takes the focus, and the count is told', async ({
  page,
}) => {
  const qs = new QueueStub();
  qs.cases = [stubCase(1, 0), stubCase(2, 0), stubCase(3, 0, { state: 'ESCALATED' })];
  await enter(page, `/ops/queues/${queueId(0)}`, QUEUE_AGENT_ME, qs.handler);
  await expect(page.locator('[data-case]')).toHaveCount(3);
  const { said } = await listen(page);
  const state = page.getByTestId('queue-filters').locator('[data-filter="state"]');
  await press(page, state.getByRole('link', { name: 'Escalated' }));
  await expect(page.locator('[data-case]')).toHaveCount(1);
  await expect(state.locator('[aria-current="true"]')).toBeFocused();
  await expect(state.locator('[aria-current="true"]')).toHaveText('Escalated (chosen)');
  expect((await said()).filter((text) => text === '1 case is shown.')).toHaveLength(1);

  await press(page, state.getByRole('link', { name: 'Any' }));
  await expect(state.locator('[aria-current="true"]')).toBeFocused();
  expect((await said()).filter((text) => text === '3 cases are shown.')).toHaveLength(1);
});

test('Next page and First page: the list they belong to takes the focus and names the page', async ({
  page,
}) => {
  const es = new ExceptionsStub();
  const all = ['work-order.staff-read', 'job-failure.read', 'ops-case.read'];
  await enter(page, '/ops/exceptions', meWith(all), es.handler);
  const needs = page.locator('[data-list="needs-person"]');
  await expect(needs.locator('tbody tr').first()).toBeVisible();
  const { said } = await listen(page);
  await press(page, needs.getByRole('button', { name: 'Next page' }));
  await expect(needs.getByRole('heading', { level: 2 })).toBeFocused();
  expect((await said()).filter((text) => text === 'Page 2 is shown.')).toHaveLength(1);
  await press(page, needs.getByRole('button', { name: 'First page' }));
  await expect(needs.getByRole('heading', { level: 2 })).toBeFocused();
  expect((await said()).filter((text) => text === 'Page 1 is shown.')).toHaveLength(1);
});

test('Send to review: after Confirm its result takes the focus, with the link to the review', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.held = [
    {
      diagnostic_case_id: caseId(5),
      version: 5,
      hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'],
      usable: 1,
      arriving: 0,
      updated_at: '2026-11-05T09:00:00.000Z',
    },
  ];
  await enter(page, '/ops/ai-review', REVIEWER_ME, rs.handler);
  const row = page.locator('[data-section="held"] tbody tr');
  await press(page, row.getByRole('button', { name: 'Send to review' }));
  await press(page, row.getByRole('button', { name: 'Confirm', exact: true }));
  const routed = page.getByTestId('routed');
  await expect(routed.locator(':focus')).toContainText('is in the queue');
  await page.keyboard.press('Tab');
  await expect(routed.getByRole('link', { name: 'Open the review' })).toBeFocused();
});

test('Show evidence, and Show documents and typed detail, keep their place', async ({ page }) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  rs.evidence.set(caseId(1), [{ asset_id: assetId(1), content_type: 'image/png' }]);
  await page.route(`${STORAGE_ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: IMAGE }),
  );
  await enter(page, `/ops/ai-review/${reviewId(1)}`, REVIEWER_ME, rs.handler);
  const evidence = page.getByRole('button', { name: /^Show evidence/ });
  await expect(evidence).toBeVisible();
  await page.waitForLoadState('networkidle');
  await pressHeld(page, evidence);
  await expect(page.getByRole('img', { name: /^Evidence item 1/ })).toBeVisible();
  await expect(evidence).toBeFocused();

  await page.goto('about:blank');
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'DOCUMENTS_PENDING' })];
  cs.credentials = [credential(1, { status: 'VERIFYING' })];
  await page.unrouteAll();
  await enter(page, `/ops/credentials/${technicianId(1)}`, CREDENTIAL_REVIEWER_ME, cs.handler);
  const documents = page.getByRole('button', { name: /^Show documents and typed detail/ });
  await expect(documents).toBeVisible();
  await page.waitForLoadState('networkidle');
  const { said } = await listen(page);
  await pressHeld(page, documents);
  await expect(page.getByTestId('typed-detail')).toBeVisible();
  await quiet(page);
  await expect(documents).toBeFocused();
  const told = 'The documents and the typed detail are shown below.';
  expect((await said()).filter((text) => text === told)).toHaveLength(1);
  expect(cs.requestsTo(/\/evidence$/), 'one audited read for one press').toHaveLength(1);
});

test('a key that is held down is one press: Refresh, and a read that is recorded', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'DOCUMENTS_PENDING' })];
  cs.credentials = [credential(1, { status: 'VERIFYING' })];
  await enter(page, `/ops/credentials/${technicianId(1)}`, CREDENTIAL_REVIEWER_ME, cs.handler);
  const documents = page.getByRole('button', { name: /^Show documents and typed detail/ });
  await expect(documents).toBeVisible();
  await page.waitForLoadState('networkidle');
  const { said } = await listen(page);
  for (const key of ['Enter', 'Space'] as const) {
    const before = cs.requestsTo(/\/evidence$/).length;
    await documents.focus();
    await holdKey(page, key);
    expect(cs.requestsTo(/\/evidence$/), `${key} held`).toHaveLength(before + 1);
    await expect(documents).toBeFocused();
  }
  const heard = (await said()).length;
  for (const [i, key] of (['Enter', 'Space'] as const).entries()) {
    const before = cs.requestsTo(/\/eligibility$/).length;
    await refresh(page).focus();
    await holdKey(page, key);
    expect(cs.requestsTo(/\/eligibility$/), `${key} held`).toHaveLength(before + 1);
    expect(await said()).toHaveLength(heard + i + 1);
  }
});

test('a key that is held down is one press: Show evidence, Show more and Search', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  rs.evidence.set(caseId(1), [{ asset_id: assetId(1), content_type: 'image/png' }]);
  await page.route(`${STORAGE_ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: IMAGE }),
  );
  await enter(page, `/ops/ai-review/${reviewId(1)}`, REVIEWER_ME, rs.handler);
  const evidence = page.getByRole('button', { name: /^Show evidence/ });
  await expect(evidence).toBeVisible();
  await page.waitForLoadState('networkidle');
  await evidence.focus();
  await holdKey(page, 'Enter');
  await expect(page.getByRole('img', { name: /^Evidence item 1/ })).toBeVisible();
  expect(rs.requestsTo(/evidence/), 'one recorded read').toHaveLength(1);

  await page.goto('about:blank');
  await page.unrouteAll();
  const cs = new CredentialStub();
  cs.pageSize = 1;
  cs.technicians = [1, 2, 3, 4].map((n) => technician(n, { status: 'IDENTITY_PENDING' }));
  await enter(page, '/ops/credentials', CREDENTIAL_REVIEWER_ME, cs.handler);
  const rows = page.locator('[data-section="credential-queue"] tbody tr');
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Show more' }).focus();
  await holdKey(page, 'Enter');
  await expect(rows).toHaveCount(2);

  await page.goto('about:blank');
  await page.unrouteAll();
  const row = SCREENS.find((screen) => screen.page === '/ops/search');
  if (row?.type === undefined) throw new Error('the search has no row');
  await enter(page, row.path, row.me, row.handler());
  let searches = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('/search') && request.url().includes('/api/'))
      searches += 1;
  });
  await page.locator(row.type.field).fill(row.type.text);
  await page.locator(row.type.field).focus();
  await holdKey(page, 'Enter');
  expect(searches, 'one search').toBe(1);
});

test('the staff list of a case that could not be read again says so, once it can it goes', async ({
  page,
}) => {
  expectConsoleErrors(/^Failed to load resource/);
  const cs = new CaseStub();
  const stubs = await enter(page, `/ops/cases/${CASE_ID}`, CASE_ADMIN_ME, cs.handler);
  await expect(page.locator('#assign-staff option')).not.toHaveCount(1);
  await page.waitForLoadState('networkidle');
  stubs.handler = failing(/\/manage\/users$/, cs.handler);
  await press(page, refresh(page));
  await expect(page.getByTestId('staff-stale')).toContainText(
    'The staff list could not be read again. The one shown was read earlier',
  );
  await expect(page.locator('#assign-staff option')).not.toHaveCount(1);
  stubs.handler = cs.handler;
  await press(page, refresh(page));
  await expect(page.getByTestId('staff-stale')).toHaveCount(0);
});

test('Show more: after the end, a page that is read again says only that', async ({ page }) => {
  const cs = new CredentialStub();
  cs.pageSize = 1;
  cs.technicians = [1, 2, 3].map((n) => technician(n, { status: 'IDENTITY_PENDING' }));
  await enter(page, '/ops/credentials', CREDENTIAL_REVIEWER_ME, cs.handler);
  const rows = page.locator('[data-section="credential-queue"] tbody tr');
  await expect(rows).toHaveCount(1);
  const more = page.getByRole('button', { name: 'Show more' });
  await press(page, more);
  await press(page, more);
  await expect(page.locator('main :focus')).toHaveText('Everything is shown.');
  const { said } = await listen(page);
  await press(page, refresh(page));
  await expect(rows).toHaveCount(1);
  expect(await said()).toEqual([READ_AGAIN]);
  // nor are the old words left on the page, for whoever reads it through
  await expect(page.getByText('More is shown in the list above.')).toHaveCount(0);
  await press(page, more);
  await expect(rows).toHaveCount(2);
  expect(await said()).toEqual([READ_AGAIN, 'More is shown in the list above.']);
  await press(page, refresh(page));
  await expect(page.getByText('More is shown in the list above.')).toHaveCount(0);
});

test('Show more: a list that begins anew by itself keeps whoever is on its last line', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.pageSize = 1;
  cs.technicians = [1, 2].map((n) => technician(n, { status: 'IDENTITY_PENDING' }));
  await enter(page, '/ops/credentials', CREDENTIAL_REVIEWER_ME, cs.handler);
  const more = page.getByRole('button', { name: 'Show more' });
  await press(page, more);
  await expect(page.locator('main :focus')).toHaveText('Everything is shown.');
  const { said } = await listen(page);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(more).toBeFocused();
  await quiet(page);
  expect(await said()).toEqual([]);
});

test('Show more: keeps its place, and at the end the line that says so takes the focus', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.pageSize = 1;
  // an approved technician waits for nothing and is not in this queue
  cs.technicians = [1, 2, 3].map((n) => technician(n, { status: 'IDENTITY_PENDING' }));
  await enter(page, '/ops/credentials', CREDENTIAL_REVIEWER_ME, cs.handler);
  const rows = page.locator('[data-section="credential-queue"] tbody tr');
  await expect(rows).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  const { said } = await listen(page);
  const more = page.getByRole('button', { name: 'Show more' });
  await pressHeld(page, more);
  await expect(rows).toHaveCount(2);
  await quiet(page);
  await expect(more).toBeFocused();
  expect(await said()).toEqual(['More is shown in the list above.']);
  await press(page, more);
  await expect(rows).toHaveCount(3);
  await expect(more).toHaveCount(0);
  await expect(page.locator('main :focus')).toHaveText('Everything is shown.');
});

test('Show later entries and Show older records of a case do the same', async ({ page }) => {
  const cs = new CaseStub();
  cs.timelinePageSize = 1;
  cs.auditPageSize = 1;
  cs.timeline = [1, 2, 3].map((n) => timelineEntry(n, 'fulfillment.match.failed', 'fulfillment'));
  cs.audit = [3, 2, 1].map((n) => auditRow(n, 'ops_case', CASE_ID, 'ops-case.open'));
  await enter(page, `/ops/cases/${CASE_ID}`, CASE_ADMIN_ME, cs.handler);
  await expect(page.getByTestId('case-state')).toBeVisible();
  await page.waitForLoadState('networkidle');

  const later = page.getByRole('button', { name: 'Show later entries' });
  await press(page, later);
  await expect(later).toBeFocused();
  await press(page, later);
  await expect(later).toHaveCount(0);
  await expect(page.locator('main :focus')).toHaveText('End of the list.');

  await press(page, page.getByRole('button', { name: 'Show the audit trail of this case' }));
  const older = page.getByRole('button', { name: 'Show older records of this case' });
  await press(page, older);
  await expect(older).toBeFocused();
  await press(page, older);
  await expect(older).toHaveCount(0);
  await expect(page.locator('main :focus')).toHaveText('End of the list.');
});

test('Search keeps its place, and the result is told', async ({ page }) => {
  const row = SCREENS.find((screen) => screen.page === '/ops/search');
  if (row?.type === undefined) throw new Error('the search has no row');
  await enter(page, row.path, row.me, row.handler());
  await page.locator(row.type.field).fill(row.type.text);
  const { said } = await listen(page);
  const search = page.locator('main').getByRole('button', { name: /^Search/ });
  await pressHeld(page, search);
  await expect(page.locator(row.ready).first()).toBeVisible();
  await quiet(page);
  await expect(search).toBeFocused();
  expect(await said()).toHaveLength(1);
});

test('a reference that is not whole is refused in words', async ({ page }) => {
  const words = 'This is not a full reference. Paste it exactly as a screen shows it.';
  await enter(page, '/ops/credentials', CREDENTIAL_REVIEWER_ME, new CredentialStub().handler);
  const person = page.locator('#open-technician');
  await person.fill('abc');
  await expect(person).toHaveAttribute('aria-invalid', 'true');
  await expect(person).toHaveAccessibleDescription(new RegExp(words));
  await person.fill(contractorId(1));
  await expect(person).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(words)).toHaveCount(0);

  await page.goto('about:blank');
  await enter(page, '/ops/dispatch', DISPATCHER_ME, new DispatchStub().handler);
  const request = page.locator('#open-request');
  await request.fill('abc');
  await expect(request).toHaveAccessibleDescription(new RegExp(words));
});

const UNKNOWN = 'nobody@example.test';
const codeField = (page: Page) => page.getByLabel('The code we emailed you');
const appCode = (page: Page) => page.getByLabel('Six-digit code from your authenticator app');

test.describe('signing in by keyboard', () => {
  test('each step puts the person where it goes on: the code field, then the page', async ({
    page,
  }) => {
    const stubs = await stub(page, REVIEWER_ME);
    stubs.handler = new ReviewStub().handler;
    await page.goto('/ops');
    const email = page.getByLabel('Work email');
    await expect(email).toBeVisible();
    // nobody has pressed anything yet, so nobody is moved
    await quiet(page);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await email.focus();
    await page.keyboard.type('staff@example.test');
    await page.keyboard.press('Enter');
    await expect(codeField(page)).toBeFocused();
    await page.keyboard.type('123456');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Operations' })).toBeFocused();
    // the menu is the way back up, the page itself the way on
    await page.keyboard.press('Tab');
    await expect(page.locator('main :focus')).toHaveCount(1);
  });

  test('an address without an account goes the same way, in the same words', async ({ page }) => {
    await stub(page, REVIEWER_ME);
    const after = async (address: string) => {
      await page.goto('/ops');
      await page.getByLabel('Work email').fill(address);
      const { said } = await listen(page);
      await page.keyboard.press('Enter');
      await expect(codeField(page)).toBeFocused();
      await quiet(page);
      return { said: await said(), shown: await page.locator('main').innerText() };
    };
    const known = await after('staff@example.test');
    expect(await after(UNKNOWN)).toEqual(known);
  });

  test('the authenticator: its field, again after a refused code, and then the page', async ({
    page,
  }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, REVIEWER_ME);
    const rs = new ReviewStub();
    rs.reviews = [review(1)];
    stubs.handler = rs.handler;
    stubs.requireSecondFactor = true;
    stubs.totpEnrolled = true;
    await page.goto('/ops/ai-review');
    await signInWithEmailCode(page);
    await expect(appCode(page)).toBeFocused();
    const { said } = await listen(page);
    await page.keyboard.type('000000');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('second-factor-error')).toBeVisible();
    await expect(appCode(page)).toBeFocused();
    // the field says it as it takes the focus, so no alert says it a second time
    await expect(appCode(page)).toHaveAccessibleDescription(/not accepted/);
    await quiet(page);
    expect((await said()).filter((text) => text.includes('not accepted'))).toEqual([]);
    await page.keyboard.type(TOTP_CODE);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'AI review' })).toBeFocused();
  });

  test('setting up an authenticator: each heading in turn', async ({ page }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, REVIEWER_ME);
    stubs.handler = new ReviewStub().handler;
    stubs.requireSecondFactor = true;
    await page.goto('/ops/ai-review');
    await signInWithEmailCode(page);
    await expect(page.getByRole('heading', { name: 'Set up an authenticator app' })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Add Fixora to your authenticator app' }),
    ).toBeFocused();
  });

  test('a person who has moved on while the code was sent is not called back', async ({ page }) => {
    await stub(page, REVIEWER_ME);
    await page.goto('/ops');
    let go: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    await page.route(
      (url) => url.pathname.startsWith('/session'),
      async (route) => {
        if (route.request().method() === 'POST') await held;
        await route.fallback();
      },
    );
    await page.getByLabel('Work email').fill('staff@example.test');
    await page.keyboard.press('Enter');
    const elsewhere = page.getByRole('link', { name: /^Skip to/ });
    await elsewhere.focus();
    go();
    await expect(codeField(page)).toBeVisible();
    await quiet(page);
    await expect(elsewhere).toBeFocused();
  });

  test('a key that is held down sends a code once', async ({ page }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, REVIEWER_ME);
    stubs.handler = new ReviewStub().handler;
    stubs.requireSecondFactor = true;
    stubs.totpEnrolled = true;
    await page.goto('/ops/ai-review');
    const asked = (what: string) =>
      stubs.providerRequests.filter((request) => request.includes(what)).length;
    await page.getByLabel('Work email').fill('staff@example.test');
    await holdKey(page, 'Enter');
    await expect(codeField(page)).toBeFocused();
    const sent = [...stubs.providerRequests];
    expect(new Set(sent).size, 'one email').toBe(sent.length);
    const tries = () => asked('POST /otps/authenticate');
    stubs.codeFails = true;
    const triedBefore = tries();
    await codeField(page).fill('123456');
    await holdKey(page, 'Enter');
    await expect(page.locator('main p.error[role="alert"]').first()).toBeVisible();
    expect(tries(), 'one try of the emailed code').toBe(triedBefore + 1);
    stubs.codeFails = false;
    await codeField(page).fill('123456');
    await page.keyboard.press('Enter');
    await expect(appCode(page)).toBeFocused();
    const before = asked('POST /totps/authenticate');
    await page.keyboard.type('000000');
    await holdKey(page, 'Enter');
    await expect(page.getByTestId('second-factor-error')).toBeVisible();
    expect(asked('POST /totps/authenticate'), 'one try').toBe(before + 1);
  });

  test('no authenticator can be set up: whoever is led there hears it by the focus, others by an alert', async ({
    page,
  }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, REVIEWER_ME);
    stubs.handler = new ReviewStub().handler;
    stubs.requireSecondFactor = true;
    stubs.totpEnabled = false;
    await page.goto('/ops/ai-review');
    await signInWithEmailCode(page);
    const start = page.getByRole('button', { name: 'Set up an authenticator app' });
    const answer = page.getByTestId('second-factor-not-supported');
    await start.focus();
    await page.keyboard.press('Enter');
    await expect(answer).toBeFocused();
    await expect(answer).toHaveAttribute('role', 'group');

    await page.reload();
    await expect(start).toBeVisible();
    const { said } = await listen(page);
    const reads = await holdAll(page, (url) => url.pathname.startsWith('/session'));
    await start.focus();
    await page.keyboard.press('Enter');
    await expect.poll(reads.asked).toBeGreaterThan(0);
    const elsewhere = page.getByRole('link', { name: /^Skip to/ });
    await elsewhere.focus();
    await reads.letGo();
    await expect(answer).toHaveAttribute('role', 'alert');
    await expect(elsewhere).toBeFocused();
    expect((await said()).filter((text) => text.includes('not available yet'))).toHaveLength(1);
  });

  test('no screen of it speaks of a placeholder that is not for release', async ({ page }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, REVIEWER_ME);
    stubs.handler = new ReviewStub().handler;
    stubs.requireSecondFactor = true;
    await page.goto('/ops/ai-review');
    await signInWithEmailCode(page);
    await expect(page.getByTestId('second-factor-support')).toContainText(
      'Who to contact: the Fixora administrator of your team. (Placeholder)',
    );
    await expect(page.getByText(/not for release/i)).toHaveCount(0);

    await page.goto('about:blank');
    await stub(page, FORBIDDEN_ME);
    await page.goto('/ops');
    await signInWithEmailCode(page);
    await expect(page.getByText('You do not have access')).toBeVisible();
    await expect(page.getByText(/the Fixora administrator of your team/)).toContainText(
      '(Placeholder)',
    );
    await expect(page.getByText(/not for release/i)).toHaveCount(0);
  });
});
