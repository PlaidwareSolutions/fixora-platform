import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Source scans of the application (AC-07, AC-10, AC-11). Lexical and deliberately blunt: they catch
 * a new use of browser storage, a hand-rolled HTTP call, a role literal or a vendor name before a
 * reviewer has to.
 */
const SRC = join(import.meta.dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== 'test-services.tsx'
      ? [path]
      : [];
  });
}

/**
 * Every component file under `app/` except the root layout (which loads the configuration on the
 * server): a page, a nested layout, a template, an error or loading file. Each must be a client
 * component with no data.
 */
const PAGES = files(join(SRC, 'app'))
  .filter((path) => path.endsWith('.tsx') && path !== join(SRC, 'app', 'layout.tsx'))
  .map((path) => ({ path: path.slice(SRC.length + 1), text: readFileSync(path, 'utf8') }));

const SOURCES = files(SRC).map((path) => ({
  path: path.slice(SRC.length + 1),
  text: readFileSync(path, 'utf8'),
}));

/** Matches of `pattern` per file, comments stripped so prose does not trip a scan. */
function hits(pattern: RegExp, allowed?: RegExp): string[] {
  return SOURCES.filter(({ text }) => {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    return pattern.test(allowed === undefined ? code : code.replace(allowed, ''));
  }).map(({ path }) => path);
}

/** The synthetic test records (each `fixtures.ts` under lib), imported by tests only (scanned below). */
const notFixture = (path: string): boolean => !/(^|\/)fixtures\.ts$/.test(path);

