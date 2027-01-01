import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_ADDRESS,
  WEB_ORIGIN,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  expirePrincipal,
  mintPrincipal,
  renewPrincipal,
  scriptSafety,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-004 against the real API composition (the real `Authorizer`, PostgreSQL, the governed
 * placeholder question set, and a scripted safety port that answers "no active policy" unless a
 * test scripts another outcome). Every question and sentence on the screens is the server's.
 */
const ANSWER = 'zq-private-answer-7731';

test.beforeAll(async () => {
  await ensureFixtureZone();
});
test.afterEach(async () => {
  await scriptSafety('unresolved');
});

async function setup(signInAs: (profile: 'homeowner') => Promise<TestPrincipal>) {
  const principal = await signInAs('homeowner');
  const householdId = await createHouseholdFor(principal);
  const propertyId = await createPropertyFor(principal, householdId);
  return { principal, householdId, propertyId };
}

/** The server's draft prompts, by words only they hold. */
const PROBLEM = /What is the problem\?/;
const SAFETY = [/If there is danger right now/, /Your answers here are saved with your case/];

async function startCase(page: Page): Promise<void> {
  await page.goto('/diagnose');
  await expect(page.getByRole('heading', { name: 'Start a diagnosis' })).toBeVisible();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(/\/diagnose\/intake\?case=[0-9a-f-]{36}$/);
}

/** Answers the first (intake) step and moves to the safety step. */
async function answerIntake(page: Page): Promise<void> {
  await page.getByLabel(PROBLEM).fill(ANSWER);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeFocused();
}

async function answerSafety(page: Page): Promise<void> {
  for (const n of SAFETY) {
    await page.getByRole('group', { name: n }).getByLabel('Yes').check();
  }
}

test('AC-01, AC-02, AC-07, AC-08: start, answer, reload mid-way, check; the outcome is the server own', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await setup(signInAs);
  const urls: string[] = [];
  const consoleLines: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  page.on('console', (message) => consoleLines.push(message.text()));

  await page.goto('/diagnose');
  await expect(page.getByText(FIXTURE_ADDRESS.line1)).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(/\/diagnose\/intake\?case=[0-9a-f-]{36}$/);

  await expect(page.getByTestId('not-for-release')).toHaveCount(0);
  // the server's draft questions; the last of the card carries the mark
  await expect(
    page.getByText(/such as the make or age of the equipment\? \(Placeholder\)/),
  ).toBeVisible();
  await expect(page.getByText(PROBLEM)).toBeVisible();
  await checkAccessibility();
  await answerIntake(page);

  // reload mid-way: the screen resumes at the safety step and the saved answer comes back from the
  // server (AC-02)
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to the previous step' }).click();
  await expect(page.getByLabel(PROBLEM)).toHaveValue(ANSWER);

  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeVisible();
  await checkAccessibility();
  // a required safety question left empty is refused on the page, associated with its field
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByTestId('field-error').first()).toBeVisible();
  await expect(
    page
      .getByRole('group', { name: /If there is danger right now/ })
      .getByRole('radio')
      .first(),
  ).toBeFocused();
  await checkAccessibility();
  await answerSafety(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // no active safety policy: the server stored a `review`; shown as the server's outcome, not a stop
  const outcome = page.getByTestId('outcome-held');
  await expect(outcome).toBeVisible();
  await expect(outcome.getByRole('heading', { name: 'Please read this' })).toBeFocused();
  await expect(page.getByTestId('outcome-held')).toHaveAttribute('data-outcome', 'review');
  await expect(page.getByTestId('outcome-notice')).toContainText(
    /No result is shown for this case until a person has reviewed it.*call 911 or the gas company.*\(Placeholder\)$/,
  );
  await expect(outcome).not.toHaveAttribute('role', 'alert');
  await expect(page.getByTestId('outcome-stop')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Continue to add photos or video' })).toBeVisible();
  await checkAccessibility();

  // AC-08: the answer is in no URL and in no console line
  expect(urls.filter((url) => url.includes(ANSWER))).toEqual([]);
  expect(consoleLines.filter((line) => line.includes(ANSWER))).toEqual([]);
  expect(page.url()).not.toContain(ANSWER);

  // reloading a draft re-runs the server check and shows the outcome again
  await page.reload();
  await expect(page.getByTestId('outcome-held')).toBeVisible();
  await expect(page.getByTestId('outcome-held')).toHaveAttribute('data-outcome', 'review');
});

