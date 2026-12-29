import { type Locator, type Page, expect } from '@playwright/test';

import {
  AUDIT_ME,
  AUDIT_READER_ME,
  AuditStub,
  BARE_ROW,
  NO_AUDIT_ME,
  OTHER_ADMIN,
  POLICY_ROW,
  ROLE_ROW,
  SECRET_REASON,
  SECRET_SUMMARY,
  SUBJECT,
  SYSTEM_ROW,
} from '../audit-stub';
import {
  type MeAnswer,
  type Stubs,
  axe,
  expectConsoleErrors,
  expectPickerFocus,
  signInWithEmailCode,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';

/**
 * The audit history in a real browser (FIX-MGMT-013 D-9): the entries come from the server only,
 * newest first, page by page, filtered by area, by the account that acted and by time; each entry
 * links to where its record is managed; the reason and summaries are shown only after a per-entry
 * reveal with a reason, a power action whose refusal is answered with the sign-in in place; the
 * revealed text is kept nowhere; the gates. The API is a stateful, real-shaped stub that checks the
 * bearer, that no key is sent and the closed query and body; each test asserts what the server
 * received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, as: AuditStub, me: MeAnswer = AUDIT_ME): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = as.handler;
  await page.goto('/manage/audit');
  await signInWithEmailCode(page);
  return stubs;
}

const entries = (page: Page): Locator => page.getByTestId('audit-list').locator('[data-audit]');
const entry = (page: Page, id: string): Locator => page.locator(`[data-audit="${id}"]`);
const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const lists = (as: AuditStub) => as.requestsTo(/^GET \/api\/v1\/manage\/audit$/);
const reveals = (as: AuditStub) => as.requestsTo(/^POST \/api\/v1\/manage\/audit\/.+\/reveal$/);

async function review(page: Page, id: string, reason: string): Promise<Locator> {
  await openPanel(page, id);
  await page.locator(`#${id}-reason`).fill(reason);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

async function confirm(page: Page, id: string): Promise<void> {
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

async function storedText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dump = (storage: Storage): string =>
      Array.from({ length: storage.length }, (_, i) => {
        const key = storage.key(i) ?? '';
        return `${key}=${storage.getItem(key) ?? ''}`;
      }).join('\n');
    return `${dump(window.localStorage)}\n${dump(window.sessionStorage)}`;
  });
}

test.describe('the audit history (FIX-MGMT-013)', () => {
  test('on a phone, the history asked for is on the screen, and an empty one says what to do', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    const as = new AuditStub();
    await enter(page, as);
    await expect(entries(page).first()).toBeVisible();
    await page.getByLabel('Area').selectOption({ label: 'Markets' });
    await page.getByRole('button', { name: 'Show the history' }).click();
    await expect(entries(page)).toHaveCount(1);
    await expect(entries(page).first()).toBeInViewport();
    await expect(page.getByRole('heading', { name: 'Entries' })).toBeFocused();
    as.rows.splice(0);
    await page.getByLabel('Area').selectOption({ label: 'Trades' });
    await page.getByRole('button', { name: 'Show the history' }).click();
    await expect(page.getByTestId('no-entries')).toContainText('Change or clear the filter above.');
    await expect(page.getByTestId('no-entries')).toBeInViewport();
    // the form sent with nothing in it filters nothing, so there is no filter to change
    await page.getByLabel('Area').selectOption('');
    await page.getByRole('button', { name: 'Show the history' }).click();
    await expect(page.getByTestId('no-entries')).toHaveText(/No entry matches\.\s*$/);
    await axe(page);
  });

  test('every keyboard stop inside a date and time field shows the focus, the calendar button included', async ({
    page,
  }) => {
    await enter(page, new AuditStub());
    await expectPickerFocus(page.locator('#filter-from'));
    await expectPickerFocus(page.locator('#filter-before'));
  });

  test('lists the server entries newest first, page by page, with links and no free text; axe', async ({
    page,
  }) => {
    const as = new AuditStub();
    as.pageSize = 4;
    await enter(page, as);
    await expect(page.getByRole('heading', { level: 1, name: 'Audit history' })).toBeVisible();
    await openAll(page);
    await expect(page.getByTestId('audit-rules')).toBeVisible();
    await expect(entries(page)).toHaveCount(4);
    expect(
      await entries(page).evaluateAll((items) => items.map((i) => i.getAttribute('data-audit'))),
    ).toEqual([ROLE_ROW, POLICY_ROW, BARE_ROW, SYSTEM_ROW]);
    const role = entry(page, ROLE_ROW);
    await expect(role).toContainText('identity.user.suspend');
    await expect(role).toContainText('a reason, the state before, the state after');
    await expect(role.getByRole('link', { name: /^Account 11111111/ })).toHaveAttribute(
      'href',
      `/manage/access/${OTHER_ADMIN}`,
    );
    await expect(role.getByRole('link', { name: 'open where it is managed' })).toHaveAttribute(
      'href',
      `/manage/access/${SUBJECT}`,
    );
    await expect(
      entry(page, POLICY_ROW).getByRole('link', { name: 'open where it is managed' }),
    ).toHaveAttribute('href', '/manage/policies');
    await expect(entry(page, BARE_ROW)).toContainText('no reason and no summary');
    await expect(entry(page, SYSTEM_ROW)).toContainText('system');
    await expect(page.getByTestId(`withheld-${SYSTEM_ROW}`)).toContainText('resource_id');
    await expect(page.getByText(SECRET_REASON)).toHaveCount(0);
    await expect(page.getByText(SECRET_SUMMARY)).toHaveCount(0);
    await axe(page);

    await page.getByRole('button', { name: 'Show older entries' }).click();
    await expect(entries(page)).toHaveCount(8);
    await page.getByRole('button', { name: 'Show older entries' }).click();
    await expect(entries(page)).toHaveCount(10);
    await expect(page.getByRole('button', { name: 'Show older entries' })).toHaveCount(0);
    expect(lists(as).map((r) => r.key)).toEqual([undefined, undefined, undefined]);
    expect(as.written.filter((w) => w.action === 'audit-event.list')).toHaveLength(3);
    expect(as.violations).toEqual([]);
  });

  test('filters by area, by the account that acted and by time; a bad filter is never sent', async ({
    page,
  }) => {
    const as = new AuditStub();
    await enter(page, as);
    await expect(entries(page)).toHaveCount(10);

    await page.getByLabel('Area').selectOption('policy_version');
    await page.getByRole('button', { name: 'Show the history' }).click();
    await expect(entries(page)).toHaveCount(1);
    await expect(entry(page, POLICY_ROW)).toBeVisible();

    await page.getByLabel('Area').selectOption('');
    await page.getByLabel('Changed by (account identifier)').fill('someone@example.test');
    await expect(page.getByRole('button', { name: 'Show the history' })).toBeDisabled();
    await expect(page.locator('#filter-actorId-problem')).toBeVisible();
    await page.getByLabel('Changed by (account identifier)').fill(OTHER_ADMIN.toUpperCase());
    await page.getByRole('button', { name: 'Show the history' }).click();
    await expect(entries(page)).toHaveCount(2);

    await page.getByLabel('Changed by (account identifier)').fill('');
    await page.getByLabel('From (your local time)').fill('2026-12-02T10:00');
    await page.getByLabel('Before (your local time)').fill('2026-12-01T10:00');
    await expect(page.locator('#filter-beforeLocal-problem')).toContainText('later than the start');
    await expect(page.getByRole('button', { name: 'Show the history' })).toBeDisabled();
    await page.getByLabel('From (your local time)').fill('2000-01-01T00:00');
    await page.getByLabel('Before (your local time)').fill('2100-01-01T00:00');
    await page.getByRole('button', { name: 'Show the history' }).click();
    await expect(entries(page)).toHaveCount(10);

    await page.getByRole('button', { name: 'Clear the filter' }).click();
    await expect(entries(page)).toHaveCount(10);
    expect(as.queries.map((q) => Object.keys(q).sort())).toEqual([
      [],
      ['resource_type'],
      ['actor_id'],
      ['occurred_before', 'occurred_from'],
      [],
    ]);
    expect(as.queries[1]).toEqual({ resource_type: 'policy_version' });
    // the identifier is sent as typed but lower-cased; the window as instants
    expect(as.queries[2]).toEqual({ actor_id: OTHER_ADMIN });
    expect(Number.isFinite(Date.parse(as.queries[3]?.occurred_from ?? ''))).toBe(true);
    expect(as.queries[3]?.occurred_from).toMatch(/Z$/);
    expect(lists(as)).toHaveLength(5);
    expect(as.requests.some((r) => JSON.stringify(r).includes('someone@example'))).toBe(false);
    expect(as.violations).toEqual([]);
  });

  test('the reveal is a power action with a reason; the text is shown once, recorded without it, and kept nowhere', async ({
    page,
  }) => {
    const as = new AuditStub();
    await enter(page, as);
    await expect(entries(page)).toHaveCount(10);
    await expect(panel(page, `reveal-${BARE_ROW}`)).toHaveCount(0);
    const id = `reveal-${ROLE_ROW}`;
    const statement = await review(page, id, 'Complaint review');
    await expect(statement).toContainText('recorded with your name and the reason');
    await expect(statement).toContainText('sign-in from the last 15 minutes');
    await confirm(page, id);
    const shown = entry(page, ROLE_ROW).getByTestId('revealed');
    await expect(shown.getByRole('heading', { name: 'What this entry recorded' })).toBeFocused();
    await expect(shown).not.toHaveAttribute('role', 'status');
    await expect(shown).toContainText(SECRET_REASON);
    await expect(shown).toContainText(SECRET_SUMMARY);
    await expect(shown).toContainText('SUSPENDED');
    expect(reveals(as).map((r) => [r.path, r.key, r.body])).toEqual([
      [`/api/v1/manage/audit/${ROLE_ROW}/reveal`, undefined, { reason: 'Complaint review' }],
    ]);
    const recorded = as.written.filter((w) => w.action === 'audit-event.reveal');
    expect(recorded).toEqual([
      {
        action: 'audit-event.reveal',
        reason: 'Complaint review',
        after: { revealed: ['reason', 'before_summary', 'after_summary'] },
      },
    ]);
    expect(await storedText(page)).not.toContain(SECRET_SUMMARY);
    expect(await storedText(page)).not.toContain('Complaint review');
    await axe(page);

    await shown.getByRole('button', { name: 'Hide what was revealed' }).click();
    await expect(page.getByText(SECRET_REASON)).toHaveCount(0);
    await expect(panel(page, id)).toBeVisible();
    await expect(page.locator(`#${id}-reason`)).toHaveValue('');

    // the reveal's own entry is listed under "Audit reveals", naming the entry and not its text
    await page.getByLabel('Area').selectOption('audit_event');
    await page.getByRole('button', { name: 'Show the history' }).click();
    await expect(entries(page)).toHaveCount(1);
    await expect(entries(page).first()).toContainText('audit-event.reveal');
    await expect(entries(page).first()).toContainText('a reason, the state after');
    await expect(page.getByText(SECRET_REASON)).toHaveCount(0);
    expect(as.violations).toEqual([]);
  });

  test('a reveal without a recent sign-in opens the sign-in in place, keeps the reason, and is sent again after', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const as = new AuditStub();
    as.recentSignIn = false;
    await enter(page, as);
    const id = `reveal-${POLICY_ROW}`;
    await review(page, id, 'Policy check');
    await confirm(page, id);
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(reveals(as)).toHaveLength(1);
    as.recentSignIn = true;
    await signInWithEmailCode(page);
    await expect(entries(page).first()).toBeVisible();
    await expect(page.locator(`#${id}-reason`)).toHaveValue('Policy check');
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await confirm(page, id);
    await expect(entry(page, POLICY_ROW).getByTestId('revealed')).toContainText('Quarterly review');
    expect(reveals(as).map((r) => r.body)).toEqual([
      { reason: 'Policy check' },
      { reason: 'Policy check' },
    ]);
    expect(as.violations).toEqual([]);
  });

  test('offline: no reveal is offered; back online it is', async ({ page, context }) => {
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const as = new AuditStub();
    await enter(page, as);
    await expect(panel(page, `reveal-${ROLE_ROW}`)).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.locator('[data-action]')).toHaveCount(0);
    await context.setOffline(false);
    await expect(panel(page, `reveal-${ROLE_ROW}`)).toBeVisible();
  });

  test('gates: a reader without the reveal key sees entries and no reveal; a person without audit-event.read sees the refusal and no read is sent', async ({
    page,
  }) => {
    const as = new AuditStub();
    as.permissions = ['policy-version.read', 'audit-event.read'];
    await enter(page, as, AUDIT_READER_ME);
    await expect(entries(page)).toHaveCount(10);
    await expect(page.locator('[data-action]')).toHaveCount(0);
    expect(reveals(as)).toEqual([]);

    const other = new AuditStub();
    await enter(page, other, NO_AUDIT_ME);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Audit history' })).toHaveCount(0);
    expect(other.requests).toEqual([]);
  });
});