describe('source scans', () => {
  it.each([
    ['ops/ai-review', 'DiagnosisReviewOnly', 2],
    ['ops/credentials', 'CredentialReviewOnly', 3],
    ['ops/dispatch', 'DispatchExceptionsOnly', 2],
    // FIX-OPSW-002 D-8: one page so far (the case page is FIX-OPSW-010's)
    ['ops/queues', 'QueuesOnly', 1],
    // FIX-OPSW-008 D-1: the exceptions, one payment, one payout
    ['ops/payments', 'PaymentsOnly', 3],
  ] as const)(
    'every page under app/%s wraps its whole screen in %s, and never in another gate (founder round 32)',
    (dir, gate, least) => {
      const others = [
        'DiagnosisReviewOnly',
        'CredentialReviewOnly',
        'DispatchExceptionsOnly',
        'QueuesOnly',
        'PaymentsOnly',
      ].filter((g) => g !== gate);
      const pages = PAGES.filter(
        ({ path }) => path.startsWith(`app/${dir}/`) && path.endsWith('/page.tsx'),
      );
      expect(pages.length).toBeGreaterThanOrEqual(least);
      for (const { path, text } of pages) {
        const code = text.replace(/\/\*[\s\S]*?\*\//g, '');
        expect(code, path).toContain(`import { ${gate} } from`);
        expect(code, path).toContain("components/require-permission'");
        // the component returns exactly one gate element with the screen inside it
        expect(code, path).toMatch(
          new RegExp(`return \\(\\s*<${gate}>[\\s\\S]*</${gate}>\\s*\\);`),
        );
        for (const other of others) expect(code, path).not.toContain(other);
      }
    },
  );

  it('D-9: every use of the signed-in person and of the second-person words on a payment page is listed', () => {
    // a step that needs a second person is shown to everybody, and the server refuses (FIX-OPSW-008 box 2);
    // every line counts, so an alias, a helper that is given the person or a set that is asked is seen as well
    const uses = /^.*(?:userId|SECOND_PERSON_NEEDED|proposed_by_you).*$/gm;
    const found = SOURCES.filter(
      ({ path }) => /^(components|lib)\/payments\//.test(path) && notFixture(path),
    ).flatMap(({ path, text }) =>
      [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(uses)]
        .map((m) => m[0].trim())
        .filter((line) => !line.startsWith('//'))
        .map((line) => `${path.replace(/^.*\//, '')}: ${line}`),
    );
    expect(found).toEqual([
      // who proposed it, in a sentence; and the sentence beside a button that stays
      'kept-hold.tsx: proposal: { decision, reason, proposed_by_you: mine },',
      "kept-hold.tsx: proposal.confirm_refusal === 'SECOND_PERSON_NEEDED' ? (",
      // the name of who closed an item: "you", or another staff member
      'payment-workbench.tsx: const person = (id: string, userId: string | undefined): string =>',
      "payment-workbench.tsx: id === userId ? 'you' : `staff member ${shortRef(id)}`;",
      'payment-workbench.tsx: const { userId } = useShell();',
      'payment-workbench.tsx: : ` by ${person(item.resolved_by_user_id, userId)}`}',
      // whose unanswered press is kept over a reload (D-15)
      'payment-workbench.tsx: const { permissions = [], userId } = useShell();',
      'payment-workbench.tsx: const asker: Asker | undefined = userId === undefined ? undefined : { person: userId, keys };',
      'payment-workbench.tsx: const held = userId === undefined ? undefined : keys.readRefund(userId, payment.id);',
      'payout-workbench.tsx: const { permissions = [], userId } = useShell();',
      'payout-workbench.tsx: const asker: Asker | undefined = userId === undefined ? undefined : { person: userId, keys };',
      'payout-workbench.tsx: const kept = userId === undefined ? undefined : keys.read(userId, payout.id);',
      // one more sentence beside "Send the same again", whose button stays
      'payout-workbench.tsx: const askedFirst = sameAgain && request.asked_by_user_id === userId;',
      'payout-workbench.tsx: const { userId } = useShell();',
      'payout-workbench.tsx: if (userId !== undefined) releaseKeys.reconcile(userId, payout);',
      'payout-workbench.tsx: [userId],',
      // the words of the server's refusal
      'refusals.ts: SECOND_PERSON_NEEDED: entry(',
      'refusals.ts: SECOND_PERSON_NEEDED: entry(',
    ]);
  });

  it('no application module imports the test fixtures', () => {
    expect(hits(/from '\.{1,2}\/(?:[a-z-]+\/)*fixtures'/)).toEqual([]);
  });

  it('finds the sources it is meant to scan', () => {
    expect(SOURCES.length).toBeGreaterThan(10);
  });

  it('every screen heading has its browser title beside it, and the layout sets none (G-OPSW-015-3)', () => {
    // the root error page replaces the layout and its services: it writes its own title
    const own = SOURCES.filter(({ path }) => path !== 'app/global-error.tsx');
    const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;
    const headed = own.filter(({ text }) => /<h1[\s>]/.test(text));
    expect(headed.length).toBeGreaterThan(3);
    for (const { path, text } of headed) {
      expect(count(text, /<PageTitle /g), path).toBe(count(text, /<h1[\s>]/g));
    }
    expect(own.filter(({ text }) => /<title|document\.title/.test(text))).toEqual([]);
    const layout = SOURCES.find(({ path }) => path === 'app/layout.tsx')?.text ?? '';
    expect(layout).toContain('export const metadata');
    expect(layout).not.toMatch(/^\s*title:/m);
  });

  it('every component file under app/ except the root layout is a client component, not async, with no data import (review M6)', () => {
    expect(PAGES.length).toBeGreaterThan(0);
    for (const { path, text } of PAGES) {
      expect(text.startsWith("'use client'"), path).toBe(true);
      expect(text.includes('export default async function'), path).toBe(false);
      expect(/from '\.\.?\/.*(lib\/|api)|@fixora\/api-client|fetch\(/.test(text), path).toBe(false);
    }
  });

  it('uses no browser storage and writes no cookie, except handing the tab storage to the provider and one kept payout request (FIX-OPSW-008 D-15)', () => {
    expect(hits(/localStorage|indexedDB|document\.cookie|cookieStore/)).toEqual([]);
    // the tab's sessionStorage is touched in two places: the composition root hands it to the provider,
    // and (FIX-OPSW-008 D-15) one module keeps the request code of a payout release with no answer yet
    expect(hits(/sessionStorage/)).toEqual(['lib/app-context.tsx', 'lib/payments/release-keys.ts']);
    expect(hits(/setItem\(['A-Z]/)).toEqual(['lib/payments/release-keys.ts']);
  });

  it('makes no HTTP call of its own: the generated client is the only transport', () => {
    expect(
      hits(/\bfetch\s*\(|XMLHttpRequest|axios|navigator\.sendBeacon|new WebSocket|EventSource/),
    ).toEqual([]);
  });

  it('names every operation it calls as a single-quoted literal, so the scans above see them all (2a review)', () => {
    // the session-limit wrapper, which passes its caller's arguments through, is in the shared
    // shell since FIX-SEC-005 Part 2b and scanned there (packages/staff-shell/src/source-scan.test.ts)
    const loose = SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(/\.call\(([\s\S]{0,40})/g)]
        .filter((m) => !/^\s*'[A-Za-z0-9]+'/.test(m[1] ?? ''))
        .map((m) => `${path}:${(m[1] ?? '').trim().split(/\s/)[0] ?? ''}`),
    );
    expect(loose).toEqual([]);
  });

  it('calls exactly the operations of the shell, the review screens, (FIX-OPSW-007) the credential review screens, (FIX-OPSW-006) the dispatch screens, (FIX-OPSW-002) the queue screens, (FIX-OPSW-010) the case workspace and (FIX-OPSW-011) the service-exception lists and (FIX-OPSW-003) the search and (FIX-OPSW-004) the timeline and (FIX-OPSW-012) the audit trails and (FIX-OPSW-013) the case age and (FIX-OPSW-009) the claims, complaints and incidents and (FIX-OPSW-008) the payments, only from lib/ (AC-11; the admission check reads the queue, FIX-SEC-004 D7)', () => {
    const calls = SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(/\.call\(\s*'([A-Za-z0-9]+)'/g)].map((m) => `${path}:${m[1] ?? ''}`),
    ).sort();
    const credentials = [
      'activateTechnician',
      'approveTechnician',
      'confirmOnboardingStep',
      'confirmPaymentReadiness',
      // Part 2: the onboarding legs around the review
      'createContractor',
      'createEligibilityBlock',
      'getContractor',
      'getTechnicianAvailability',
      'getTechnicianSkills',
      'inviteToOrganization',
      'listTechnicians',
      'listTradesWithSkills',
      'overrideTechnicianAvailability',
      'reviseTechnicianSkills',
      'revokeOrganizationInvitation',
      'getCredentialEvidence',
      'getEligibilityBlocks',
      'getOverrideHistory',
      'getTechnician',
      'getTechnicianEligibility',
      'listContractorCredentials',
      'listTechnicianActivationReview',
      'listTechnicianCredentials',
      'overrideEligibilityBlock',
      'recordBackgroundCheck',
      'rejectCredential',
      'rejectTechnician',
      'startCredentialVerification',
      'suspendTechnician',
      'verifyCredential',
    ].map((operation) => `lib/credentials/credential-api.ts:${operation}`);
    const queues = ['assignOpsCase', 'listOpsQueueCases', 'listOpsQueues'].map(
      (operation) => `lib/queues/queues-api.ts:${operation}`,
    );
    const cases = [
      'addOpsCaseNote',
      'assignOpsCase',
      'authorizeOpsManualAction',
      'closeOpsCase',
      'escalateOpsCase',
      'executeOpsManualAction',
      'getOpsCase',
      'getOpsCaseManualActions',
      'listUsers',
      'proposeOpsManualAction',
      'resolveOpsCase',
    ].map((operation) => `lib/cases/case-api.ts:${operation}`);
    const dispatch = [
      'askHomeowner',
      'assignTechnician',
      'closeServiceRequestBeforeWork',
      'escalateManualDispatch',
      'generateMatchCandidates',
      'getDispatchRequest',
      'getMatchCandidates',
      'listOpenDispatchExceptions',
      'listTechniciansForRequest',
      'listWorkOrdersForServiceRequestAsStaff',
      'offerJob',
      'recordHomeownerContact',
      'startMatching',
      'takeOverServiceRequest',
    ].map((operation) => `lib/dispatch/dispatch-api.ts:${operation}`);
    // FIX-OPSW-011 Part 2: the service-exception lists, reads only
    const exceptions = [
      'listEndedAssignmentWorkOrders',
      'listJobFailures',
      'listNeedsPersonRecords',
      'listOpenCustomerConcerns',
      'listRefusedCompletions',
      'listUnconfirmedRejectionPaths',
    ].map((operation) => `lib/exceptions/exceptions-api.ts:${operation}`);
    // FIX-OPSW-009: two reads and seven commands, one literal call each
    const claims = [
      'closeClaim',
      'decideClaim',
      'getClaim',
      'listClaims',
      'openClaim',
      'recordClaimEvidence',
      'startClaimRemediation',
      'submitClaimForReview',
      'withdrawClaim',
    ].map((operation) => `lib/claims/claim-api.ts:${operation}`);
    // FIX-OPSW-009 Part 2: two reads and six commands, then two reads and one command
    const complaints = [
      'closeComplaint',
      'getComplaint',
      'listComplaints',
      'openComplaint',
      'proposeComplaintResolution',
      'resolveComplaint',
      'startComplaintInvestigation',
      'triageComplaint',
    ].map((operation) => `lib/complaints/complaint-api.ts:${operation}`);
    const incidents = ['getIncident', 'listIncidents', 'openIncident'].map(
      (operation) => `lib/incidents/incident-api.ts:${operation}`,
    );
    // FIX-OPSW-008: five reads and twenty commands of Commerce, one literal call each (the retired
    // `capturePayment` is not among them)
    const payments = [
      'capturePaymentV2',
      'checkCaptureAgain',
      'checkPaymentDisputes',
      'evaluatePayoutEligibility',
      'getPaymentAsStaff',
      'getPayoutAsStaff',
      'listReconciliationItems',
      'listUnreadableProviderEvents',
      'reconcilePayment',
      'reconcilePayout',
      'refundPayment',
      'releasePayout',
      'repeatPayoutRelease',
      'startPayoutAgain',
      'resolveReconciliationItem',
      'resolveUnmatchedReconciliationItem',
      'settleReconciliationItemOutside',
      'recoverCustomerRecord',
      'recoverPayeeAccount',
      'getPayeeSetup',
      'startPayeeOnboarding',
      'renewPayeeOnboardingAddress',
      'retryDeclinedCapture',
      'retryDeclinedRefund',
      'retryFailedPayout',
      'withdrawUnsentRefund',
      'proposeRefundOutside',
      'confirmRefundOutside',
      'withdrawRefundOutside',
      'getKeptHoldOptions',
      'freeKeptHold',
      'proposeKeptHoldCharge',
      'confirmKeptHoldCharge',
      'withdrawKeptHoldCharge',
    ].map((operation) => `lib/payments/payment-api.ts:${operation}`);
    expect(calls).toEqual(
      [
        'lib/load-access.ts:getCurrentUserContext',
        'lib/load-access.ts:listHumanReviewQueue',
        // founder round 32: a credential-only person's admission read is the credential queue
        'lib/load-access.ts:listTechnicianActivationReview',
        'lib/review/review-api.ts:closeWithSafetyGuidance',
        'lib/review/review-api.ts:completeHumanReview',
        'lib/review/review-api.ts:concludeHeldCaseWithResult',
        'lib/review/review-api.ts:getDiagnosticEvidence',
        'lib/review/review-api.ts:getSafetyAnswers',
        'lib/review/review-api.ts:listHeldCases',
        'lib/review/review-api.ts:listHumanReviewQueue',
        'lib/review/review-api.ts:routeHeldCaseToReview',
        'lib/review/review-api.ts:startHumanReview',
        ...credentials,
        // FIX-OPSW-007 Part 2: the credential case link, one command
        'lib/credentials/case-link.ts:createOpsCase',
        // FIX-OPSW-006 Part 2: the dispatch case link, one command
        'lib/dispatch/case-link.ts:createOpsCase',
        ...dispatch,
        ...queues,
        ...cases,
        ...exceptions,
        // FIX-OPSW-003: the operational search, one POST read
        'lib/search/search-api.ts:searchOperationalEntities',
        // FIX-OPSW-004: the case's unified timeline, one read (a projection)
        'lib/cases/timeline.ts:getOpsCaseTimeline',
        // FIX-OPSW-012: the audit trails of a case, one read (administrators only)
        'lib/cases/audit-history.ts:listAuditEvents',
        // FIX-OPSW-013: the case's age, one read
        'lib/cases/case-age.ts:getOpsCaseSlaStatus',
        // FIX-OPSW-009: the claims list and the claim workbench (Trust & Risk staff routes)
        ...claims,
        // FIX-OPSW-009 Part 2: the complaint and incident screens (Trust & Risk staff routes)
        ...complaints,
        ...incidents,
        ...payments,
      ].sort(),
    );
  });

  it('keeps an evidence link out of every file but the two evidence components (AC-04, AC-15; FIX-OPSW-007 AC-3)', () => {
    const holders = [
      'components/credentials/credential-evidence.tsx',
      'components/review/evidence-panel.tsx',
    ];
    expect(
      hits(/read_url/)
        .filter(notFixture)
        .sort(),
    ).toEqual(holders);
    // and each keeps it in component state: no storage, no address, no log, no report
    for (const holder of holders) {
      const text = SOURCES.find(({ path }) => path === holder)?.text;
      expect(text, holder).toBeDefined();
      expect(
        /reporter|report\(|history\.|location\.|navigator\.|Storage/.test(text ?? ''),
        holder,
      ).toBe(false);
    }
  });

  it('keeps the one-time invitation link in the module that splits it off and the panel that shows it (FIX-OPSW-007 Part 2)', () => {
    expect(hits(/acceptance_link/)).toEqual(['lib/credentials/invitation.ts']);
    expect(hits(/linkToShow/).sort()).toEqual([
      'components/credentials/invitation-panel.tsx',
      'lib/credentials/invitation.ts',
    ]);
    for (const holder of [
      'components/credentials/invitation-panel.tsx',
      'lib/credentials/invitation.ts',
    ]) {
      const text = SOURCES.find(({ path }) => path === holder)?.text ?? '';
      expect(text, holder).not.toBe('');
      expect(
        /reporter|report\(|history\.|location\b|Storage|useDraft|drafts\b|<a |href/.test(text),
        holder,
      ).toBe(false);
    }
  });

  it('keeps a company’s one-time setup address in the module that reads it and the panel that shows it (FIX-OPSW-008 L-6)', () => {
    expect(hits(/onboarding\.url|valid_until: |\{ onboarding/)).toEqual([
      'lib/payments/setup-address.ts',
    ]);
    expect(hits(/setupAddressOf/).sort()).toEqual([
      'components/payments/setup-address.tsx',
      'lib/payments/setup-address.ts',
    ]);
    for (const holder of [
      'components/payments/setup-address.tsx',
      'lib/payments/setup-address.ts',
    ]) {
      const text = SOURCES.find(({ path }) => path === holder)?.text ?? '';
      expect(text, holder).not.toBe('');
      expect(
        /reporter|report\(|history\.|location\b|Storage|useDraft|drafts\b|<a |<Link|href/.test(
          text,
        ),
        holder,
      ).toBe(false);
    }
  });

  it('keeps the typed licence and policy detail in the credential evidence component only (OD-SUP-007-01 A; FIX-OPSW-007 D-6)', () => {
    expect(
      hits(
        /license_number|policy_number|carrier_name|issuing_authority|jurisdiction|typed_detail/,
      ).filter(notFixture),
    ).toEqual(['components/credentials/credential-evidence.tsx']);
  });

  it('reports no id, code, note, link or guidance reference (AC-15)', () => {
    const reporting = SOURCES.filter(({ text }) => text.includes('reporter.report('));
    expect(reporting.length).toBeGreaterThan(0);
    for (const { path, text } of reporting) {
      for (const call of text.matchAll(/reporter\.report\(\{[\s\S]*?\}\);/g)) {
        // the route literal ('/ops/credentials') is a path, not data
        expect(call[0].replace(/'\/ops[a-z/-]*'/g, "''"), path).not.toMatch(
          /review_id|reviewId|caseId|case_id|entry\.|notes|guidance|code[^r]|read_url|assets|technician|credential[^_]|blockId|reason[^_]|typed/,
        );
      }
    }
  });

  it('never renders raw HTML or a server message (AC-14)', () => {
    expect(hits(/dangerouslySetInnerHTML|innerHTML/)).toEqual([]);
    // the failure message is presentation text of the server: the screens read the code only
    expect(hits(/failure\.message|\.message\b/)).toEqual([]);
  });

  it('puts no credential, token or session value in a URL, a log or a template string', () => {
    expect(hits(/console\.(log|debug|warn|error|info|table|dir|trace)\b/)).toEqual([]);
    expect(hits(/\?(token|session|jwt|code)=/i)).toEqual([]);
    expect(
      hits(/router\.(push|replace)|window\.location\.(href|assign|replace)|location\.search/),
    ).toEqual([]);
  });

  it('holds no role name: who is staff comes from the server, as a permission', () => {
    // G-FUL-002-1, Q7a: the server's own names around a try to reach the customer, and around the
    // question in the app of G-ID-009-4 (codes, fields, operations and their types). None is a role, and a role name beside one is still found.
    const contactNames =
      /\bHOMEOWNER_(?:ASKED|DID_NOT_ASK)\b|\bhomeowner_(?:contacts|question|wish)\b|\b(?:askHomeowner|AskHomeownerResponse|recordHomeownerContact|RecordHomeownerContactRequest|HomeownerContactsResponse)\b/g;
    const roleName =
      /platform_admin|ops_agent|ai_reviewer|finance_operator|market_admin|risk_claims_operator|homeowner/i;
    // FIX-OPSW-010 D-2 (G-OPS-002-3 A): the assignee picker's read filter, the one exception. It
    // decides which users the picker lists, never what anyone may do; `seed.contract.test.ts` ties it
    // to the roles the seed grants the case keys.
    // FIX-OPSW-011: Service Execution's close reason `HOMEOWNER_CANCELLED_MID_VISIT` is a reason
    // code, not a role; its one line is another allowed match.
    expect(hits(roleName, contactNames).sort()).toEqual([
      'lib/cases/case-api.ts',
      'lib/reason-codes.ts',
    ]);
    const linesOf = (path: string): string[] =>
      (SOURCES.find((source) => source.path === path)?.text ?? '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((line) => roleName.test(line))
        .map((line) => line.trim());
    expect(linesOf('lib/cases/case-api.ts')).toEqual([
      "export const PICKER_ROLE_KEYS = Object.freeze(['ops_agent', 'platform_admin'] as const);",
    ]);
    expect(linesOf('lib/reason-codes.ts')).toEqual([
      "option('HOMEOWNER_CANCELLED_MID_VISIT', 'Homeowner cancelled mid-visit'),",
    ]);
  });

  it('reads and formats money in one module, never through a binary number (FIX-OPSW-008 D-7)', () => {
    expect(hits(/from '@fixora\/money'/).sort()).toEqual([
      'lib/payments/money.ts',
      'lib/payments/payment-api.ts',
    ]);
    const amounts = SOURCES.filter(({ path }) => path.includes('payments/') && notFixture(path));
    expect(amounts.length).toBeGreaterThan(8);
    for (const { path, text } of amounts) {
      expect(text, path).not.toMatch(/amount_minor|parseFloat|toFixed|Number\(|\/ 100\b/);
    }
  });

  it('names no vendor outside the composition and configuration modules', () => {
    expect(hits(/stytch/i).sort()).toEqual([
      'lib/public-config.ts',
      'lib/server-settings.ts',
      'lib/server/staff-session.ts',
      'lib/settings.ts',
      'lib/sign-in-provider.ts',
    ]);
  });

  it('never loads the vendor browser SDK adapter: the session is held by the server (FIX-SEC-005 AC-11)', () => {
    expect(hits(/@fixora\/auth-client\/stytch|@stytch\//)).toEqual([]);
    expect(hits(/@fixora\/auth-client\/server-session/)).toEqual(['lib/sign-in-provider.ts']);
  });

  it('forwards exactly the operations the app calls, and nothing else (FIX-SEC-005 D8)', async () => {
    const called = new Set(
      SOURCES.flatMap(({ text }) =>
        // a call, or (FIX-OPSW-014) a stream opened
        [...text.matchAll(/\.(?:call|openStatusStream)\(\s*'([A-Za-z0-9]+)'/g)].map(
          (m) => m[1] ?? '',
        ),
      ),
    );
    const { FORWARDED_OPERATION_IDS } = await import('./server/forwarded-operations');
    expect([...FORWARDED_OPERATION_IDS].sort()).toEqual([...called].sort());
  });

  it('live refresh has no timer and shows nothing a notice carried (FIX-OPSW-014 D-6, D-7)', () => {
    const text = SOURCES.find((source) => source.path === 'lib/use-live-refresh.ts')?.text ?? '';
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toBe('');
    expect(code).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|requestIdleCallback/);
    // the app's timers: the clock on screen, two links that expire, and the one that reads: the home's
    // own reread (G-OPS-004-10 D-7)
    expect(hits(/setInterval\(/)).toEqual(['lib/use-now.ts']);
    expect(hits(/setTimeout\(/).sort()).toEqual([
      'components/credentials/credential-evidence.tsx',
      'components/review/evidence-panel.tsx',
      'lib/queues/use-home-queues.ts',
    ]);
    // the reader hands over the event's kind only; nothing here reads a version or a resource
    expect(code).not.toMatch(/\.version|\.resource|\.data\b/);
    // the streams are opened in three places, each through the hook
    expect(hits(/openStatusStream\(/).sort()).toEqual([
      'components/cases/case-workspace.tsx',
      'components/queues/queue-overview.tsx',
      'components/queues/queue-page.tsx',
    ]);
  });

  it('the server composition is reached only from the server route handlers and the settings loader', () => {
    expect(hits(/server\/staff-session'/).sort()).toEqual([
      'app/api/v1/[...path]/route.ts',
      'app/session/[[...action]]/route.ts',
    ]);
    expect(hits(/@fixora\/platform-auth/).sort()).toEqual([
      'lib/server-settings.ts',
      'lib/server/forwarded-operations.ts',
      'lib/server/staff-session.ts',
    ]);
  });
});