test('a No to a statement to confirm keeps the person on the page and asks to read it again', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await setup(signInAs);
  await startCase(page);
  await answerIntake(page);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/diagnostics/')) {
      sent.push(request.url());
    }
  });
  const [first, second] = SAFETY.map((name) => page.getByRole('group', { name }));
  await first?.getByLabel('No').check();
  await second?.getByLabel('Yes').check();
  const save = page.getByRole('button', { name: 'Save and continue' });
  await save.click();
  await expect(page.getByTestId('field-error')).toHaveText(
    'Please read this again. You can go on when you answer Yes.',
  );
  await expect(first ?? page.locator('main')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeVisible();
  expect(sent).toEqual([]);
  await checkAccessibility();
  await first?.getByLabel('Yes').check();
  await expect(page.getByTestId('field-error')).toHaveCount(0);
  await save.click();
  await expect(page.getByTestId('outcome-held')).toBeVisible();
});

test('AC-07: after "Change my answers", saving again runs the check again and shows its outcome', async ({
  page,
  signInAs,
}) => {
  await setup(signInAs);
  await startCase(page);
  await answerIntake(page);
  await answerSafety(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByTestId('outcome-held')).toBeVisible();

  // the once-per-load check has already run, so only the button can start this one
  await page.getByRole('button', { name: 'Change my answers' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeVisible();
  const checked = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/safety-check'),
  );
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await checked;
  await expect(page.getByTestId('outcome-held')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continue to add photos or video' })).toBeVisible();
});

test('AC-04: a stop appears only when the server returns deny, and it replaces the flow', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await setup(signInAs);
  await scriptSafety('deny');
  await startCase(page);
  await answerIntake(page);
  // every safety answer is "yes": the client does not read them, so nothing stops until the server says so
  for (const n of SAFETY) {
    await page.getByRole('group', { name: n }).getByLabel('Yes').check();
  }
  await page.getByRole('button', { name: 'Save and continue' }).click();
  const stop = page.getByTestId('outcome-stop');
  await expect(stop).toBeVisible();
  await expect(stop).toHaveAttribute('role', 'alert');
  await expect(stop).toHaveAttribute('data-outcome', 'deny');
  await expect(page.getByText('Safety check result')).toHaveCount(0);
  await expect(page.getByTestId('outcome-notice')).toContainText(
    /We cannot continue.*call 911 or the gas company.*\(Placeholder\)$/,
  );
  await expect(page.getByRole('button', { name: /Save/ })).toHaveCount(0);
  await expect(page.locator('a[href^="/diagnose/capture"]')).toHaveCount(0);
  await checkAccessibility();
  // a reload shows the stop again: the check is the server's, every time (review MINOR 1)
  await page.reload();
  await expect(page.getByTestId('outcome-stop')).toBeVisible();
  await expect(page.locator('a[href^="/diagnose/capture"]')).toHaveCount(0);
});

test('AC-04: all-yes safety answers with an allow from the server offer capture, never a stop', async ({
  page,
  signInAs,
}) => {
  await setup(signInAs);
  await scriptSafety('allow');
  await startCase(page);
  await answerIntake(page);
  for (const n of SAFETY) {
    await page.getByRole('group', { name: n }).getByLabel('Yes').check();
  }
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByTestId('outcome-proceed')).toBeVisible();
  await page.getByRole('link', { name: 'Continue to add photos or video' }).click();
  await expect(page).toHaveURL(/\/diagnose\/capture\?case=[0-9a-f-]{36}$/);
  // FIX-HO-005 replaced the placeholder: the capture screen starts with the consent step
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  await expect(page.getByTestId('outcome-stop')).toHaveCount(0);
});

