import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { registerFor } from '../harness/home-fixtures.js';

/**
 * FIX-TECH-006 Part B in the browser: the technician diagnostic brief. The server route (Part A)
 * is proved by the API suite against the real composition and database; this suite runs the screen.
 * Two kinds of test, as the TECH-004 precedent:
 *
 * - against the REAL API: a signed-in person who is not an assigned technician meets the real
 *   route's byte-identical 403, and the screen says only "not available to you";
 * - against a MOCKED API origin: the E2E composition cannot seed a Supply technician with a live
 *   assignment and a published diagnosis, so each server answer (ready, stopped, not ready, refused,
 *   a hostile body, dark and released media) is mocked and the screen's rendering is asserted.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const APPT = '77777777-7777-4777-8777-777777777777';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};

/**
 * FIX-FUL-007 review m4: the fields this spec serves on purpose although no route sends them (to prove
 * the client's allowlist); everything else a mock serves is held to the contract.
 */
const DELIBERATE: readonly string[] = [];

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body, DELIBERATE);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

const READY = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  state: 'READY',
  label: 'PRELIMINARY',
  technician_confirmed: false,
  request_id: REQUEST,
  safety: { notice: 'If you smell gas, leave the home and call the gas company.' },
  recommendations: [{ text: 'Inspect the igniter.', source_type: 'AI_MODEL', confidence: 0.6 }],
  presentation: {
    wording_set_id: 'WS-HIDDEN',
    wording_version: 1,
    release_status: 'PLACEHOLDER',
    preliminary_label: 'Preliminary result',
    confidence_notice: 'Confidence is limited.',
    limitations_notice: 'This is not a diagnosis.',
    reviewed_notice: null,
  },
  scope: null,
  equipment: { category_key: 'WATER_HEATER', model: 'M-1', serial: null },
  area: { postal_code: '77406', service_region_id: '88888888-8888-4888-8888-888888888888' },
  property_context: { systems: [{ category_key: 'PLUMBING' }], facts: [] },
  media: { state: 'NOT_RELEASED', assets: [] },
  ...over,
});

type Handler = (route: Route) => Promise<void>;

async function mock(page: Page, brief: Handler): Promise<string[]> {
  const seen: string[] = [];
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.continue();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    seen.push(`${request.method()} ${path}`);
    if (path === '/me/organization-memberships') {
      return answer(route, 200, {
        data: {
          user_id: '44444444-4444-4444-8444-444444444444',
          memberships: [
            {
              organization_membership_id: '55555555-5555-4555-8555-555555555555',
              organization_id: CONTRACTOR,
              started_at: '2026-11-01T00:00:00Z',
              role_keys: ['opaque'],
            },
          ],
        },
      });
    }
    if (/^\/contractors\/[^/]+\/technicians\/me$/.test(path)) {
      return answer(route, 200, {
        data: {
          id: TECHNICIAN,
          contractor_id: CONTRACTOR,
          status: 'ACTIVE',
          status_changed_at: '2026-11-02T00:00:00Z',
          version: 3,
          service_profile_approved: true,
        },
      });
    }
    if (/^\/contractors\/[^/]+$/.test(path)) {
      return answer(route, 200, {
        data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 },
      });
    }
    if (path === `/technician/service-requests/${REQUEST}/diagnostic-brief`) return brief(route);
    if (path === `/technician/appointments/${APPT}`) {
      return answer(route, 200, {
        data: {
          id: APPT,
          service_request_id: REQUEST,
          state: 'SCHEDULED',
          window_starts_at: '2030-01-05T15:00:00Z',
          window_ends_at: '2030-01-05T17:00:00Z',
          version: 2,
          allowed_actions: [],
        },
      });
    }
    if (/^\/technician\/service-requests\/[^/]+\/assignment$/.test(path)) {
      return answer(route, 200, {
        data: {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          service_request_id: REQUEST,
          assigned_at: '2030-01-01T00:00:00Z',
          ended_at: null,
          trade_code: 'PLUMBING',
          postal_code: '77406',
          service_region_id: '88888888-8888-4888-8888-888888888888',
          availability_windows: [],
          version: 1,
        },
      });
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
  return seen;
}

const BRIEF_URL = `/jobs/${REQUEST}/brief`;

test('signed-out access redirects to sign-in and calls no API', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(BRIEF_URL);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test('against the real route: a person who is not the assigned technician meets one neutral refusal', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  await registerFor(principal);
  await page.goto(BRIEF_URL);
  const view = page.locator('[data-state="brief_unavailable"]');
  await expect(view).toBeVisible();
  await expect(view).toContainText('This brief is not available to you');
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/assign|ended|suspend|permission|Preliminary|Safety/i);
  await checkAccessibility();
});

