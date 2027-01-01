import { type Locator, type Page, expect } from '@playwright/test';

import { CLAIMS_ME, ClaimStub, claimId, stubClaim, workOrderId } from '../claim-stub';
import { COMPLAINTS_ME, ComplaintStub, complaintId, stubComplaint } from '../complaint-stub';
import {
  CREDENTIAL_REVIEWER_ME,
  CredentialStub,
  ONBOARDING_ME,
  contractorId,
  technician,
  technicianId,
} from '../credential-stub';
import { DISPATCHER_ME, DispatchStub, requestId, serviceRequest } from '../dispatch-stub';
import {
  type ApiAnswer,
  type ApiRequestView,
  type MeAnswer,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import {
  PAYMENTS_ME,
  PaymentStub,
  itemId,
  meWith,
  paymentId,
  stubItem,
  stubPayment,
} from '../payment-stub';
import { REVIEWER_ME, ReviewStub, caseId, review, reviewId } from '../review-stub';

/**
 * A command is refused because the session has no second factor, and the code is then entered in
 * another tab: "Enter the code" brings the screen back, with what was typed and without the old
 * refusal, and nothing is sent again by itself. The same for each screen that has a command. The first
 * POST of a test is refused here; every later one is answered by the screen's own stub.
 */

type Handler = (request: ApiRequestView) => ApiAnswer | undefined;

interface Screen {
  readonly name: string;
  readonly path: string;
  readonly me: MeAnswer;
  readonly handler: () => Handler;
  /** The action whose confirmation is refused. */
  readonly action: string;
  /** The words of its first button, when they are its own. */
  readonly review?: string;
  /** What is typed before it, by label. */
  readonly typed?: Readonly<Record<string, string>>;
}

const REASON = 'Checked the finished work';
const answering = <S extends { readonly handler: Handler }>(made: S, set: (made: S) => void) => {
  set(made);
  return made.handler;
};

/** A field is typed in, a list is chosen from. */
async function typeIn(control: Locator, value: string): Promise<void> {
  if ((await control.evaluate((el) => el.tagName)) === 'SELECT') await control.selectOption(value);
  else await control.fill(value);
}

const SCREENS: readonly Screen[] = [
  {
    name: 'the claims',
    path: '/ops/claims',
    me: CLAIMS_ME,
    handler: () =>
      answering(new ClaimStub(), (s) => {
        s.workOrders.set(workOrderId(1), []);
      }),
    action: 'claim-open',
    typed: { 'Work order reference': workOrderId(1) },
  },
  {
    name: 'a claim',
    path: `/ops/claims/${claimId(1)}`,
    me: CLAIMS_ME,
    handler: () =>
      answering(new ClaimStub(), (s) => {
        s.claims = [stubClaim(1, { status: 'EVIDENCE_GATHERING' })];
      }),
    action: 'claim-review',
  },
  {
    name: 'a complaint',
    path: `/ops/complaints/${complaintId(1)}`,
    me: COMPLAINTS_ME,
    handler: () =>
      answering(new ComplaintStub(), (s) => {
        s.complaints = [stubComplaint(1)];
      }),
    action: 'complaint-triage',
  },
  {
    name: 'the incidents',
    path: '/ops/incidents',
    me: COMPLAINTS_ME,
    handler: () => new ComplaintStub().handler,
    action: 'incident-open',
    typed: {
      'Work order reference': workOrderId(1),
      'What happened': 'WATER_DAMAGE',
      'When it occurred': '2026-11-30T08:15',
    },
  },
  {
    name: 'a dispatch request',
    path: `/ops/dispatch/${requestId(1)}`,
    me: DISPATCHER_ME,
    handler: () =>
      answering(new DispatchStub(), (s) => {
        s.serviceRequests = [serviceRequest(1, { state: 'CREATED', version: 1 })];
      }),
    action: 'start-matching',
  },
  {
    name: 'a review',
    path: `/ops/ai-review/${reviewId(1)}`,
    me: REVIEWER_ME,
    handler: () =>
      answering(new ReviewStub(), (s) => {
        s.reviews = [review(1)];
      }),
    action: 'complete',
    review: 'Complete the review',
  },
  {
    name: 'the credential queue',
    path: '/ops/credentials',
    me: ONBOARDING_ME,
    handler: () => new CredentialStub().handler,
    action: 'create-company',
    typed: { 'Legal name of the company': 'FIXTURE NEW COMPANY' },
  },
  {
    name: 'a technician record',
    path: `/ops/credentials/${technicianId(1)}`,
    me: CREDENTIAL_REVIEWER_ME,
    handler: () =>
      answering(new CredentialStub(), (s) => {
        s.technicians = [technician(1, { status: 'REVIEW', version: 3 })];
      }),
    action: 'approve',
  },
  {
    name: 'the payment exceptions',
    path: '/ops/payments',
    me: PAYMENTS_ME,
    handler: () =>
      answering(new PaymentStub(), (s) => {
        s.looseItems = [stubItem(2, { kind: 'UNMATCHED_DISPUTE', version: 4 })];
      }),
    action: `close-${itemId(2)}`,
    typed: { 'Reason (required)': REASON },
  },
  {
    name: 'a payment',
    path: `/ops/payments/${paymentId(1)}`,
    me: PAYMENTS_ME,
    handler: () =>
      answering(new PaymentStub(), (s) => {
        s.payments = [stubPayment(1)];
      }),
    action: 'payment-capture',
    typed: { 'Reason (required)': REASON },
  },
  {
    name: 'the payment setup of a company',
    path: `/ops/credentials/companies/${contractorId(1)}`,
    me: meWith([
      ...(ONBOARDING_ME.body as { data: { permissions: string[] } }).data.permissions,
      'payee.onboard',
    ]),
    handler: () => {
      const payments = answering(new PaymentStub(), (s) => {
        s.setupAddresses = ['https://setup.example.test/s/ONE'];
      });
      const companies = new CredentialStub().handler;
      return (request) =>
        request.path.startsWith('/api/v1/manage/payees/') ? payments(request) : companies(request);
    },
    action: 'new-setup-address',
    typed: { 'Reason (required)': REASON },
  },
];

const NEEDS_CODE: ApiAnswer = {
  status: 403,
  body: {
    error: {
      code: 'AUTH_MULTI_FACTOR_REQUIRED',
      message: 'SERVER PROSE',
      retryable: false,
      details: {},
    },
  },
};

const NO_ANSWER: ApiAnswer = {
  status: 503,
  body: {
    error: {
      code: 'DATABASE_UNAVAILABLE',
      message: 'SERVER PROSE',
      retryable: true,
      details: {},
    },
  },
};

/** The read the gate itself makes: refused, the gate would ask for the code in place of the screen. */
const isGateRead = ({ path, query }: ApiRequestView): boolean =>
  path === '/api/v1/manage/diagnostic-reviews' ||
  (path.endsWith('/technician-activation-reviews') && query.limit === '1');

/** Signs in on the screen; the keys of the commands it sends, of which the first is refused. */
async function enter(page: Page, path: string, me: MeAnswer, handler: Handler): Promise<string[]> {
  const sent: string[] = [];
  const stubs = await stub(page, me);
  stubs.handler = (request) => {
    if (request.method === 'GET') return handler(request);
    sent.push(request.headers['idempotency-key'] ?? 'no key');
    return sent.length === 1 ? NEEDS_CODE : handler(request);
  };
  await page.goto(path);
  await signInWithEmailCode(page);
  return sent;
}

const HELD: ReviewStub['held'][number] = {
  diagnostic_case_id: caseId(5),
  version: 5,
  hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'],
  usable: 1,
  arriving: 0,
  updated_at: '2026-11-05T09:00:00.000Z',
};

const enterCode = (page: Page) => page.getByRole('button', { name: 'Enter the code' });

for (const screen of SCREENS) {
  test(`a code entered in another tab brings back ${screen.name}`, async ({ page }) => {
    expectConsoleErrors(/Failed to load resource/);
    const sent = await enter(page, screen.path, screen.me, screen.handler());
    const panel = page.locator(`[data-action="${screen.action}"]`);
    const typed = Object.entries(screen.typed ?? {});
    const confirm = async (): Promise<void> => {
      await panel.getByRole('button', { name: screen.review ?? 'Review and confirm' }).click();
      await panel.getByRole('button', { name: /^Confirm: / }).click();
    };
    for (const [label, value] of typed) await typeIn(panel.getByLabel(label), value);
    await confirm();
    await expect(enterCode(page)).toBeVisible();
    await expect(panel).toHaveCount(0);

    await enterCode(page).click();
    await expect(panel).toBeVisible();
    await expect(enterCode(page)).toHaveCount(0);
    // the refusal is answered: it is not shown beside the action as if it still held
    await expect(page.locator('[data-refusal="second_factor"]')).toHaveCount(0);
    for (const [label, value] of typed) await expect(panel.getByLabel(label)).toHaveValue(value);
    expect(sent).toHaveLength(1);

    // confirmed again it is the same request, and it is answered
    await confirm();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toBe(sent[0]);
    await expect(enterCode(page)).toHaveCount(0);
  });
}

/**
 * The other way round: what was said about a command whose answer never came is not about the code, so
 * it stays when a later read is refused for the code and the code is then entered in another tab.
 */
const OUTCOME_UNKNOWN = SCREENS.filter(
  // the first three keep what they say inside a form, which goes with the page around it, as before;
  // the read of a review is the gate's own
  ({ name }) =>
    !['the claims', 'the incidents', 'the payment setup of a company', 'a review'].includes(name),
);
for (const screen of OUTCOME_UNKNOWN) {
  test(`the warning about a lost answer stays on ${screen.name} after the code`, async ({
    page,
  }) => {
    expectConsoleErrors(/Failed to load resource/);
    const handler = screen.handler();
    let read: 'answered' | 'needs the code' = 'answered';
    const stubs = await stub(page, screen.me);
    stubs.handler = (request) => {
      if (request.method !== 'GET') return NO_ANSWER;
      return read === 'answered' || isGateRead(request) ? handler(request) : NEEDS_CODE;
    };
    await page.goto(screen.path);
    await signInWithEmailCode(page);
    const panel = page.locator(`[data-action="${screen.action}"]`);
    for (const [label, value] of Object.entries(screen.typed ?? {})) {
      await typeIn(panel.getByLabel(label), value);
    }
    await panel.getByRole('button', { name: 'Review and confirm' }).click();
    await panel.getByRole('button', { name: /^Confirm: / }).click();
    const warning = page.locator('[data-refusal]');
    await expect(warning).toHaveCount(1, { timeout: 15_000 });
    const said = await warning.innerText();

    read = 'needs the code';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(enterCode(page)).toBeVisible();
    read = 'answered';
    await enterCode(page).click();
    await expect(panel).toBeVisible();
    await expect(warning).toHaveCount(1);
    expect(await warning.innerText()).toBe(said);
  });
}

test('the warning about a lost answer stays on the review queue after the code', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const rs = new ReviewStub();
  rs.held = [HELD];
  let read: 'answered' | 'needs the code' = 'answered';
  const stubs = await stub(page, REVIEWER_ME);
  stubs.handler = (request) => {
    if (request.method !== 'GET') return NO_ANSWER;
    return read === 'answered' || isGateRead(request) ? rs.handler(request) : NEEDS_CODE;
  };
  await page.goto('/ops/ai-review');
  await signInWithEmailCode(page);
  const row = page.locator('[data-section="held"] tbody tr');
  await row.getByRole('button', { name: 'Send to review' }).click();
  await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  const warning = page.locator('[data-refusal]');
  await expect(warning).toHaveCount(1, { timeout: 15_000 });
  const said = await warning.innerText();
  read = 'needs the code';
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(enterCode(page)).toBeVisible();
  read = 'answered';
  await enterCode(page).click();
  await expect(row).toBeVisible();
  expect(await warning.innerText()).toBe(said);
});

test('a code entered in another tab brings back the review queue', async ({ page }) => {
  expectConsoleErrors(/Failed to load resource/);
  const rs = new ReviewStub();
  rs.held = [HELD];
  const sent = await enter(page, '/ops/ai-review', REVIEWER_ME, rs.handler);
  const row = page.locator('[data-section="held"] tbody tr');
  const route = async (): Promise<void> => {
    await row.getByRole('button', { name: 'Send to review' }).click();
    await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  };
  await route();
  await expect(enterCode(page)).toBeVisible();
  await enterCode(page).click();
  await expect(row).toBeVisible();
  await expect(page.locator('[data-refusal]')).toHaveCount(0);
  expect(sent).toHaveLength(1);
  await route();
  await expect(page.getByTestId('routed')).toBeVisible();
});