test('AC-03: a create whose answer is lost on the way is retried with the same key and makes one case', async ({
  page,
  signInAs,
}) => {
  await setup(signInAs);
  const keys: string[] = [];
  let lost = false;
  await page.route(`${API_ORIGIN}/api/v1/diagnostics`, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') {
      await route.continue();
      return;
    }
    keys.push(request.headers()['idempotency-key'] ?? '');
    if (!lost) {
      lost = true;
      // the server receives and creates; the browser never sees the answer
      await route.fetch();
      await route.abort('failed');
      return;
    }
    await route.continue();
  });
  await page.goto('/diagnose');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(/\/diagnose\/intake\?case=[0-9a-f-]{36}$/);
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe('');
  expect(keys[1]).toBe(keys[0]);
});

test('AC-09: a person with no access to the property is denied by the API and the screen says so', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { propertyId } = await setup(signInAs);
  // a second household's person, with a property of their own, follows a link to the first property
  const other = await mintPrincipal('homeowner');
  const otherHousehold = await createHouseholdFor(other);
  await createPropertyFor(other, otherHousehold);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    ['fixora.fixture-session', other.token] as const,
  );
  await page.goto(`/diagnose?property=${propertyId}`);
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByText('Your account does not have access to do this.')).toBeVisible();
  await expect(page).toHaveURL(/\/diagnose\?property=/);
  await checkAccessibility();
});

test('AC-02: session expiry keeps what was typed; signing in again in place saves it', async ({
  page,
  signInAs,
}) => {
  const { principal } = await setup(signInAs);
  await startCase(page);
  const field = page.getByLabel(PROBLEM);
  await field.fill(ANSWER);
  await expirePrincipal(principal);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  const panel = page.getByRole('region', { name: 'Your session has ended' });
  await expect(panel).toBeVisible();
  await expect(field).toHaveValue(ANSWER);

  const renewed = await renewPrincipal(principal);
  await panel.getByLabel('Test sign-in token (development only)').fill(renewed.token);
  await panel.getByRole('button', { name: 'Sign in' }).click();
  await expect(panel).toHaveCount(0);
  await expect(field).toHaveValue(ANSWER);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeVisible();
});

test('Failure Flows: a policy port that is down at the check is retryable, with a support path, and one retry gets the outcome', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await setup(signInAs);
  const submitKeys: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/safety-check')) {
      submitKeys.push(request.headers()['idempotency-key'] ?? '');
    }
  });
  await startCase(page);
  await answerIntake(page);
  await answerSafety(page);
  await scriptSafety('unavailable');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  const state = page.locator('[data-state="unavailable"]');
  await expect(state).toBeVisible({ timeout: 20_000 });
  await expect(state.getByRole('link', { name: 'Contact support' })).toBeVisible();
  await expect(page.getByTestId('outcome-held')).toHaveCount(0);
  await checkAccessibility();

  await scriptSafety('unresolved');
  await state.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('outcome-held')).toBeVisible();
  // every attempt of the one check carried the same key
  expect(new Set(submitKeys).size).toBe(1);
});

test('Failure Flows: a stale version shows the conflict state and keeps what was typed', async ({
  page,
  signInAs,
}) => {
  await setup(signInAs);
  await startCase(page);
  const field = page.getByLabel(PROBLEM);
  await field.fill(ANSWER);
  await page.route(`${API_ORIGIN}/api/v1/diagnostics/*/intake-answers`, (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': WEB_ORIGIN,
        'access-control-expose-headers': 'x-correlation-id',
        'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
      },
      body: JSON.stringify({
        error: {
          code: 'VERSION_CONFLICT',
          message: 'x',
          retryable: false,
          details: { current_version: 9 },
        },
      }),
    }),
  );
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.locator('[data-state="conflict"]')).toBeVisible();
  await expect(field).toHaveValue(ANSWER);
});

test('Alternative Flows: a homeowner with no property is sent to property onboarding', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.goto('/diagnose');
  await expect(page).toHaveURL(/\/property\/onboard\?for=diagnosis$/);
  // the page that opens instead says why
  await expect(page.getByText('A diagnosis is about one home, so add yours first.')).toBeVisible();
});