test.describe('the brief screen (mocked server answers)', () => {
  test('ready: safety first and focused, the preliminary words, no price, no link, dark media says nothing', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, (route) => answer(route, 200, { data: READY() }));
    await page.goto(BRIEF_URL);
    await expect(page.getByRole('heading', { name: 'Diagnostic brief', level: 1 })).toBeVisible();
    const safety = page.getByTestId('safety');
    await expect(safety).toContainText('If you smell gas');
    await expect(safety).toBeFocused();
    await expect(page.getByTestId('preliminary')).toContainText('not a confirmed finding');
    await expect(page.getByTestId('recommendations')).toContainText('Inspect the igniter.');
    await expect(page.getByTestId('confidence-notice')).toHaveText('Confidence is limited.');
    await expect(page.getByTestId('equipment-category')).toHaveText('Water heater');
    await expect(page.getByTestId('area')).toHaveText('77406');
    const main = page.locator('main');
    const text = await main.innerText();
    const html = await main.innerHTML();
    expect(text).not.toMatch(/\$|price|estimate|quote|media|photo|video|audio/i);
    expect(html).not.toMatch(/WS-HIDDEN|PLACEHOLDER|88888888|<img|<video|<audio/);
    expect(
      await main.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href'))),
    ).toEqual([
      // the steps of the same job, in one closed list after the safety text
      ...['findings', 'scope', 'evidence', 'tasks', 'parts', 'complete', 'scope-change'].map(
        (page) => `/jobs/${REQUEST}/${page}`,
      ),
      // FIX-TECH-007 D-1 (deliberate): the brief links to the findings of the same job
      `/jobs/${REQUEST}/findings`,
      '/schedule',
    ]);
    await checkAccessibility();
  });

  test('stopped: the safety notice alone', async ({ page, signInAs, checkAccessibility }) => {
    await signInAs('homeowner');
    await mock(page, (route) =>
      answer(route, 200, {
        data: READY({
          state: 'STOPPED',
          safety: { notice: 'Stop. Do not travel to this job until Fixora says so.' },
          media: { state: 'AVAILABLE', assets: [] },
        }),
      }),
    );
    await page.goto(BRIEF_URL);
    await expect(page.getByTestId('safety-notice')).toContainText('Do not travel');
    await expect(page.getByTestId('safety')).toBeFocused();
    const text = await page.locator('main').innerText();
    expect(text).not.toMatch(/Preliminary|Inspect|WATER_HEATER|77406|Property context/);
    await expect(page.getByTestId('result')).toHaveCount(0);
    await expect(page.getByTestId('job-steps')).toHaveCount(0);
    await checkAccessibility();
  });

  test('not ready (409): a calm state with a retry that reads again', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, (route) => {
      reads += 1;
      return reads === 1
        ? answer(route, 409, error('DIAGNOSIS_RESULT_NOT_READY'))
        : answer(route, 200, { data: READY() });
    });
    await page.goto(BRIEF_URL);
    const view = page.locator('[data-state="brief_not_ready"]');
    await expect(view).toContainText('not ready yet');
    await expect(view).not.toContainText(/error|failed|fault/i);
    await checkAccessibility();
    await page.getByTestId('retry-brief').click();
    await expect(page.getByTestId('safety')).toContainText('If you smell gas');
  });

  test('refused (403): one neutral line, whatever the code', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    for (const code of ['FULFILLMENT_ACTOR_NOT_PERMITTED', 'AUTH_FORBIDDEN']) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await mock(page, (route) => answer(route, 403, error(code)));
      await page.goto(BRIEF_URL);
      const view = page.locator('[data-state="brief_unavailable"]');
      await expect(view).toContainText('not available to you');
      expect(await page.locator('main').innerText()).not.toMatch(
        /assign|ended|suspend|permission|company/i,
      );
    }
  });

  test('a hostile or untrustworthy body shows plain text or nothing, never markup or a link', async ({
    page,
    signInAs,
  }) => {
    // a hostile body is served on purpose: the client must show it as plain text or nothing
    servesMalformedOnPurpose();
    await signInAs('homeowner');
    const hostile = '<img src=x onerror=alert(1)> javascript:alert(1)';
    await mock(page, (route) =>
      answer(route, 200, {
        data: READY({
          equipment: { category_key: hostile, model: hostile, serial: null },
          media: {
            state: 'AVAILABLE',
            assets: [
              {
                asset_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                content_type: 'image/png',
                read_url: 'javascript:alert(1)',
                expires_at: '2099-01-01T00:00:00Z',
              },
            ],
          },
        }),
      }),
    );
    await page.goto(BRIEF_URL);
    await expect(page.getByTestId('equipment-category')).toHaveText(hostile);
    await expect(page.locator('main img, main video, main audio, main script')).toHaveCount(0);
    await expect(page.getByTestId('media')).toHaveCount(0);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mock(page, (route) => answer(route, 200, { data: { state: 'READY' } }));
    await page.goto(BRIEF_URL);
    await expect(page.locator('[data-state="brief_unreadable"]')).toBeVisible();
    await expect(page.getByTestId('safety')).toHaveCount(0);
  });

  test('released media renders from a valid link only, and the link is not stored or put in the page URL', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const link = 'https://media.invalid/o/1?sig=SECRETSIG';
    await mock(page, (route) =>
      answer(route, 200, {
        data: READY({
          media: {
            state: 'AVAILABLE',
            assets: [
              {
                asset_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                content_type: 'image/png',
                read_url: link,
                expires_at: '2099-01-01T00:00:00Z',
              },
            ],
          },
        }),
      }),
    );
    await page.goto(BRIEF_URL);
    await expect(page.getByTestId('media').locator('img')).toHaveAttribute('src', link);
    expect(page.url()).not.toContain('SECRETSIG');
    const stored = await page.evaluate(() =>
      JSON.stringify([
        Object.entries(localStorage),
        Object.entries(sessionStorage).filter(([key]) => !key.startsWith('fixora.fixture')),
      ]),
    );
    expect(stored).not.toContain('SECRETSIG');
  });

  test('from the appointment detail to the brief and back', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    await mock(page, (route) => answer(route, 200, { data: READY() }));
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('open-brief').click();
    await expect(page).toHaveURL(new RegExp(`${BRIEF_URL}$`));
    await expect(page.getByTestId('safety')).toBeVisible();
    await page.getByTestId('back-to-schedule').click();
    await expect(page).toHaveURL(/\/schedule$/);
  });
});
