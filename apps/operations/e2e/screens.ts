import { CASE_ADMIN_ME, CASE_ID, CaseStub, auditRow, timelineEntry } from './case-stub';
import { CLAIMS_ME, ClaimStub, claimId, stubClaim } from './claim-stub';
import {
  COMPLAINTS_ME,
  PROBLEMS_ME,
  ComplaintStub,
  complaintId,
  incidentId,
  stubComplaint,
  stubProblem,
  stubIncident,
  workOrderId,
} from './complaint-stub';
import {
  CREDENTIAL_REVIEWER_ME,
  CredentialStub,
  ONBOARDING_ME,
  contractorId,
  credential,
  staffBlock,
  stubTrade,
  stubWindow,
  technician,
  technicianId,
} from './credential-stub';
import {
  DISPATCHER_ME,
  DispatchStub,
  requestId,
  serviceRequest,
  stubCandidate,
} from './dispatch-stub';
import { ExceptionsStub, meWith } from './exceptions-stub';
import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { AGENT_ID, QUEUE_AGENT_ME, QueueStub, queueId, stubCase } from './queue-stub';
import {
  COMPANY_ID,
  PAYMENTS_ME,
  PaymentStub,
  itemId,
  paymentId,
  payoutId,
  stubItem,
  stubPayment,
  stubPayout,
  usd,
} from './payment-stub';
import { REVIEWER_ME, ReviewStub, caseId, review, reviewId } from './review-stub';
import { SearchStub, WO_ID } from './search-stub';

/**
 * One row for every page of the Operations app (FIX-OPSW-015 D-3). `baseline.spec.ts` compares the
 * `page` column with the `page.tsx` files, both ways: a new page fails that test until its row says
 * how each of its states is reached. The stubs are the screens' own (rule R-1: stubs only).
 */

export type Handler = (request: ApiRequestView) => ApiAnswer | undefined;

/** A read of the screen: which request it is, and the report its refusal sends. */
export interface ScreenRead {
  readonly match: RegExp;
  /** Whose record it reads, where the page reads one path for the technician and for the company. */
  readonly subjectType?: 'technician' | 'contractor';
  readonly report: string;
  /** Requests of the same path the access check sends first; they must pass for the screen to open. */
  readonly admission?: number;
}

export interface ScreenRow {
  /** The page file's route, as in `src/app`. */
  readonly page: string;
  readonly path: string;
  readonly heading: string | RegExp;
  readonly me: MeAnswer;
  /** Admitted to the shell without this page's key; none for the home, which the entry key opens. */
  readonly refusedMe: MeAnswer | undefined;
  readonly handler: () => Handler;
  /** Visible only once the record itself is drawn. */
  readonly ready: string;
  /** The field to fill before the screen reads or shows anything, what to type, and what to press. */
  readonly type?: Typed & { readonly press?: string };
  /** The screen's own read; none for the search, which reads only on request (its own spec). */
  readonly read?: ScreenRead;
  /** Its other reads: any one of them refused is announced and reported. */
  readonly otherReads?: readonly ScreenRead[];
  /** The state with nothing to show, where the screen has one. */
  readonly empty?: { readonly handler: () => Handler; readonly marker: string };
  /** The section 15 event sent once when the screen opens; the home and the search have none. */
  readonly opened?: 'queue_opened' | 'case_opened';
  /** The fields of the ready screen that have a rule of their own, and mark themselves invalid. */
  readonly checkedFields?: readonly string[];
  /** What to fill so that an action is on, for the check that being offline switches it off. */
  readonly fill?: readonly Typed[];
  /** Why the screen has no action to switch off. A row with neither an action nor this fails. */
  readonly noAction?: string;
  /**
   * Text of the record drawn on the ready screen, which must not travel anywhere else (D-7); never
   * empty. A value written the same in the server's answer and on the screen is one text; one the
   * screen writes for a person (a date, a code) is both, so a record logged or sent as it came is
   * found too. None is a value the addresses carry (the page's own identifier).
   */
  readonly recordText: readonly RecordText[];
  /** The one address that may carry one of these texts: the link to that record, and only its path. */
  readonly recordLink?: { readonly text: string; readonly path: string };
}

/** `sent` as the server wrote it, `shown` as the screen writes it: neither may travel. */
export type RecordText = string | { readonly sent: string; readonly shown: string };