test('with no session the diagnose screens make no diagnosis call', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/v1/diagnostics`)) calls.push(request.url());
  });
  await page.goto('/diagnose');
  await expect(page).toHaveURL(/\/sign-in/);
  expect(calls).toEqual([]);
});

test('a deny for which the server stated no wording is a neutral contact-support state, never "sent"', async ({
  page,
  signInAs,
}) => {
  await setup(signInAs);
  await scriptSafety('deny');
  await page.route(`${API_ORIGIN}/api/v1/diagnostics/*/intake-questions`, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      data: { outcome_notices: { outcome: string }[] };
    };
    body.data.outcome_notices = body.data.outcome_notices.filter((n) => n.outcome !== 'deny');
    await route.fulfill({ response, json: body });
  });
  await startCase(page);
  await answerIntake(page);
  await answerSafety(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  const neutral = page.getByTestId('outcome-neutral');
  await expect(neutral).toBeVisible();
  await expect(neutral.getByRole('link', { name: 'Contact support' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/\bsent\b/i);
  await expect(page.locator('a[href^="/diagnose/capture"]')).toHaveCount(0);
});

test('AC-07: every focused control of the flow is operated from the keyboard (start, questions, safety, outcome)', async ({
  page,
  signInAs,
}) => {
  await setup(signInAs);
  const key = (name: string) => page.keyboard.press(name);
  await page.goto('/diagnose');
  // start: the radio group, then the button
  await page.getByRole('radio').first().focus();
  await key('Space');
  await key('Tab');
  await expect(page.getByRole('button', { name: 'Start' })).toBeFocused();
  await key('Enter');
  await expect(page).toHaveURL(/\/diagnose\/intake\?case=/);

  // questions: type, tab through the optional controls to the button
  const first = page.getByLabel(PROBLEM);
  await first.focus();
  await page.keyboard.type(ANSWER);
  await key('Tab'); // the optional yes/no group
  await key('Tab'); // the optional note
  await key('Tab');
  await expect(page.getByRole('button', { name: 'Save and continue' })).toBeFocused();
  await key('Enter');
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeVisible();

  // safety: arrow keys choose within a group, Tab moves between groups and to the button
  const groups = page.getByRole('group').filter({ has: page.getByRole('radio') });
  await groups.nth(0).getByRole('radio').first().focus();
  await key('ArrowDown');
  await key('ArrowUp');
  await key('Tab');
  await groups.nth(1).getByRole('radio').first().focus();
  await key('ArrowDown');
  await key('ArrowUp');
  await key('Tab');
  await expect(page.getByRole('button', { name: 'Save and continue' })).toBeFocused();
  await key('Enter');

  // outcome: the way on is a link a keyboard reaches and follows
  const onward = page.getByRole('link', { name: 'Continue to add photos or video' });
  await expect(onward).toBeVisible();
  await onward.focus();
  await key('Enter');
  await expect(page).toHaveURL(/\/diagnose\/capture\?case=/);
});

test('an archived home is not offered for a new diagnosis, not even by its own link', async ({
  page,
  signInAs,
}) => {
  const { principal, householdId, propertyId } = await setup(signInAs);
  const archived = await createPropertyFor(principal, householdId);
  // the server archives a home only by a staff operation: its list is answered with one marked so
  await page.route(`${API_ORIGIN}/api/v1/properties*`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as {
      data: { properties: { property_id: string; status: string }[] };
    };
    body.data.properties = body.data.properties
      .map((one) => (one.property_id === archived ? { ...one, status: 'ARCHIVED' } : one))
      // the archived home is the first of the list
      .sort((one) => (one.property_id === archived ? -1 : 1));
    return route.fulfill({ response, json: body });
  });
  for (const path of ['/diagnose', `/diagnose?property=${archived}`]) {
    await page.goto(path);
    const homes = page.getByRole('radio');
    await expect(homes, path).toHaveCount(1);
    await expect(homes, path).toHaveValue(propertyId);
    await expect(homes, path).toBeChecked();
  }
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(/\/diagnose\/intake\?case=[0-9a-f-]{36}$/);
});
