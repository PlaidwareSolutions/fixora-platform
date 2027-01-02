import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';
import { sentTo } from '../harness/sent-keys.js';

/**
 * FIX-TECH-012: the states of the completion screen that the real server cannot be driven to on
 * demand (a read that changes under an open confirm state, the command refusing after a READY read,
 * a lost answer then Try again, the device offline, leaving during the send, a 200 that does not
 * confirm, an unavailable statement at 360 px). Every one runs against a MOCKED API origin and every
 * 2xx body served is held to the published contract by the E2E control server (`checkMockedAnswer`;
 * the spec fails on any violation). The journey itself runs UNMOCKED in `tech-012-complete.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string, details: Record<string, unknown> = {}) => ({
  error: { code, message: 'x', retryable: false, details },
});

const READY = {
  status: 'READY',
  missing_kinds: [],
  required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 1 }],
};
const SHORT = {
  status: 'CONDITIONS_NOT_MET',
  missing_kinds: ['AFTER'],
  required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 0 }],
};
const statement = (check: Record<string, unknown> = READY, version = 5) => ({
  data: {
    work_order_id: WORK_ORDER,
    evidence: [],
    can_add_evidence: true,
    evidence_limits: null,
    can_complete_work: check.status === 'READY',
    work_order_version: version,
    completion_check: check,
  },
});
const workOrder = (state = 'IN_PROGRESS', version = 5) => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state,
  state_changed_at: '2030-01-05T14:00:00Z',
  version,
});
const completed = () => ({ data: { work_order: workOrder('COMPLETED', 6) } });

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  readonly read?: Handler;
  readonly complete?: Handler;
}
interface Seen {
  readonly posts: { path: string; key: string; body: string }[];
  reads: number;
}

async function mock(page: Page, mocks: Mocks = {}): Promise<Seen> {
  const seen: Seen = { posts: [], reads: 0 };
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (method === 'POST') {
      seen.posts.push({
        path,
        key: request.headers()['idempotency-key'] ?? '',
        body: request.postData() ?? '',
      });
    }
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
          created_at: '2026-10-28T18:00:00.000Z',
          profile_started_at: '2026-10-30T18:00:00.000Z',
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
    if (path === `/technician/contractors/${CONTRACTOR}/work-orders`) {
      return answer(route, 200, { data: { work_orders: [workOrder()] } });
    }
    const base = `/technician/work-orders/${WORK_ORDER}`;
    if (path === `${base}/evidence` && method === 'GET') {
      seen.reads += 1;
      return (mocks.read ?? ((r) => answer(r, 200, statement())))(route);
    }
    if (path === `${base}/complete` && method === 'POST') {
      return (mocks.complete ?? ((r) => answer(r, 200, completed())))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
  return seen;
}

const completes = (seen: Seen) => seen.posts.filter((p) => p.path.endsWith('/complete'));

async function openConfirm(page: Page): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/complete`);
  await page.getByTestId('completion-open').click();
  await expect(page.getByTestId('completion-confirm')).toBeVisible();
}

test('signed-out access to the completion screen redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(`/jobs/${REQUEST}/complete`);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Complete work (mocked states)', () => {
  test('D-4: a re-read that names another version closes the open confirm state; nothing is sent', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    let version = 5;
    const seen = await mock(page, { read: (r) => answer(r, 200, statement(READY, version)) });
    await openConfirm(page);
    version = 6;
    await page.getByTestId('completion-refresh').click();
    await expect(page.getByTestId('completion-confirm')).toHaveCount(0);
    await expect(page.getByTestId('completion-notice')).toContainText('nothing was sent');
    await checkAccessibility();
    expect(completes(seen)).toEqual([]);
    // the next confirm names the new version, and that is what is sent
    await page.getByTestId('completion-open').click();
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toContainText('Work completed.');
    expect(completes(seen).map((p) => JSON.parse(p.body) as unknown)).toEqual([
      { expected_version: 6 },
    ]);
  });

  test('D-4: a re-read that no longer allows completion closes the confirm state', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let check: Record<string, unknown> = READY;
    const seen = await mock(page, { read: (r) => answer(r, 200, statement(check)) });
    await openConfirm(page);
    check = SHORT;
    await page.getByTestId('completion-refresh').click();
    // the new read first (while it runs the confirm state is hidden anyway), then the closed state
    await expect(page.getByTestId('completion-missing')).toContainText('after work');
    await expect(page.getByTestId('completion-notice')).toHaveAttribute(
      'data-notice',
      'confirm_closed',
    );
    await expect(page.getByTestId('completion-confirm')).toHaveCount(0);
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    expect(completes(seen)).toEqual([]);
  });

  test('AC-2: the command refusing after a READY read names what the server says is missing, then re-reads', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    let refused = false;
    const seen = await mock(page, {
      read: (r) => answer(r, 200, statement(refused ? SHORT : READY)),
      complete: async (r) => {
        refused = true;
        await answer(
          r,
          422,
          error('SERVICE_COMPLETION_CONDITIONS_NOT_MET', { missing_kinds: ['AFTER'] }),
        );
      },
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toHaveAttribute(
      'data-completion-answer',
      'not_met',
    );
    await expect(page.getByTestId('completion-result')).toContainText(
      'It still needs photos of: after work. Nothing was completed.',
    );
    await expect(page.getByTestId('completion-retry')).toHaveCount(0);
    await expect(page.getByTestId('completion-missing')).toBeVisible();
    await checkAccessibility();
    expect(completes(seen)).toHaveLength(1);
  });

  test('a lost answer is "may or may not"; Try again sends the SAME key and body; only the answer says completed', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let lost = true;
    const seen = await mock(page, {
      complete: async (r) => {
        if (lost) {
          await r.abort('connectionreset');
          return;
        }
        await answer(r, 200, completed());
      },
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toHaveAttribute(
      'data-completion-answer',
      'unconfirmed',
    );
    await expect(page.getByTestId('completion-result')).toContainText('may or may not');
    await expect(page.getByText('Work completed. Fixora confirmed it.')).toHaveCount(0);
    lost = false;
    await page.getByTestId('completion-retry').click();
    await expect(page.getByTestId('completion-result')).toContainText(
      'Work completed. Fixora confirmed it.',
    );
    const sent = completes(seen);
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(new Set(sent.map((p) => p.key)).size).toBe(1);
    expect(new Set(sent.map((p) => p.body)).size).toBe(1);
  });

  test('a 200 that does not say COMPLETED is not a confirmation', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    await mock(page, {
      complete: (r) => answer(r, 200, { data: { work_order: workOrder('IN_PROGRESS', 6) } }),
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toHaveAttribute(
      'data-completion-answer',
      'unconfirmed',
    );
    await expect(page.getByText('Work completed. Fixora confirmed it.')).toHaveCount(0);
  });

  test('OD-W5-12 A: offline at the confirm sends nothing; online again, Try again sends it', async ({
    page,
    context,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const seen = await mock(page);
    await openConfirm(page);
    await context.setOffline(true);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toHaveAttribute(
      'data-completion-answer',
      'offline',
    );
    expect(completes(seen)).toEqual([]);
    await context.setOffline(false);
    await page.getByTestId('completion-retry').click();
    await expect(page.getByTestId('completion-result')).toContainText('Work completed.');
    expect(completes(seen)).toHaveLength(1);
  });

  test('review m4: a never-sent attempt (offline at the confirm) is dropped when a re-read names another version; nothing is sent', async ({
    page,
    context,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let version = 5;
    const seen = await mock(page, { read: (r) => answer(r, 200, statement(READY, version)) });
    await openConfirm(page);
    await context.setOffline(true);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-retry')).toBeVisible();
    await context.setOffline(false);
    version = 6;
    await page.getByTestId('completion-refresh').click();
    await expect(page.getByTestId('completion-notice')).toHaveAttribute(
      'data-notice',
      'confirm_closed',
    );
    await expect(page.getByTestId('completion-retry')).toHaveCount(0);
    await expect(page.getByTestId('completion-result')).toHaveCount(0);
    expect(completes(seen)).toEqual([]);
    // a new confirm names the new version
    await page.getByTestId('completion-open').click();
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toContainText('Work completed.');
    expect(completes(seen).map((p) => JSON.parse(p.body) as unknown)).toEqual([
      { expected_version: 6 },
    ]);
  });

  test('review m2: a failed background re-read keeps the last view and offers no completion', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let fail = false;
    const seen = await mock(page, {
      read: (r) =>
        fail ? answer(r, 503, error('SERVICE_PORT_UNAVAILABLE')) : answer(r, 200, statement()),
      complete: async (r) => {
        fail = true;
        await answer(r, 409, error('VERSION_CONFLICT'));
      },
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-reread-failed')).toBeVisible();
    await expect(page.getByTestId('completion-status-text')).toBeVisible();
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    expect(completes(seen)).toHaveLength(1);
  });

  test('a background re-read the server refuses (a restricted account) takes the job off the page', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let fail = false;
    const seen = await mock(page, {
      read: (r) =>
        fail ? answer(r, 403, error('IDENTITY_ACCOUNT_RESTRICTED')) : answer(r, 200, statement()),
      complete: async (r) => {
        fail = true;
        await answer(r, 409, error('VERSION_CONFLICT'));
      },
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('completion-status-text')).toHaveCount(0);
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    expect(completes(seen)).toHaveLength(1);
  });

  test('the account refused by the send itself: nothing of the job stays, also when the next reading fails', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const commands = sentTo(page, '/complete');
    let sent = false;
    await mock(page, {
      read: (route) =>
        sent
          ? answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'))
          : answer(route, 200, statement()),
      complete: (route) => {
        sent = true;
        return answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
      },
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('completion-status-text')).toHaveCount(0);
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
    await expect(
      page.locator('[data-state="unavailable"], [data-state="provider_unavailable"]'),
    ).toBeVisible();
    await expect(page.getByTestId('completion-status-text')).toHaveCount(0);
    sent = false;
    await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('completion-status-text')).toBeVisible();
    // the refusal was of the account, not of the send: it is kept, and checking it is the same command
    await page.getByTestId('completion-retry').click();
    await expect.poll(() => commands.length).toBe(2);
    expect(commands[0]?.key).toBeTruthy();
    expect(commands[1]).toEqual(commands[0]);
  });

  test('leaving the screen during the send stops the attempt: no re-read or answer follows', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seen = await mock(page, {
      complete: async (r) => {
        await held;
        await answer(
          r,
          422,
          error('SERVICE_COMPLETION_CONDITIONS_NOT_MET', { missing_kinds: ['AFTER'] }),
        ).catch(() => undefined);
      },
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-sending')).toBeVisible();
    const readsBefore = seen.reads;
    // a client-side navigation: the screen unmounts, the page and its scripts stay
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'My jobs' })
      .click();
    await expect(page).toHaveURL(/\/jobs$/);
    await expect(page.getByTestId('completion-sending')).toHaveCount(0);
    release?.();
    await page.waitForTimeout(500);
    expect(seen.reads).toBe(readsBefore);
    await expect(page.getByTestId('completion-result')).toHaveCount(0);
  });

  test('an unavailable statement offers nothing and fits 360 px with no horizontal scroll', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const seen = await mock(page, {
      read: (r) =>
        answer(
          r,
          200,
          statement({ status: 'UNAVAILABLE', missing_kinds: [], required_evidence: [] }),
        ),
    });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`/jobs/${REQUEST}/complete`);
    await expect(page.getByTestId('completion-status-text')).toHaveAttribute(
      'data-status',
      'UNAVAILABLE',
    );
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    expect(completes(seen)).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });

  test('a refused read shows the neutral refusal and offers nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { read: (r) => answer(r, 403, error('AUTH_FORBIDDEN')) });
    await page.goto(`/jobs/${REQUEST}/complete`);
    await expect(page.getByTestId('completion-refused')).toBeVisible();
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
  });
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('the completion answers 503 with a wait, then A signs out and B signs in during it: exactly ONE complete POST, no page error', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const seen = await mock(page, {
      complete: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN),
    });
    await openConfirm(page);
    await page.getByTestId('completion-confirm-yes').click();
    await expect.poll(() => completes(seen).length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(completes(seen)).toHaveLength(1);
    expect(errors).toEqual([]);
    await expect(page.getByTestId('completion-result')).toHaveCount(0);
  });
});