/** A field and what to type in it, or to choose when it is a list. */
export interface Typed {
  readonly field: string;
  readonly text: string;
}

const DIAGNOSIS_ONLY = REVIEWER_ME;
const withPermissions = (me: MeAnswer, permissions: readonly string[]): MeAnswer => {
  const body = me.body as { data: Record<string, unknown> };
  return { status: me.status, body: { ...body, data: { ...body.data, permissions } } };
};
const CREDENTIAL_ONLY = withPermissions(CREDENTIAL_REVIEWER_ME, ['credential.review.read']);
const HOME_ME = withPermissions(QUEUE_AGENT_ME, [
  'diagnostic.review.read',
  'credential.review.read',
  'dispatch.exception.read',
  'work-order.staff-read',
  'job-failure.read',
  'ops-queue.read',
  'ops-case.read',
  'risk.claim.read',
  'risk.complaint.read',
  'risk.incident.read',
]);

const queues = (cases: QueueStub['cases']) => (): Handler => {
  const stub = new QueueStub();
  stub.cases = cases;
  return stub.handler;
};
const QUEUE_CASES = [
  stubCase(1, 0),
  stubCase(2, 0, { state: 'ASSIGNED', assignee: AGENT_ID, version: 3 }),
  stubCase(3, 1, { state: 'ESCALATED' }),
];

const reviews = (filled: boolean) => (): Handler => {
  const stub = new ReviewStub();
  if (filled) {
    stub.reviews = [review(1)];
    stub.held = [
      {
        diagnostic_case_id: caseId(9),
        version: 1,
        hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'],
        usable: 1,
        arriving: 0,
        updated_at: '2026-11-20T09:00:00.000Z',
      },
    ];
  }
  // a credential-only person's access check reads the credential queue
  const credentials = new CredentialStub();
  return (request) =>
    request.path === '/api/v1/manage/technician-activation-reviews'
      ? credentials.handler(request)
      : stub.handler(request);
};

const credentials = (filled: boolean) => (): Handler => {
  const stub = new CredentialStub();
  if (filled) {
    stub.technicians = [technician(1, { status: 'SUSPENDED' }), technician(2)];
    stub.trades = [stubTrade()];
    stub.availability.set(technicianId(1), [stubWindow(28)]);
    stub.credentials = [credential(1, { status: 'VERIFYING' })];
    stub.blocks = [staffBlock(1)];
  }
  return stub.handler;
};

const dispatch = (filled: boolean) => (): Handler => {
  const stub = new DispatchStub();
  if (filled) stub.serviceRequests = [serviceRequest(1, { candidates: [stubCandidate(1)] })];
  return stub.handler;
};

const claims = (filled: boolean) => (): Handler => {
  const stub = new ClaimStub();
  if (filled) stub.claims = [stubClaim(1)];
  return stub.handler;
};

const complaints = (filled: boolean) => (): Handler => {
  const stub = new ComplaintStub();
  if (filled) {
    stub.complaints = [stubComplaint(1)];
    stub.problems = [stubProblem(1)];
    stub.incidents = [stubIncident(1)];
  }
  return stub.handler;
};

const payments = (filled: boolean) => (): Handler => {
  const stub = new PaymentStub();
  if (filled) {
    stub.payments = [
      stubPayment(1, {
        state: 'CAPTURED',
        capture: {
          id: '00009801-0000-4000-8000-000000000000',
          amount: usd(30000),
          captured_at: '2026-12-20T11:00:00.000Z',
        },
        reconciliation_items: [stubItem(1)],
      }),
    ];
    stub.payouts = [stubPayout(1)];
    stub.looseItems = [
      stubItem(2, { kind: 'UNMATCHED_REFUND' }),
      stubItem(3, { kind: 'PROVIDER_OUTCOME_UNKNOWN' }),
    ];
    stub.lost.set(itemId(3), { companyId: COMPANY_ID, look: 'NONE', repeat: 'STILL_UNCLEAR' });
  }
  return stub.handler;
};

const NOTE = 'Baseline note: the customer asked for a call.';
const opsCase = (): Handler => {
  const stub = new CaseStub();
  stub.noteByOther(NOTE);
  stub.timeline = [timelineEntry(1, 'fulfillment.match.failed', 'fulfillment')];
  stub.audit = [auditRow(1, 'ops_case', CASE_ID, 'ops-case.open')];
  return stub.handler;
};

