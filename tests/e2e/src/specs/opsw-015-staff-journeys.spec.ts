import type { Browser, Locator, Page } from '@playwright/test';

import {
  OPERATIONS_ORIGIN,
  type StaffProvider,
  type TestPrincipal,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintOpsAgent,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedActiveTechnicians,
  seedContractorAdmin,
  seedOffers,
  seedVisit,
  registerFor,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * FIX-OPSW-015, section 22 item 3, on this machine: the primary journeys of the Operations
 * specification (section 7) on the built app, the real E2E API and PostgreSQL. No request is
 * intercepted and no answer is stubbed; the identity provider's backend alone is a stand-in, as in
 * every spec. Here: resolve a dispatch exception (2), review a credential (3), and a complaint that
 * becomes a claim (5). The AI review (1) is in `mgmt-015-staff-journeys.spec.ts`, the payment
 * exception (4) in `vs-007-payment-payout.spec.ts`. Each ends with its entries in the audit history
 * (item 5). It is not the Staging run.
 *
 * The complaint categories and claim outcomes are undecided (OD-W6-15, OD-W6-16): the lists here are
 * test data, put in use through the real two-person routes and retired at the end.
 */
test.describe('the Operations journeys on the real API', () => {
  test.setTimeout(180_000);
  let provider: StaffProvider;

  test.beforeAll(async () => {
    provider = await startStaffProvider();
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });
  test.afterAll(async () => {
    await retireSchedulingFixture();
    await provider.close();
  });

  async function signedIn(browser: Browser, staff: TestPrincipal, path: string): Promise<Page> {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${OPERATIONS_ORIGIN}${path}`);
    const account = provider.accountOf(staff);
    await page.getByLabel('Work email').fill(account.email);
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await page.getByLabel('The code we emailed you').fill(account.code);
    await page.getByRole('button', { name: 'Continue' }).click();
    return page;
  }

  const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
  async function confirm(page: Page, id: string): Promise<void> {
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
    await panel(page, id)
      .getByRole('button', { name: /^Confirm: / })
      .click();
  }
  const idOf = async (person: TestPrincipal): Promise<string> =>
    data<{ user_id: string }>(await api(person, 'GET', '/me'), 200, 'getMe').user_id;

  /** What was done to one record, oldest first, each with who did it; reads are left out. */
  async function history(
    type: string,
    recordId: string,
  ): Promise<readonly (readonly [string, string])[]> {
    const { audit_events: entries } = data<{
      audit_events: { action: string; actor_id: string | null; occurred_at: string }[];
    }>(
      await api(
        await mintPlatformAdmin(),
        'GET',
        `/manage/audit?resource_type=${type}&resource_id=${recordId}`,
      ),
      200,
      'listAuditEvents',
    );
    return entries
      .filter((entry) => !entry.action.endsWith('.read'))
      .map((entry) => [entry.action, entry.actor_id ?? ''] as const)
      .reverse();
  }

  /** A home, its owner and nothing else. */
  async function home(): Promise<{ owner: TestPrincipal; propertyId: string }> {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    return { owner, propertyId: await createPropertyFor(owner, await createHouseholdFor(owner)) };
  }

  test('dispatch: a request nobody has taken is moved to a person, found in the list and assigned; the household and the technician read it', async ({
    browser,
  }) => {
    const { owner, propertyId } = await home();
    const world = await seedOffers(2, { requester: owner, propertyId });
    const chosen = world.offers[1];
    if (chosen === undefined) throw new Error('two technicians were asked for');
    const agent = await mintOpsAgent();
    const page = await signedIn(browser, agent.principal, `/ops/dispatch/${world.requestId}`);
    const state = page.getByTestId('request-state');
    await panel(page, 'escalate').getByLabel('Reason').selectOption('NO_ELIGIBLE_TECHNICIAN');
    await confirm(page, 'escalate');
    await expect(state).toHaveText('Waiting for a person (manual dispatch)');
    await expect(page.getByTestId('request-reason')).toHaveText('No eligible technician');

    // the next person finds it in the list
    await page.goto(`${OPERATIONS_ORIGIN}/ops/dispatch`);
    await page.getByRole('link', { name: `Open request ${world.requestId.slice(0, 8)}` }).click();
    await panel(page, 'assign')
      .getByLabel('Technician', { exact: true })
      .selectOption(chosen.technicianId);
    await confirm(page, 'assign');
    await expect(state).toHaveText('Assigned');

    const request = data<{ state: string }>(
      await api(owner, 'GET', `/service-requests/${world.requestId}`),
      200,
      'getServiceRequest',
    );
    expect(request.state).toBe('ASSIGNED');
    const jobs = data<{ assignments: { service_request_id: string }[] }>(
      await api(chosen.technician, 'GET', '/technician/assignments'),
      200,
      'listMyAssignments',
    ).assignments.map((job) => job.service_request_id);
    expect(jobs).toEqual([world.requestId]);
    expect(await history('service_request', world.requestId)).toEqual([
      ['service_request.escalate', agent.userId],
      ['service_request.assign', agent.userId],
    ]);
    await page.context().close();
  });

  test('credentials: one with its document is verified, one without is refused; the company reads both answers', async ({
    browser,
  }) => {
    const company = await seedContractorAdmin();
    const technician = await mintPrincipal('homeowner');
    await registerFor(technician);
    const [technicianId = ''] = await seedActiveTechnicians(company.organizationId, [technician]);
    const submit = async (code: string): Promise<string> =>
      data<{ id: string }>(
        await api(company.admin, 'POST', `/technicians/${technicianId}/credentials`, {
          credential_code: code,
          kind: 'OTHER',
          expires_at: '2035-01-01T00:00:00.000Z',
        }),
        201,
        'submitTechnicianCredential',
      ).id;
    const good = await submit('JOURNEY_WITH_DOCUMENT');
    const bare = await submit('JOURNEY_WITHOUT_DOCUMENT');
    const size = 1024;
    const asked = data<{
      evidence_id: string;
      upload_url: string;
      required_headers: Record<string, string>;
    }>(
      await api(company.admin, 'POST', `/credentials/${good}/evidence-uploads`, {
        content_type: 'application/pdf',
        size_bytes: size,
      }),
      201,
      'requestCredentialEvidenceUpload',
    );
    const headers = { ...asked.required_headers };
    delete headers['content-length'];
    const put = await fetch(asked.upload_url, {
      method: 'PUT',
      headers,
      body: Buffer.alloc(size, 0x20),
    });
    expect(put.ok).toBe(true);
    data(
      await api(
        company.admin,
        'POST',
        `/credentials/${good}/evidence-uploads/${asked.evidence_id}/confirm`,
      ),
      200,
      'confirmCredentialEvidenceUpload',
    );

    const agent = await mintOpsAgent();
    const page = await signedIn(browser, agent.principal, `/ops/credentials/${technicianId}`);
    const done = page.getByTestId('done');
    await confirm(page, `start-verification-${good}`);
    await expect(done).toContainText('started');
    await confirm(page, `verify-${good}`);
    await expect(done).toContainText('is verified');
    await confirm(page, `start-verification-${bare}`);
    await expect(done).toContainText('started');
    await panel(page, `reject-credential-${bare}`)
      .getByLabel('Reason')
      .selectOption('DOCUMENT_UNREADABLE');
    await confirm(page, `reject-credential-${bare}`);
    await expect(done).toContainText('rejected');

    const read = data<{ credentials: { id: string; status: string }[] }>(
      await api(company.admin, 'GET', `/technicians/${technicianId}/credentials`),
      200,
      'listTechnicianCredentials',
    ).credentials;
    expect(read.find((c) => c.id === good)?.status).toBe('VERIFIED');
    expect(read.find((c) => c.id === bare)?.status).toBe('REJECTED');
    const byAgent = async (id: string) =>
      (await history('credential', id))
        .filter(([, who]) => who === agent.userId)
        .map(([action]) => action);
    expect(await byAgent(good)).toEqual(['credential.start-verification', 'credential.verify']);
    expect(await byAgent(bare)).toEqual(['credential.start-verification', 'credential.reject']);
    await page.context().close();
  });

  test('a complaint is worked to its end and a claim on the same job is decided by a second person', async ({
    browser,
  }) => {
    const first = await mintPlatformAdmin();
    const second = await mintPlatformAdmin();
    const [firstId, secondId] = [await idOf(first), await idOf(second)];
    const versions: string[] = [];
    /** One list in use through the real lifecycle: written by one person, approved by the other. */
    const listInUse = async (policy: string, values: Record<string, unknown>): Promise<void> => {
      const made = data<{ policy_version_id: string; version: number }>(
        await api(first, 'POST', `/manage/policies/${policy}/versions`, { scope: {}, values }),
        201,
        'createPolicyVersion',
      );
      const at = `/manage/policy-versions/${made.policy_version_id}`;
      let version = made.version;
      for (const [who, step, reason] of [
        [first, 'validate', undefined],
        [second, 'approve', 'Test data of a journey'],
        [second, 'activate', 'Test data of a journey'],
      ] as const) {
        version = data<{ version: number }>(
          await api(who, 'POST', `${at}/${step}`, {
            expected_version: version,
            ...(reason === undefined ? {} : { reason }),
          }),
          200,
          step,
        ).version;
      }
      versions.push(made.policy_version_id);
    };
    const retire = async (id: string): Promise<void> => {
      const now = data<{ version: number }>(
        await api(second, 'GET', `/manage/policy-versions/${id}`),
        200,
        'getPolicyVersion',
      );
      data(
        await api(second, 'POST', `/manage/policy-versions/${id}/retire`, {
          expected_version: now.version,
          reason: 'End of the journey',
        }),
        200,
        'retirePolicyVersion',
      );
    };
    try {
      await listInUse('trust-risk.complaint-categories', {
        categoryCodes: ['UNPROFESSIONAL_CONDUCT'],
      });
      await listInUse('trust-risk.claim-outcomes', { outcomeCodes: ['JOURNEY_UPHELD'] });

      const { owner, propertyId } = await home();
      const visit = await seedVisit({ requester: owner, propertyId });
      const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
        await api(visit.technician, 'GET', '/technician/assignments'),
        200,
        'listMyAssignments',
      ).assignments.find((a) => a.service_request_id === visit.requestId);
      const workOrderId = data<{ work_order: { id: string } }>(
        await api(first, 'POST', '/manage/work-orders', { assignment_id: assignment?.id }),
        201,
        'createWorkOrder',
      ).work_order.id;

      // the complaint, from open to closed
      const one = await signedIn(browser, first, '/ops/complaints');
      const complaint = panel(one, 'complaint-open');
      await complaint.getByLabel('Work order reference').fill(workOrderId);
      await complaint.getByLabel('What it is about').selectOption('TECHNICIAN');
      await complaint.getByLabel('Category').selectOption('UNPROFESSIONAL_CONDUCT');
      await confirm(one, 'complaint-open');
      await one.getByTestId('opened-complaint').getByRole('link').click();
      const status = one.getByTestId('complaint-status');
      await expect(status).toHaveText('Open');
      const complaintId = new URL(one.url()).pathname.split('/').at(-1) ?? '';
      for (const [action, after] of [
        ['complaint-triage', 'Triaged'],
        ['complaint-investigate', 'Being investigated'],
        ['complaint-propose', 'Resolution proposed'],
        ['complaint-resolve', 'Resolved'],
        ['complaint-close', 'Closed'],
      ] as const) {
        await confirm(one, action);
        await expect(status).toHaveText(after);
      }
      expect(await history('complaint', complaintId)).toEqual(
        ['open', 'triage', 'investigate', 'propose-resolution', 'resolve', 'close'].map((step) => [
          `risk.complaint.${step}`,
          firstId,
        ]),
      );

      // the claim on the same job, with the work order as its evidence
      await one.goto(`${OPERATIONS_ORIGIN}/ops/claims`);
      await panel(one, 'claim-open').getByLabel('Work order reference').fill(workOrderId);
      await confirm(one, 'claim-open');
      await one.getByTestId('opened-claim').getByRole('link').click();
      const claim = one.getByTestId('claim-status');
      await expect(claim).toHaveText('Open');
      await expect(one.getByTestId('payout-hold')).toHaveAttribute('data-holds', 'true');
      const claimId = new URL(one.url()).pathname.split('/').at(-1) ?? '';
      await panel(one, 'claim-evidence').getByLabel('Kind of record').selectOption('WORK_ORDER');
      await panel(one, 'claim-evidence').getByLabel('Reference of that record').fill(workOrderId);
      await confirm(one, 'claim-evidence');
      await expect(claim).toHaveText('Gathering evidence');
      await confirm(one, 'claim-review');
      await expect(claim).toHaveText('In review');
      // an outcome that is not on the list in use: the server says no and nothing changes
      await panel(one, 'claim-decide')
        .getByLabel(/Outcome code/)
        .fill('JOURNEY_NOT_LISTED');
      await confirm(one, 'claim-decide');
      await expect(one.locator('[data-refusal="outcome_not_listed"]')).toBeVisible();
      await expect(claim).toHaveText('In review');

      // Another person decides it. That the opener may not is a Production rule (founder round 25),
      // so this stack cannot show it: claim-commands.test.ts and risk-claim-routes hold it.
      const two = await signedIn(browser, second, `/ops/claims/${claimId}`);
      const decided = two.getByTestId('claim-status');
      await panel(two, 'claim-decide')
        .getByLabel(/Outcome code/)
        .fill('JOURNEY_UPHELD');
      await confirm(two, 'claim-decide');
      await expect(decided).toHaveText('Decided');
      await confirm(two, 'claim-remediation');
      await expect(decided).toHaveText('In its remediation step');
      await confirm(two, 'claim-close');
      await expect(decided).toHaveText('Closed');
      await expect(two.getByTestId('payout-hold')).toHaveAttribute('data-holds', 'false');
      expect(await history('claim', claimId)).toEqual([
        ['risk.claim.open', firstId],
        ['risk.claim.evidence', firstId],
        ['risk.claim.review', firstId],
        ['risk.claim.decide', secondId],
        ['risk.claim.remediation', secondId],
        ['risk.claim.close', secondId],
      ]);
      await one.context().close();
      await two.context().close();
    } finally {
      // each list by itself, and noted beside the test's own error instead of in its place
      for (const id of versions) {
        const failure = await retire(id).then(
          () => undefined,
          (error: unknown) => String(error),
        );
        expect.soft(failure, `the list ${id} is retired`).toBeUndefined();
      }
    }
  });
});
