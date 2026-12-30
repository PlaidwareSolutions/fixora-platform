import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectAccessible } from '../baseline-checks';
import { CASE_AGENT_ME, CASE_ID, CaseStub, OTHER_ID, ADMIN_ID, AGENT_ID } from '../case-stub';
import { expectConsoleErrors, holdReads, signInWithEmailCode, stub, test } from '../fixtures';

/**
 * The case workspace in a real browser (FIX-OPSW-010 D-1 to D-7): the case as the server answered,
 * each command stated, confirmed and sent at the version read with a key, the case read again after
 * every answer, a lost race read again, the note draft kept through a refusal, and offline. The API
 * is a stateful, real-shaped stub that checks the bearer, the `Idempotency-Key` and the closed body
 * fields; each test asserts what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const REF = CASE_ID.slice(0, 8);

async function enter(page: Page, cs: CaseStub): Promise<void> {
  const stubs = await stub(page, CASE_AGENT_ME);
  stubs.handler = cs.handler;
  await page.goto(`/ops/cases/${CASE_ID}`);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('case-state')).toBeVisible();
}

const caseReads = (cs: CaseStub): number =>
  cs.requestsTo(new RegExp(`^GET /api/v1/manage/ops/cases/${CASE_ID}$`)).length;
const posts = (cs: CaseStub) => cs.requests.filter((r) => r.method === 'POST');
const panel = (page: Page, action: string) => page.locator(`[data-action="${action}"]`);

async function confirm(page: Page, action: string, title: string): Promise<void> {
  await panel(page, action).getByRole('button', { name: 'Review and confirm' }).click();
  await panel(page, action)
    .getByRole('button', { name: `Confirm: ${title}` })
    .click();
}

async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

test('a case is taken, escalated, noted, resolved and closed, each confirmed by the server', async ({
  page,
}) => {
  const cs = new CaseStub();
  await enter(page, cs);
  await expect(page.getByTestId('case-state')).toHaveText('Open');
  await expect(page.getByTestId('case-assignee')).toHaveText('Nobody');
  await expect(panel(page, 'resolve')).toHaveCount(0);
  await expect(panel(page, 'close')).toHaveCount(0);
  await axe(page);

  // take: stated, nothing sent until confirmed
  await panel(page, 'take').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('take-statement')).toHaveText(
    `Assign case ${REF} to you. If another person holds it, it moves to you.`,
  );
  expect(posts(cs)).toHaveLength(0);
  let reads = caseReads(cs);
  await panel(page, 'take').getByRole('button', { name: 'Confirm: Take the case' }).click();
  await expect(page.getByTestId('done')).toHaveText(
    `Case ${REF} is assigned to you. The case is now assigned.`,
  );
  await expect.poll(() => caseReads(cs)).toBeGreaterThan(reads);
  await expect(page.getByTestId('case-assignee')).toHaveText(`${AGENT_ID.slice(0, 8)} (you)`);
  await expect(panel(page, 'take')).toHaveCount(0);

  // escalate with a reason from the approved list
  await panel(page, 'escalate').getByLabel('Reason').selectOption('CUSTOMER_COMPLAINT');
  await confirm(page, 'escalate', 'Escalate');
  await expect(page.getByTestId('case-state')).toHaveText('Escalated');
  await expect(page.locator('[data-section="escalations"]')).toContainText(
    'Customer complaint, by',
  );
  // the code itself is one step away, for support
  await page.getByTestId('case-support').locator('summary').click();
  await expect(page.getByTestId('case-support')).toContainText('CUSTOMER_COMPLAINT');

  // a note, shown as text after the server has it; the draft is then empty
  await panel(page, 'note').getByLabel('Note (staff only)').fill('Called <b>them</b> back.');
  await confirm(page, 'note', 'Add an internal note');
  await expect(page.getByTestId('notes')).toContainText('Called <b>them</b> back.');
  await expect(panel(page, 'note').getByLabel('Note (staff only)')).toHaveValue('');

  reads = caseReads(cs);
  await confirm(page, 'resolve', 'Resolve');
  await expect(page.getByTestId('case-state')).toHaveText('Resolved');
  await expect.poll(() => caseReads(cs)).toBeGreaterThan(reads);
  await expect(panel(page, 'escalate')).toHaveCount(0);
  await confirm(page, 'close', 'Close');
  await expect(page.getByTestId('case-state')).toHaveText('Closed');
  await expect(page.locator('[data-section="case-actions"]')).toContainText(
    'No action is open to you',
  );

  const sent = posts(cs).map((r) => [r.path.split('/').at(-1), r.body]);
  expect(sent).toEqual([
    ['assignment', { assignee_user_id: AGENT_ID, expected_version: 1 }],
    ['escalations', { reason_code: 'CUSTOMER_COMPLAINT', expected_version: 2 }],
    ['notes', { body_text: 'Called <b>them</b> back.', expected_version: 3 }],
    ['resolution', { expected_version: 4 }],
    ['closure', { expected_version: 5 }],
  ]);
  expect(new Set(posts(cs).map((r) => r.key)).size).toBe(5);
  expect(cs.violations).toEqual([]);
});

test('assigning to another staff member picks from the server’s staff list', async ({ page }) => {
  const cs = new CaseStub();
  cs.state = 'ASSIGNED';
  cs.assignments = [
    {
      id: '00000990-0000-4000-8000-000000000000',
      assignee_user_id: OTHER_ID,
      assigned_by_user_id: OTHER_ID,
      assigned_at: '2026-12-01T09:05:00.000Z',
      ended_at: null,
    },
  ];
  await enter(page, cs);
  const select = panel(page, 'assign').getByLabel('Staff member', { exact: true });
  // the current holder is not offered
  await expect(select.locator('option')).toHaveText([
    'Choose a staff member',
    `${AGENT_ID.slice(0, 8)} (you): Ops agent`,
    `${ADMIN_ID.slice(0, 8)}: Platform admin`,
  ]);
  await expect(
    panel(page, 'assign').getByRole('button', { name: 'Review and confirm' }),
  ).toBeDisabled();
  await select.selectOption(ADMIN_ID);
  await confirm(page, 'assign', 'Assign to a staff member');
  await expect(page.getByTestId('case-assignee')).toHaveText(ADMIN_ID.slice(0, 8));
  expect(posts(cs).map((r) => r.body)).toEqual([
    { assignee_user_id: ADMIN_ID, expected_version: 1 },
  ]);
  expect(cs.requestsTo(/^GET \/api\/v1\/manage\/users$/).map((r) => r.query.role_key)).toEqual(
    expect.arrayContaining(['ops_agent', 'platform_admin']),
  );
  await axe(page);
  expect(cs.violations).toEqual([]);
});

test('a version conflict whose new read fails: the page does not say that it was read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  await enter(page, cs);
  cs.changedByOtherFirst = true;
  await panel(page, 'escalate').getByLabel('Reason').selectOption('SAFETY_CONCERN');
  cs.failNext = {
    match: /^\/api\/v1\/manage\/ops\/cases\/[0-9a-f-]{36}$/,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await confirm(page, 'escalate', 'Escalate');
  const said = page.locator('[data-refusal="conflict"]');
  await expect(said).toContainText('could not be read again just now');
  await expect(said).not.toContainText('was read again');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(said).toContainText('was read again');
});

test('a lost race reads the case again and shows its current state; nothing is resent', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  await enter(page, cs);
  cs.changedByOtherFirst = true;
  const reads = caseReads(cs);
  await panel(page, 'escalate').getByLabel('Reason').selectOption('SAFETY_CONCERN');
  await confirm(page, 'escalate', 'Escalate');
  await expect(page.locator('[data-refusal="conflict"]')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('SERVER PROSE');
  await expect.poll(() => caseReads(cs)).toBeGreaterThan(reads);
  await expect(page.getByTestId('notes')).toContainText('Written by someone else first.');
  await expect(page.getByTestId('case-state')).toHaveText('Open');
  expect(posts(cs)).toHaveLength(1);

  // confirmed again, it carries the version read since
  await confirm(page, 'escalate', 'Escalate');
  await expect(page.getByTestId('case-state')).toHaveText('Escalated');
  expect(posts(cs).at(-1)?.body).toEqual({ reason_code: 'SAFETY_CONCERN', expected_version: 2 });
  expect(cs.violations).toEqual([]);
});

test('after a note the person is still at the form, by mouse and by keyboard, and each answer is heard once', async ({
  page,
}) => {
  const cs = new CaseStub();
  await page.setViewportSize({ width: 1280, height: 500 });
  await enter(page, cs);
  const note = panel(page, 'note');
  const done = page.getByTestId('done');
  const write = async (text: string): Promise<void> => {
    await note.getByLabel('Note (staff only)').fill(text);
    await note.getByRole('button', { name: 'Review and confirm' }).click();
  };
  const near = async (before: number): Promise<void> => {
    await expect(note.getByLabel('Note (staff only)')).toHaveValue('');
    // its button is off again, as the field is empty: the focus is on the heading of the form
    await expect(note.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
    await expect(note.getByRole('heading', { name: 'Add an internal note' })).toBeFocused();
    await expect(note.getByLabel('Note (staff only)')).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before - 100);
    // the status says the answer, as the focus did not
    await expect(done).toHaveRole('status');
    await expect(done.locator('span:not([aria-hidden])')).toHaveCount(1);
  };
  const scrolled = () => page.evaluate(() => window.scrollY);
  await write('By mouse.');
  const before = await scrolled();
  expect(before).toBeGreaterThan(200);
  await note.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.getByTestId('notes')).toContainText('By mouse.');
  await near(before);
  await page.keyboard.press('Tab');
  await expect(note.getByLabel('Note (staff only)')).toBeFocused();

  // the same words again are another answer: they are kept back and given again
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => {
      seen.push(String(document.querySelector('[data-testid="done"] > *')?.ariaHidden));
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-hidden'],
    });
  });
  const words = await done.innerText();
  await write('By keyboard.');
  const second = await scrolled();
  await note.getByRole('button', { name: /^Confirm: / }).press('Enter');
  await expect(page.getByTestId('notes')).toContainText('By keyboard.');
  await near(second);
  await expect(done).toHaveText(words);
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen).toContain('true');
  expect(seen.at(-1)).toBe('null');
});

test('a person who moved on while a note was being sent stays where they are', async ({ page }) => {
  const cs = new CaseStub();
  await page.setViewportSize({ width: 1280, height: 500 });
  await enter(page, cs);
  const note = panel(page, 'note');
  const send = async (text: string): Promise<() => void> => {
    await note.getByLabel('Note (staff only)').fill(text);
    await note.getByRole('button', { name: 'Review and confirm' }).click();
    const letGo = await holdReads(page, '/notes', 'POST');
    await note.getByRole('button', { name: /^Confirm: / }).click();
    await expect(note.getByText('Sending.')).toBeVisible();
    return letGo;
  };
  const stays = async (place: Locator, before: number, text: string): Promise<void> => {
    await expect(page.getByTestId('notes')).toContainText(text);
    // the page is read: the message has decided, and left the person alone
    await expect(page.getByTestId('done').locator('span:not([aria-hidden])')).toHaveCount(1);
    await expect(place).toBeFocused();
    await expect(page.getByTestId('done')).toHaveRole('status');
    expect(Math.abs((await scrolled()) - before)).toBeLessThan(200);
  };
  const scrolled = () => page.evaluate(() => window.scrollY);

  // to a field of another form
  const reason = panel(page, 'escalate').getByLabel('Reason');
  let letGo = await send('While I choose a reason.');
  await reason.focus();
  await reason.selectOption('SAFETY_CONCERN');
  let before = await scrolled();
  expect(before).toBeGreaterThan(200);
  letGo();
  await stays(reason, before, 'While I choose a reason.');
  await expect(reason).toHaveValue('SAFETY_CONCERN');

  // to the button of another form, which the read switches off for a moment
  const other = panel(page, 'escalate').getByRole('button', { name: 'Review and confirm' });
  letGo = await send('While I am at a button.');
  await other.focus();
  before = await scrolled();
  letGo();
  await stays(other, before, 'While I am at a button.');

  // to a question of another form: it is asked again at the new version, so its button is the place
  letGo = await send('While I am asked.');
  await other.press('Enter');
  await panel(page, 'escalate')
    .getByRole('button', { name: /^Confirm: / })
    .focus();
  before = await scrolled();
  letGo();
  await stays(other, before, 'While I am asked.');
});

test('a person who is typing while the case is rebuilt goes on typing at the same place', async ({
  page,
}) => {
  const cs = new CaseStub();
  await page.setViewportSize({ width: 1280, height: 500 });
  await enter(page, cs);
  const field = panel(page, 'note').getByLabel('Note (staff only)');
  await panel(page, 'escalate').getByLabel('Reason').selectOption('SAFETY_CONCERN');
  await panel(page, 'escalate').getByRole('button', { name: 'Review and confirm' }).click();
  const letGo = await holdReads(page, '/escalations', 'POST');
  await panel(page, 'escalate')
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await field.fill('Called the , no answer.');
  await field.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(11, 11);
    Object.assign(window, { was: el });
  });
  const top = () => field.evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  await page.keyboard.type('comp', { delay: 20 });
  const typing = page.keyboard.type('any that owns the van', { delay: 60 });
  letGo();
  await typing;
  await expect(page.getByTestId('case-state')).toHaveText('Escalated');
  await expect(field).toBeFocused();
  // the field is another element now, and nobody noticed
  expect(await field.evaluate((el) => el !== (window as unknown as { was: Element }).was)).toBe(
    true,
  );
  await expect(field).toHaveValue('Called the company that owns the van, no answer.');
  await expect(page.getByTestId('done')).toHaveRole('status');
  // at the same height in the window, also where the page above it got longer
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
});

test('a refused note keeps its draft; a resend after the fix is accepted once', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  await enter(page, cs);
  const field = panel(page, 'note').getByLabel('Note (staff only)');
  await field.fill('   ');
  await expect(
    panel(page, 'note').getByRole('button', { name: 'Review and confirm' }),
  ).toBeDisabled();
  await field.fill('Draft that must survive.');
  cs.failNext = {
    match: /\/notes$/,
    answer: {
      status: 422,
      body: {
        error: {
          code: 'OPERATIONS_WRITE_REJECTED',
          message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
          retryable: false,
          details: {},
        },
      },
    },
  };
  await confirm(page, 'note', 'Add an internal note');
  await expect(page.locator('[data-refusal="write_rejected"]')).toBeVisible();
  await expect(field).toHaveValue('Draft that must survive.');
  await confirm(page, 'note', 'Add an internal note');
  await expect(page.getByTestId('notes')).toContainText('Draft that must survive.');
  await expect(field).toHaveValue('');
  expect(cs.notes).toHaveLength(1);
  expect(cs.violations).toEqual([]);
});

test('offline switches every action off until the case is read again', async ({
  page,
  context,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  await enter(page, cs);
  const take = panel(page, 'take').getByRole('button', { name: 'Review and confirm' });
  await expect(take).toBeEnabled();
  await panel(page, 'note').getByLabel('Note (staff only)').fill('Typed before going offline.');
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  for (const action of ['take', 'escalate', 'note']) {
    await expect(
      panel(page, action).getByRole('button', { name: 'Review and confirm' }),
    ).toBeDisabled();
  }
  const reads = caseReads(cs);
  await context.setOffline(false);
  await expect(page.getByTestId('offline')).toHaveCount(0);
  await expect.poll(() => caseReads(cs)).toBeGreaterThan(reads);
  await expect(take).toBeEnabled();
  await expect(panel(page, 'note').getByLabel('Note (staff only)')).toHaveValue(
    'Typed before going offline.',
  );
  expect(posts(cs)).toHaveLength(0);
});

test('a queue row links to its case workspace', async ({ page }) => {
  const cs = new CaseStub();
  const stubs = await stub(page, CASE_AGENT_ME);
  stubs.handler = (request) => {
    if (request.path === '/api/v1/manage/ops/queues/00000700-0000-4000-8000-000000000000/cases') {
      return {
        status: 200,
        body: {
          data: {
            queue: { id: '00000700-0000-4000-8000-000000000000', queue_key: 'DISPATCH' },
            cases: [
              {
                id: CASE_ID,
                case_kind: 'DISPATCH',
                subject_type: 'SERVICE_REQUEST',
                subject_id: '00000301-0000-4000-8000-000000000000',
                ops_queue_id: '00000700-0000-4000-8000-000000000000',
                state: 'OPEN',
                state_changed_at: '2026-12-01T09:00:00.000Z',
                opened_at: '2026-12-01T09:00:00.000Z',
                version: 1,
              },
            ],
            has_more: false,
          },
          meta: {},
        },
      };
    }
    return cs.handler(request);
  };
  await page.goto('/ops/queues/00000700-0000-4000-8000-000000000000');
  await signInWithEmailCode(page);
  await page.getByRole('link', { name: REF }).click();
  await expect(page).toHaveURL(new RegExp(`/ops/cases/${CASE_ID}$`));
  await expect(page.getByTestId('case-state')).toHaveText('Open');
  await expect(page.getByRole('link', { name: 'Back to the queue' })).toHaveAttribute(
    'href',
    '/ops/queues/00000700-0000-4000-8000-000000000000',
  );
});

test('a case about an incident says so under its title until it is resolved (G-OPS-004-10)', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.caseKind = 'SAFETY';
  cs.subjectType = 'INCIDENT';
  await enter(page, cs);
  await expect(page.getByTestId('urgent-mark')).toHaveText('Urgent: incident');
  await expect(page.getByTestId('incident-no-access')).toContainText('no message is sent.');
  // the form and the mark the sentence names are on the same page
  await expect(page.getByRole('heading', { name: 'Assign to a staff member' })).toBeVisible();
  await expect(page.locator('#assign-staff option', { hasText: 'Platform admin' })).not.toHaveCount(
    0,
  );
  await expectAccessible(page, 'a case about an incident');
  cs.state = 'RESOLVED';
  await page.reload();
  await expect(page.getByTestId('case-state')).toHaveText('Resolved');
  await expect(page.getByTestId('urgent-mark')).toHaveCount(0);
  await expect(page.getByTestId('incident-no-access')).toHaveCount(0);
});

test('a confirmation started before a re-read that changed the case is dropped, never sent (review M-1)', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.state = 'ASSIGNED';
  cs.assignments = [
    {
      id: '00000990-0000-4000-8000-000000000000',
      assignee_user_id: OTHER_ID,
      assigned_by_user_id: OTHER_ID,
      assigned_at: '2026-12-01T09:05:00.000Z',
      ended_at: null,
    },
  ];
  await enter(page, cs);
  await panel(page, 'resolve').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('resolve-statement')).toBeVisible();
  // someone hands the case to another person while the statement is shown
  const held = cs.current();
  if (held !== undefined) held.ended_at = '2026-12-01T09:20:00.000Z';
  cs.assignments.push({
    id: '00000991-0000-4000-8000-000000000000',
    assignee_user_id: ADMIN_ID,
    assigned_by_user_id: OTHER_ID,
    assigned_at: '2026-12-01T09:20:00.000Z',
    ended_at: null,
  });
  cs.version += 1;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('case-assignee')).toHaveText(ADMIN_ID.slice(0, 8));
  await expect(page.getByTestId('resolve-statement')).toHaveCount(0);
  await expect(
    panel(page, 'resolve').getByRole('button', { name: /^Confirm: Resolve/ }),
  ).toHaveCount(0);
  expect(posts(cs)).toHaveLength(0);
  expect(cs.violations).toEqual([]);
});

test('the case shows the server’s measure of its age and reads it again with the case (FIX-OPSW-013)', async ({
  page,
}) => {
  const cs = new CaseStub();
  await enter(page, cs);
  const age = page.locator('[data-section="case-age"]');
  await expect(age.getByTestId('case-age')).toHaveText('3 hours');
  await expect(age.getByTestId('case-age-measured')).toHaveText('Dec 1, 2026, 6:30 AM CST');
  // age only: no control and no mark of lateness on the case or its age (OD-W8-05 B); the
  // escalation reasons are the only place the words may appear
  await expect(age.locator('button, a, form, input')).toHaveCount(0);
  for (const part of [age, page.locator('[data-section="case"]')]) {
    await expect(part.getByText(/at risk|overdue|\bSLA\b/i)).toHaveCount(0);
  }
  // the server's next measure is shown after the case is read again; the browser's clock is not used
  cs.ageSeconds = 259_200;
  cs.measuredAt = '2026-12-04T09:00:00.000Z';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(age.getByTestId('case-age')).toHaveText('3 days');
  await expect(age.getByTestId('case-age-measured')).toHaveText('Dec 4, 2026, 3:00 AM CST');
  expect(cs.violations).toEqual([]);
});

test('a note whose answer cannot be read is not called refused; sent again after a Refresh it is added once', async ({
  page,
}) => {
  const cs = new CaseStub();
  const answer = cs.handler;
  let lose = true;
  // the server writes the note, and its answer arrives without its content
  cs.handler = (request) => {
    const given = answer(request);
    if (request.method !== 'POST' || !lose) return given;
    lose = false;
    return { status: 200, body: {} };
  };
  await enter(page, cs);
  const field = panel(page, 'note').getByLabel('Note (staff only)');
  await field.fill('Written once.');
  await confirm(page, 'note', 'Add an internal note');
  const notice = page.locator('[data-refusal="unconfirmed"]');
  await expect(notice).toContainText('its result is not known');
  await expect(notice).not.toContainText('refused');
  await expect(notice.getByTestId('support-reference')).toBeVisible();
  await expect(field).toHaveValue('Written once.');
  await expect(notice).toContainText('read the record again first');
  await axe(page);

  // read again, the case shows the note and has another version; the note is confirmed all the same
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('notes')).toContainText('Written once.');
  await confirm(page, 'note', 'Add an internal note');
  await expect(page.getByText('nothing was applied twice')).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(posts(cs)).toHaveLength(2);
  expect(new Set(posts(cs).map((r) => r.key)).size).toBe(1);
  expect(cs.notes).toHaveLength(1);
  expect(cs.violations).toEqual([]);
});

test('a note that never arrived is refused after the case moved on, and can then be sent afresh', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const cs = new CaseStub();
  const answer = cs.handler;
  let lose = true;
  cs.handler = (request) => {
    if (request.method !== 'POST' || !lose) return answer(request);
    // nothing of it reaches the case, which somebody else changes meanwhile
    lose = false;
    cs.version += 1;
    return { status: 200, body: {} };
  };
  await enter(page, cs);
  await panel(page, 'note').getByLabel('Note (staff only)').fill('Sent afresh.');
  await confirm(page, 'note', 'Add an internal note');
  await expect(page.locator('[data-refusal="unconfirmed"]')).toBeVisible();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await confirm(page, 'note', 'Add an internal note');
  await expect(page.locator('[data-refusal="conflict"]')).toBeVisible();
  expect(cs.notes).toHaveLength(0);
  await confirm(page, 'note', 'Add an internal note');
  await expect(page.getByTestId('notes')).toContainText('Sent afresh.');
  expect(cs.notes).toHaveLength(1);
});