const casePath = `/api/v1/manage/ops/cases/${CASE_ID}`;

export const SCREENS: readonly ScreenRow[] = [
  {
    page: '/ops',
    path: '/ops',
    heading: 'Operations',
    me: HOME_ME,
    refusedMe: undefined,
    handler: queues(QUEUE_CASES),
    ready: '[data-testid="queue-table"]',
    read: { match: /^\/api\/v1\/manage\/ops\/queues$/, report: 'queue_list_load_failed' },
    otherReads: [
      {
        match: /^\/api\/v1\/manage\/diagnostic-reviews$/,
        report: 'review_count_load_failed',
        admission: 1,
      },
    ],
    empty: { handler: queues([]), marker: '[data-testid="my-cases-empty"]' },
    noAction: 'it shows counts and links',
    recordText: [{ sent: '2026-11-11', shown: 'Nov 11, 2026' }],
  },
  {
    page: '/ops/queues/[queueId]',
    opened: 'queue_opened',
    path: `/ops/queues/${queueId(0)}`,
    heading: /^(Dispatch queue|Queue)$/,
    me: QUEUE_AGENT_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: queues(QUEUE_CASES),
    ready: '[data-case]',
    read: { match: /\/ops\/queues\/[^/]+\/cases$/, report: 'queue_load_failed' },
    empty: { handler: queues([]), marker: '[data-testid="queue-empty"]' },
    recordText: ['00001101', { sent: '2026-11-11', shown: 'Nov 11, 2026' }],
  },
  {
    page: '/ops/cases/[caseId]',
    opened: 'case_opened',
    path: `/ops/cases/${CASE_ID}`,
    heading: /^Case /,
    me: CASE_ADMIN_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: opsCase,
    ready: '[data-testid="case-state"]',
    read: { match: new RegExp(`^${casePath}$`), report: 'case_load_failed' },
    otherReads: [
      { match: new RegExp(`^${casePath}/manual-actions$`), report: 'manual_actions_load_failed' },
      { match: new RegExp(`^${casePath}/timeline$`), report: 'timeline_load_failed' },
      { match: new RegExp(`^${casePath}/sla-status$`), report: 'case_age_load_failed' },
      { match: /^\/api\/v1\/manage\/users$/, report: 'staff_list_load_failed' },
    ],
    recordText: [NOTE],
  },
  {
    page: '/ops/search',
    path: '/ops/search',
    heading: 'Search',
    me: QUEUE_AGENT_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: () => new SearchStub().handler,
    type: { field: '#ops-search-text', text: WO_ID, press: 'Search' },
    ready: '[data-kind="WORK_ORDER"]',
    recordText: [WO_ID, { sent: 'AUTHORIZED', shown: 'Authorized' }],
    // the found payment's own link, which the browser fetches ahead
    recordLink: { text: WO_ID, path: `/ops/payments/${WO_ID}` },
  },
  {
    page: '/ops/ai-review',
    opened: 'queue_opened',
    path: '/ops/ai-review',
    heading: 'AI review',
    me: REVIEWER_ME,
    refusedMe: CREDENTIAL_ONLY,
    handler: reviews(true),
    ready: '[data-section="queue"] tbody tr',
    read: {
      match: /^\/api\/v1\/manage\/diagnostic-reviews$/,
      report: 'review_load_failed',
      admission: 1,
    },
    otherReads: [{ match: /\/diagnostics\/held$/, report: 'review_load_failed' }],
    empty: { handler: reviews(false), marker: '[data-testid="queue-empty"]' },
    recordText: ['00000209', { sent: '2026-11-20', shown: 'Nov 20, 2026' }],
  },
  {
    page: '/ops/ai-review/[reviewId]',
    opened: 'case_opened',
    path: `/ops/ai-review/${reviewId(1)}`,
    heading: /^AI review /,
    me: REVIEWER_ME,
    refusedMe: CREDENTIAL_ONLY,
    handler: reviews(true),
    ready: '[data-section="facts"]',
    read: {
      match: /^\/api\/v1\/manage\/diagnostic-reviews$/,
      report: 'review_load_failed',
      admission: 1,
    },
    otherReads: [{ match: /\/safety-answers$/, report: 'review_load_failed' }],
    empty: { handler: reviews(false), marker: '[data-testid="not-in-queue"]' },
    recordText: ['00000201', { sent: '2026-11-01', shown: 'Nov 1, 2026' }],
    // the read of the answers of this case (G-HO-004-1)
    recordLink: {
      text: '00000201',
      path: `/api/v1/manage/diagnostics/${caseId(1)}/safety-answers`,
    },
  },
  {
    page: '/ops/credentials',
    opened: 'queue_opened',
    path: '/ops/credentials',
    heading: 'Credential review',
    me: ONBOARDING_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: credentials(true),
    ready: '[data-section="credential-queue"] tbody a:has-text("FIXTURE COMPANY ONE")',
    read: { match: /\/technician-activation-reviews$/, report: 'credential_load_failed' },
    empty: {
      handler: credentials(false),
      marker: '[data-testid="credential-queue-empty"]',
    },
    checkedFields: ['open-technician', 'open-company'],
    fill: [{ field: '#company-name', text: 'FIXTURE NEW COMPANY' }],
    // the company's code is in the address of the read of its name, so the name is what may not travel
    recordText: ['FIXTURE COMPANY ONE', { sent: '2026-11-12', shown: 'Nov 12, 2026' }],
  },
  {
    page: '/ops/credentials/[technicianId]',
    opened: 'case_opened',
    path: `/ops/credentials/${technicianId(1)}`,
    heading: /^(Technician |Profile started )/,
    me: ONBOARDING_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: credentials(true),
    ready: '[data-testid="technician-status"]',
    read: {
      match: new RegExp(`/technicians/${technicianId(1)}$`),
      report: 'credential_load_failed',
    },
    checkedFields: ['background-provider', 'skills-reason'],
    otherReads: [
      { match: /\/technicians\/[^/]+\/credentials$/, report: 'credential_load_failed' },
      { match: /\/contractors\/[^/]+\/credentials$/, report: 'credential_load_failed' },
      { match: /\/technicians\/[^/]+\/eligibility$/, report: 'credential_load_failed' },
      { match: /\/technicians\/[^/]+\/skills$/, report: 'credential_load_failed' },
      { match: /\/technicians\/[^/]+\/availability$/, report: 'credential_load_failed' },
      { match: /\/manage\/trades$/, report: 'credential_load_failed' },
      ...(['technician', 'contractor'] as const).flatMap((subjectType) => [
        { match: /\/eligibility-blocks$/, subjectType, report: 'credential_load_failed' },
        { match: /\/manual-overrides$/, subjectType, report: 'credential_load_failed' },
      ]),
    ],
    recordText: [
      { sent: 'FIXTURE_LICENCE_1', shown: 'Fixture licence 1' },
      'FIXTURE_BLOCKED',
      'FIXTURE_SKILL_ONE',
      { sent: '2026-12-28', shown: 'Dec 28, 2026' },
    ],
  },
  {
    page: '/ops/credentials/companies/[contractorId]',
    opened: 'case_opened',
    path: `/ops/credentials/companies/${contractorId(1)}`,
    heading: /^(Company |FIXTURE COMPANY)/,
    me: ONBOARDING_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: credentials(true),
    ready: '[data-section="company-technicians"] tbody tr',
    read: {
      match: new RegExp(`/contractors/${contractorId(1)}$`),
      report: 'credential_load_failed',
    },
    otherReads: [
      { match: /\/contractors\/[^/]+\/technicians$/, report: 'credential_load_failed' },
      { match: /\/contractors\/[^/]+\/credentials$/, report: 'credential_load_failed' },
      { match: /\/eligibility-blocks$/, report: 'credential_load_failed' },
      { match: /\/manual-overrides$/, report: 'credential_load_failed' },
    ],
    recordText: ['FIXTURE COMPANY ONE', { sent: '2026-11-11', shown: 'Nov 11, 2026' }],
  },
  {
    page: '/ops/dispatch',
    opened: 'queue_opened',
    path: '/ops/dispatch',
    heading: 'Dispatch exceptions',
    me: DISPATCHER_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: dispatch(true),
    ready: '[data-section="dispatch-list"] tbody tr',
    read: { match: /\/dispatch-exceptions$/, report: 'dispatch_load_failed' },
    empty: { handler: dispatch(false), marker: '[data-testid="dispatch-list-empty"]' },
    noAction: 'it lists requests; the commands are on the request page',
    checkedFields: ['open-request'],
    recordText: [
      { sent: 'FIXTURE_TRADE', shown: 'Fixture trade' },
      { sent: 'NO_ELIGIBLE_CANDIDATE', shown: 'No eligible technician was found' },
    ],
  },
  {
    page: '/ops/dispatch/[requestId]',
    opened: 'case_opened',
    path: `/ops/dispatch/${requestId(1)}`,
    heading: /^Request /,
    me: DISPATCHER_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: dispatch(true),
    ready: '[data-section="actions"]',
    read: { match: /\/service-requests\/[^/]+$/, report: 'dispatch_load_failed' },
    otherReads: [
      { match: /\/service-requests\/[^/]+\/candidates$/, report: 'dispatch_load_failed' },
      { match: /\/service-requests\/[^/]+\/work-orders$/, report: 'dispatch_load_failed' },
    ],
    recordText: [
      { sent: 'FIXTURE_TRADE', shown: 'Fixture trade' },
      { sent: 'NO_ELIGIBLE_CANDIDATE', shown: 'No eligible technician was found' },
      '00000501',
    ],
  },
  {
    page: '/ops/exceptions',
    opened: 'queue_opened',
    path: '/ops/exceptions',
    heading: 'Service exceptions',
    me: meWith(['work-order.staff-read', 'job-failure.read', 'ops-case.read']),
    refusedMe: DIAGNOSIS_ONLY,
    handler: () => new ExceptionsStub().handler,
    ready: '[data-list="job-failures"] tbody tr',
    read: { match: /\/needs-person-records$/, report: 'needs_person_load_failed' },
    otherReads: [
      { match: /\/refused-completions$/, report: 'refused_completions_load_failed' },
      { match: /\/unconfirmed-rejection-paths$/, report: 'rejection_paths_load_failed' },
      { match: /\/ended-assignment-work-orders$/, report: 'ended_assignments_load_failed' },
      { match: /\/job-failures$/, report: 'job_failures_load_failed' },
    ],
    empty: {
      handler: () => new ExceptionsStub().handler,
      marker: '[data-testid="ended-assignments-empty"]',
    },
    noAction: 'it only reads: each record is resolved from its case',
    recordText: [{ sent: 'OUTBOX_DISPATCH_FAILED', shown: 'Outbox dispatch failed' }],
  },
  {
    page: '/ops/claims',
    opened: 'queue_opened',
    path: '/ops/claims',
    heading: 'Claims',
    me: CLAIMS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: claims(true),
    ready: '[data-section="claim-list"] tbody tr',
    read: { match: /\/manage\/claims$/, report: 'claim_load_failed' },
    empty: { handler: claims(false), marker: '[data-testid="claim-list-empty"]' },
    checkedFields: ['claim-incident', 'claim-work-order', 'open-claim-id'],
    fill: [{ field: '#claim-work-order', text: workOrderId(1) }],
    recordText: ['00000601', { sent: '2026-11-21', shown: 'Nov 21, 2026' }],
  },
  {
    page: '/ops/claims/[claimId]',
    opened: 'case_opened',
    path: `/ops/claims/${claimId(1)}`,
    heading: /^Claim /,
    me: CLAIMS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: claims(true),
    ready: '[data-testid="claim-status"]',
    read: { match: /\/manage\/claims\/[^/]+$/, report: 'claim_load_failed' },
    checkedFields: ['claim-evidence-reference'],
    recordText: ['00000601', '00000301'],
  },
  {
    page: '/ops/complaints',
    opened: 'queue_opened',
    path: '/ops/complaints',
    heading: 'Complaints',
    me: PROBLEMS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: complaints(true),
    type: { field: '#complaint-lookup', text: workOrderId(1) },
    ready: '[data-section="complaint-list"] tbody tr',
    read: { match: /\/manage\/complaints$/, report: 'complaint_load_failed' },
    otherReads: [{ match: /\/customer-concerns$/, report: 'reported_problems_load_failed' }],
    empty: { handler: complaints(false), marker: '[data-testid="complaint-list-empty"]' },
    checkedFields: ['complaint-lookup', 'complaint-work-order', 'open-complaint-id'],
    fill: [
      { field: '#complaint-work-order', text: workOrderId(1) },
      { field: '#complaint-subject', text: 'WORK_ORDER' },
      { field: '#complaint-category', text: 'LATE_OR_NO_SHOW' },
    ],
    recordText: [
      { sent: 'LATE_OR_NO_SHOW', shown: 'Arrived late or did not come' },
      'The tap still drips after visit 1.',
    ],
  },
  {
    page: '/ops/complaints/[complaintId]',
    opened: 'case_opened',
    path: `/ops/complaints/${complaintId(1)}`,
    heading: /^Complaint /,
    me: COMPLAINTS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: complaints(true),
    ready: '[data-testid="complaint-status"]',
    read: { match: /\/manage\/complaints\/[^/]+$/, report: 'complaint_load_failed' },
    recordText: [{ sent: 'LATE_OR_NO_SHOW', shown: 'Arrived late or did not come' }],
  },
  {
    page: '/ops/incidents',
    opened: 'queue_opened',
    path: '/ops/incidents',
    heading: 'Incidents',
    me: COMPLAINTS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: complaints(true),
    type: { field: '#incident-lookup', text: workOrderId(1) },
    ready: '[data-section="incident-list"] tbody tr',
    read: { match: /\/manage\/incidents$/, report: 'incident_load_failed' },
    empty: { handler: complaints(false), marker: '[data-testid="incident-list-empty"]' },
    checkedFields: ['incident-lookup', 'incident-work-order'],
    fill: [
      { field: '#incident-work-order', text: workOrderId(1) },
      { field: '#incident-reason', text: 'WATER_DAMAGE' },
      { field: '#incident-occurred', text: '2026-11-21T09:00' },
    ],
    recordText: [{ sent: 'WATER_DAMAGE', shown: 'A leak or flooding during the service' }],
  },
  {
    page: '/ops/incidents/[incidentId]',
    opened: 'case_opened',
    path: `/ops/incidents/${incidentId(1)}`,
    heading: /^Incident /,
    me: COMPLAINTS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: complaints(true),
    ready: '[data-testid="incident-status"]',
    read: { match: /\/manage\/incidents\/[^/]+$/, report: 'incident_load_failed' },
    noAction: 'an incident has no further step',
    recordText: [{ sent: 'WATER_DAMAGE', shown: 'A leak or flooding during the service' }],
  },
  {
    page: '/ops/payments',
    opened: 'queue_opened',
    path: '/ops/payments',
    heading: 'Payments',
    me: PAYMENTS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: payments(true),
    ready: '[data-section="open-items"] tbody tr',
    read: { match: /\/manage\/reconciliation-items$/, report: 'payment_load_failed' },
    otherReads: [{ match: /\/ops\/queues$/, report: 'payment_load_failed' }],
    empty: { handler: payments(false), marker: '[data-testid="open-items-empty"]' },
    checkedFields: ['open-payment-id', 'open-payout-id'],
    fill: [
      {
        field: `[id="close-${itemId(2)}-reason"]`,
        text: 'Looked at the provider: a refund made there',
      },
    ],
    // not the payment's identifier: its link names it, and the browser fetches that page ahead
    recordText: [{ sent: '2026-12-21', shown: 'Dec 21, 2026' }],
  },
  {
    page: '/ops/payments/[paymentId]',
    opened: 'case_opened',
    path: `/ops/payments/${paymentId(1)}`,
    heading: /^Payment /,
    me: PAYMENTS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: payments(true),
    ready: '[data-testid="payment-state"]',
    read: { match: /\/manage\/payments\/[^/]+$/, report: 'payment_load_failed' },
    checkedFields: ['payment-refund-amount'],
    fill: [
      { field: '#payment-refund-amount', text: '50.00' },
      { field: '#payment-refund-reason', text: 'Checked the finished work' },
    ],
    recordText: ['00009600', { sent: '2026-12-21', shown: 'Dec 21, 2026' }],
  },
  {
    page: '/ops/payments/payouts/[payoutId]',
    opened: 'case_opened',
    path: `/ops/payments/payouts/${payoutId(1)}`,
    heading: /^Payout /,
    me: PAYMENTS_ME,
    refusedMe: DIAGNOSIS_ONLY,
    handler: payments(true),
    ready: '[data-testid="payout-state"]',
    read: { match: /\/manage\/payouts\/[^/]+$/, report: 'payment_load_failed' },
    otherReads: [{ match: /\/manage\/payments\/[^/]+$/, report: 'payment_load_failed' }],
    fill: [{ field: '#payout-release-reason', text: 'Checked the finished work' }],
    recordText: ['00009600', { sent: '2026-12-20', shown: 'Dec 20, 2026' }],
  },
];
