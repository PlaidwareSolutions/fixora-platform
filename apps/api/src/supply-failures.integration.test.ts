import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import {
  type Company,
  DECISION_NAMES,
  type DecisionName,
  SupplyWorld,
  prepareDecision,
} from './test-support/supply-world.js';

/**
 * FIX-SUP-005 acceptance criteria 3 and 5. Specification section 17 (the failure model): eligibility
 * and credential ambiguity fail closed and route to a person, and provider or network ambiguity
 * never becomes assumed success; section 22 lists the test kinds (failure/retry, outbox atomicity,
 * idempotency, concurrency, authorization negatives), each used below. Every failure here asserts
 * the same four things: a stable machine-readable code, **no partial state**, **no event without
 * state**, **no state without audit** (the fingerprint of the technician or credential, its
 * operation records, audit rows and outbox rows is identical afterwards).
 *
 * "Reaches a person": the refusal reaches the staff member who made the call (an HTTP 422 with the
 * stable code, the request logged with that code and the request id), and an unknown eligibility
 * input is visible to the reader of the eligibility answer as a closed reason code. A case in an
 * Operations review queue does not exist yet: see the `todo` at the end of this file and hand-off
 * H-1 of the plan (OD-W3-11, FIX-OPSW-007).
 */

describe('FIX-SUP-005 ambiguity fails closed and reaches a person; failure classes of section 17 (criteria 3 and 5)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
      ]),
    });
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
  });

  const idsOf = (prepared: {
    technicianId: string;
    credentialId?: string;
    contractorId: string;
  }) => ({
    technicians: [prepared.technicianId],
    credentials: prepared.credentialId === undefined ? [] : [prepared.credentialId],
    contractors: [prepared.contractorId],
  });
  const requestLine = (requestId: string) =>
    a().sink.records.findLast(
      (record) => record.message === 'api request' && record.request_id === requestId,
    );

  // ---- criterion 3: ambiguity --------------------------------------------------------------

  describe('an undetermined gate refuses, writes nothing and reaches the person who called', () => {
    const gated: readonly DecisionName[] = ['confirmOnboardingStep', 'approveTechnician'];

    test.each(
      gated.flatMap((name) =>
        (['reject', 'review', 'real'] as const).map((mode) => [name, mode] as const),
      ),
    )(
      '%s with a policy that is %s: 422 SUPPLY_STEP_GATE_UNDETERMINED, nothing written, the call logged with the code',
      async (name, mode) => {
        const prepared = await prepareDecision(world, company, name);
        const before = await world.fingerprint(idsOf(prepared));
        const control = a().supply.control;
        // 'reject': the policy call throws; 'review': it answers "review"; 'real': the production
        // adapter over the real Trust & Risk machinery, where the step policy is not declared (OD-W3-10)
        control.gate = mode;
        const response = await world.post(world.reviewer, name, prepared.path, prepared.body);
        expect([response.status, response.code]).toEqual([422, 'SUPPLY_STEP_GATE_UNDETERMINED']);
        expect(await world.fingerprint(idsOf(prepared))).toEqual(before);
        const meta = response.body.meta as { request_id: string };
        expect(requestLine(meta.request_id)).toMatchObject({
          operation_id: name,
          status: 422,
          error_code: 'SUPPLY_STEP_GATE_UNDETERMINED',
          actor_id: world.reviewer.userId,
        });
      },
    );

    test('a policy that answers "no" is a plain refusal with its reason codes, not a case for a person', async () => {
      const prepared = await prepareDecision(world, company, 'confirmOnboardingStep');
      const before = await world.fingerprint(idsOf(prepared));
      a().supply.control.gate = 'deny';
      const response = await world.post(
        world.reviewer,
        'confirmOnboardingStep',
        prepared.path,
        prepared.body,
      );
      expect([response.status, response.code]).toEqual([422, 'SUPPLY_STEP_GATE_NOT_SATISFIED']);
      expect(await world.fingerprint(idsOf(prepared))).toEqual(before);
    });
  });

  describe('an unknown eligibility input is a refusal and is visible as a closed reason code', () => {
    const cases: readonly {
      readonly label: string;
      readonly set: () => void;
      readonly reason: string;
    }[] = [
      {
        label: 'block state UNKNOWN',
        set: () => (a().supply.control.block = 'UNKNOWN'),
        reason: 'BLOCK_STATE_UNKNOWN',
      },
      {
        label: 'block feed rejects',
        set: () => (a().supply.control.block = 'reject'),
        reason: 'BLOCK_STATE_UNKNOWN',
      },
      {
        label: 'no requirement set',
        set: () => (a().supply.control.requirements = 'none'),
        reason: 'NO_ACTIVE_REQUIREMENTS',
      },
      {
        label: 'no active compliance policy (the real reader)',
        set: () => (a().supply.control.requirements = 'real'),
        reason: 'NO_ACTIVE_REQUIREMENTS',
      },
      {
        label: 'service area UNKNOWN',
        set: () => (a().supply.control.area = 'UNKNOWN'),
        reason: 'SERVICE_AREA_UNKNOWN',
      },
      {
        label: 'geography rejects',
        set: () => (a().supply.control.area = 'reject'),
        reason: 'SERVICE_AREA_UNKNOWN',
      },
    ];

    test.each(cases.map((c) => [c.label, c] as const))(
      '%s: not eligible, activation refused, nothing written',
      async (_label, c) => {
        const prepared = await prepareDecision(world, company, 'activateTechnician');
        // the technician is otherwise fully eligible; then exactly one input becomes undeterminable
        c.set();
        const before = await world.fingerprint(idsOf(prepared));
        const read = await world.get(
          company.admin,
          'getTechnicianEligibility',
          `/technicians/${prepared.technicianId}/eligibility`,
        );
        expect(read.data.eligible).toBe(false);
        expect(read.data.reason_codes).toContain(c.reason);
        const response = await world.post(
          world.reviewer,
          'activateTechnician',
          prepared.path,
          prepared.body,
        );
        expect([response.status, response.code]).toEqual([422, 'SUPPLY_NOT_ELIGIBLE']);
        expect(await world.fingerprint(idsOf(prepared))).toEqual(before);
      },
    );
  });

  test.todo(
    'an undetermined gate or an unknown eligibility input opens or links an OpsCase (specification sections 17 and 20): waits for Operations, H-1 of the plan (OD-W3-11, FIX-OPSW-007, FIX-SUP-004 H-4 and H-5)',
  );

  // ---- criterion 5: failure classes ---------------------------------------------------------

  test('a provider that cannot answer is never assumed to have answered: the background check records nothing', async () => {
    const technician = await world.invite(company);
    const before = await world.fingerprint({
      technicians: [technician.id],
      contractors: [company.id],
    });
    // the fake provider knows no such reference and rejects, as the refusing production port does
    const response = await world.post(
      world.reviewer,
      'recordBackgroundCheck',
      `/manage/technicians/${technician.id}/background-checks`,
      { provider_key: 'fixture-provider', provider_reference: 'unknown-ref' },
    );
    expect([response.status, response.code]).toEqual([503, 'SUPPLY_BACKGROUND_CHECK_UNAVAILABLE']);
    expect(
      await world.fingerprint({ technicians: [technician.id], contractors: [company.id] }),
    ).toEqual(before);
    const rows = await world.sql(
      'SELECT 1 FROM supply.background_checks WHERE technician_id = $1',
      [technician.id],
    );
    expect(rows).toHaveLength(0);
  });

  test('the object store failing to sign refuses the upload request and opens no slot; failing to inspect leaves the slot pending', async () => {
    const credential = await world.credential(company, null);
    const control = a().supply.control;
    const ids = { credentials: [credential.id], contractors: [company.id] };
    const before = await world.fingerprint(ids);
    control.store = 'sign';
    const signing = await world.post(
      company.admin,
      'requestCredentialEvidenceUpload',
      `/credentials/${credential.id}/evidence-uploads`,
      { content_type: 'application/pdf', size_bytes: 100 },
    );
    // signing is local arithmetic, so a failure is a fault of the store, not of a provider: the request fails closed
    expect([signing.status, signing.code]).toEqual([500, 'INTERNAL_UNEXPECTED']);
    expect(await world.fingerprint(ids)).toEqual(before);

    control.store = 'ok';
    const { evidenceId } = await world.evidence(company, credential.id, {
      upload: true,
      confirm: false,
    });
    const pending = await world.fingerprint(ids);
    control.store = 'inspect';
    const inspecting = await world.post(
      company.admin,
      'confirmCredentialEvidenceUpload',
      `/credentials/${credential.id}/evidence-uploads/${evidenceId}/confirm`,
    );
    // the store cannot say what is stored: fail closed, the slot is neither confirmed nor rejected
    expect([inspecting.status, inspecting.code]).toEqual([500, 'INTERNAL_UNEXPECTED']);
    expect(await world.fingerprint(ids)).toEqual(pending);
    const [slot] = await world.sql<{ processing_status: string }>(
      'SELECT processing_status FROM supply.evidence_objects WHERE id = $1',
      [evidenceId],
    );
    expect(slot?.processing_status).toBe('PENDING_UPLOAD');
  });

  describe('outbox atomicity: a failure after the state change, the audit row and the event append leaves none of them', () => {
    test.each(DECISION_NAMES.map((name) => [name] as const))(
      '%s: the request transaction fails before commit; nothing is kept, and the same key then succeeds',
      async (name) => {
        const prepared = await prepareDecision(world, company, name);
        const ids = idsOf(prepared);
        const before = await world.fingerprint(ids);
        const key = `key-${randomUUID()}`;
        a().faults.beforeCommit(() => {
          throw new Error('the commit failed');
        });
        let failed;
        try {
          failed = await world.call(
            world.reviewer,
            'POST',
            name,
            prepared.path,
            prepared.body,
            key,
          );
        } finally {
          a().faults.beforeCommit(undefined);
        }
        expect(failed.status).toBeGreaterThanOrEqual(500);
        // no state, no audit row, no event, no operation record, no confirmation
        expect(await world.fingerprint(ids)).toEqual(before);
        // a failed request is not remembered under its key: the retry runs and succeeds
        const retried = await world.call(
          world.reviewer,
          'POST',
          name,
          prepared.path,
          prepared.body,
          key,
        );
        expect([retried.status, retried.code ?? null]).toEqual([200, null]);
        // and left exactly the state, the audit row and (where one is named) the event of one decision
        const audits = await world.sql<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = ANY($1::text[]) AND request_id = $2',
          [
            `{${[prepared.technicianId, prepared.credentialId ?? prepared.technicianId].join(',')}}`,
            (retried.body.meta as { request_id: string }).request_id,
          ],
        );
        expect(Number(audits[0]?.n)).toBe(1);
      },
    );
  });

  describe('the infrastructure under a request failing', () => {
    test('the authorizer cannot decide: 503 AUTH_AUTHORIZER_UNAVAILABLE on a public and a staff route, nothing written', async () => {
      const prepared = await prepareDecision(world, company, 'approveTechnician');
      const slot = await world.invite(company);
      const ids = { technicians: [prepared.technicianId, slot.id], contractors: [company.id] };
      const before = await world.fingerprint(ids);
      a().authorizer.fail(new Error('the authorizer is down'));
      const staff = await world.post(
        world.reviewer,
        'approveTechnician',
        prepared.path,
        prepared.body,
      );
      const owner = await world.post(
        company.admin,
        'deactivateTechnician',
        `/technicians/${slot.id}/deactivate`,
        {
          expected_version: slot.version,
          reason_code: 'FIXTURE_REASON',
        },
      );
      a().authorizer.useReal();
      expect([staff.status, staff.code]).toEqual([503, 'AUTH_AUTHORIZER_UNAVAILABLE']);
      expect([owner.status, owner.code]).toEqual([503, 'AUTH_AUTHORIZER_UNAVAILABLE']);
      expect(await world.fingerprint(ids)).toEqual(before);
    });

    test('the database is unavailable: the organization cannot be resolved and the decision cannot run; both refuse, nothing is written', async () => {
      const prepared = await prepareDecision(world, company, 'approveTechnician');
      const slot = await world.invite(company);
      const ids = { technicians: [prepared.technicianId, slot.id], contractors: [company.id] };
      const before = await world.fingerprint(ids);
      a().faults.unavailable(new Error('the database is unavailable'));
      let staff;
      let owner;
      try {
        staff = await world.post(world.reviewer, 'approveTechnician', prepared.path, prepared.body);
        owner = await world.post(
          company.admin,
          'deactivateTechnician',
          `/technicians/${slot.id}/deactivate`,
          {
            expected_version: slot.version,
            reason_code: 'FIXTURE_REASON',
          },
        );
      } finally {
        a().faults.unavailable(undefined);
      }
      expect(staff.status).toBeGreaterThanOrEqual(500);
      expect(owner.status).toBeGreaterThanOrEqual(500);
      expect(await world.fingerprint(ids)).toEqual(before);
    });

    test('the zone region lookup of Home Intelligence failing writes nothing (the route-level read fails closed)', async () => {
      const before = await world.sql<{ version: number }>(
        'SELECT version FROM supply.contractors WHERE id = $1',
        [company.id],
      );
      const version = (
        await world.get(
          company.admin,
          'getContractorServiceZones',
          `/contractors/${company.id}/service-zones`,
        )
      ).data.version;
      a().supply.control.regionLookupFails = true;
      const response = await world.post(
        company.admin,
        'setContractorServiceZones',
        `/contractors/${company.id}/service-zones`,
        { expected_version: version, zones: [{ service_region_id: randomUUID() }] },
      );
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(
        await world.sql('SELECT version FROM supply.contractors WHERE id = $1', [company.id]),
      ).toEqual(before);
    });
  });

  describe('retry and concurrency on the exclusive transitions', () => {
    test('the same HTTP key replays the stored answer: one state change, one audit row, one event', async () => {
      const prepared = await prepareDecision(world, company, 'approveTechnician');
      const key = `key-${randomUUID()}`;
      const first = await world.call(
        world.reviewer,
        'POST',
        'approveTechnician',
        prepared.path,
        prepared.body,
        key,
      );
      const second = await world.call(
        world.reviewer,
        'POST',
        'approveTechnician',
        prepared.path,
        prepared.body,
        key,
      );
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(second.data).toEqual(first.data);
      const audits = await world.sql<{ n: string }>(
        "SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = $1 AND action = 'technician.approve'",
        [prepared.technicianId],
      );
      const events = await world.sql<{ n: string }>(
        "SELECT count(*)::text AS n FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.marketplace_supply.technician_approved'",
        [prepared.technicianId],
      );
      expect([audits[0]?.n, events[0]?.n]).toEqual(['1', '1']);
    });

    test('a new key against a spent version is a version conflict and adds nothing', async () => {
      const prepared = await prepareDecision(world, company, 'approveTechnician');
      expect(
        (await world.post(world.reviewer, 'approveTechnician', prepared.path, prepared.body))
          .status,
      ).toBe(200);
      const ids = idsOf(prepared);
      const after = await world.fingerprint(ids);
      const again = await world.post(
        world.reviewer,
        'approveTechnician',
        prepared.path,
        prepared.body,
      );
      expect([again.status, again.code]).toEqual([409, 'VERSION_CONFLICT']);
      expect(await world.fingerprint(ids)).toEqual(after);
    });

    test.each([['approveTechnician'], ['verifyCredential'], ['activateTechnician']] as const)(
      '%s: four concurrent decisions on one version, one wins, one audit row and one event stay',
      async (name) => {
        const prepared = await prepareDecision(world, company, name);
        const calls = await Promise.all(
          Array.from({ length: 4 }, () =>
            world.post(world.reviewer, name, prepared.path, prepared.body),
          ),
        );
        const statuses = calls.map((call) => call.status).sort();
        expect(statuses.filter((status) => status === 200)).toHaveLength(1);
        for (const refused of calls.filter((call) => call.status !== 200)) {
          expect([
            'VERSION_CONFLICT',
            'SUPPLY_WRITE_CONFLICT',
            'IDEMPOTENCY_REQUEST_IN_PROGRESS',
          ]).toContain(refused.code);
        }
        const resource = prepared.credentialId ?? prepared.technicianId;
        const decided = await world.sql<{ n: string }>(
          'SELECT count(*)::text AS n FROM platform.audit_events WHERE resource_id = $1 AND action = $2',
          [
            resource,
            name === 'approveTechnician'
              ? 'technician.approve'
              : name === 'verifyCredential'
                ? 'credential.verify'
                : 'technician.activate',
          ],
        );
        expect(decided[0]?.n).toBe('1');
      },
    );
  });
});
