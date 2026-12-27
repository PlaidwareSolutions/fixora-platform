import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SUP-005 acceptance criterion 2 (invariant 4): a contractor administrator cannot approve their
 * own eligibility, by any route. Over the real pipeline and the real Customer & Identity
 * `Authorizer`, with the decider's scope read from the real Identity memberships (FIX-SUP-002: "a
 * decider's `contractorIds` must list every membership ... FIX-SUP-005 proves it").
 *
 * Every route that decides, or moves toward deciding, a technician's eligibility is called by:
 *
 * - P1, the company's own administrator who also holds the staff role (the worst case of the
 *   criterion: the person who would approve their own company);
 * - P2, a staff member who is a Supply technician of the company and **no Identity member** (the
 *   SEC-1 shape of FIX-RISK-012: the Supply row, not the membership, shows the tie);
 * - P3, the technician themselves, as staff, with no membership either;
 * - P4, a staff member whose Identity scope cannot be read (the scope port rejects);
 *
 * and, as the positive controls, by P5 (staff of no company: acts for nobody) and P6 (staff and
 * member of another company), who are independent and must succeed. A refusal changes nothing: the
 * fingerprint of the technician, credential, operation records, audit and outbox is identical.
 */

const SELF = 'SUPPLY_SELF_APPROVAL_REFUSED';
const UNKNOWN_SCOPE = 'SUPPLY_DECIDER_SCOPE_UNKNOWN';

interface Prepared {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly technicianId: string;
  readonly credentialId?: string;
}

interface DecisionRoute {
  readonly operationId: string;
  /** What P1 to P4 are refused with, in order. `null`: the route takes no independence check. */
  readonly refusals: readonly [string, string, string, string] | null;
  readonly prepare: (company: Company, world: SupplyWorld) => Promise<Prepared>;
}

describe('FIX-SUP-005 a contractor cannot decide its own eligibility, by any route (acceptance criterion 2)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let company: Company;
  let other: Company;
  let p1: Person;
  let p2: Person;
  let p3: Person;
  let p5: Person;
  let p6: Person;

  beforeAll(async () => {
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    company = await world.company();
    other = await world.company();
    // P1: the company's real administrator, who also holds the staff role
    p1 = company.admin;
    await world.sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
      [p1.userId],
    );
    // P2: staff and a Supply technician of the company, with no Identity membership
    p2 = await world.staffUser();
    await world.sql(
      "INSERT INTO supply.technicians (contractor_id, user_id, status) VALUES ($1, $2, 'ACTIVE')",
      [company.id, p2.userId],
    );
    // P3: staff; made the technician of each resource in turn
    p3 = await world.staffUser();
    // P5: staff of no company. P6: staff and a member of another company (a member, not an administrator)
    p5 = await world.staffUser();
    p6 = await world.staffUser();
    await world.sql(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
      [other.id, p6.userId],
    );
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
  });

  const atStatus =
    (
      status: 'IDENTITY_PENDING' | 'PAYMENT_PENDING' | 'REVIEW' | 'APPROVED',
      path: (id: string) => string,
      body: (version: number) => Record<string, unknown>,
      activatable = false,
    ) =>
    async (c: Company, w: SupplyWorld): Promise<Prepared> => {
      const technician = await w.technicianAt(c, status);
      if (activatable) await w.makeActivatable(c, technician.id);
      return {
        path: path(technician.id),
        body: body(technician.version),
        technicianId: technician.id,
      };
    };
  const credentialOf =
    (path: (id: string) => string, body: (version: number) => Record<string, unknown>) =>
    async (c: Company, w: SupplyWorld): Promise<Prepared> => {
      const technician = await w.invite(c);
      const credential = await w.verifyingCredential(c, technician.id);
      return {
        path: path(credential.id),
        body: body(credential.version),
        technicianId: technician.id,
        credentialId: credential.id,
      };
    };

  const routes: readonly DecisionRoute[] = [
    {
      operationId: 'approveTechnician',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: atStatus(
        'REVIEW',
        (id) => `/manage/technicians/${id}/approve`,
        (version) => ({ expected_version: version }),
      ),
    },
    {
      operationId: 'rejectTechnician',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: atStatus(
        'REVIEW',
        (id) => `/manage/technicians/${id}/reject`,
        (version) => ({ expected_version: version, reason_code: 'REQUIREMENTS_NOT_MET' }),
      ),
    },
    {
      operationId: 'confirmPaymentReadiness',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: atStatus(
        'PAYMENT_PENDING',
        (id) => `/manage/technicians/${id}/payment-readiness/confirm`,
        (version) => ({ expected_version: version, reason_code: 'PAYEE_DETAILS_VERIFIED' }),
      ),
    },
    {
      operationId: 'activateTechnician',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: atStatus(
        'APPROVED',
        (id) => `/manage/technicians/${id}/activate`,
        (version) => ({ expected_version: version }),
        true,
      ),
    },
    {
      operationId: 'verifyCredential',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: credentialOf(
        (id) => `/manage/credentials/${id}/verify`,
        (version) => ({ expected_version: version }),
      ),
    },
    {
      operationId: 'rejectCredential',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: credentialOf(
        (id) => `/manage/credentials/${id}/reject`,
        (version) => ({ expected_version: version, reason_code: 'DOCUMENT_UNREADABLE' }),
      ),
    },
    {
      // G-OPSW-007-5: it decides nothing, but it names who took the review up
      operationId: 'startCredentialVerification',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: async (c, w) => {
        const technician = await w.invite(c);
        const credential = await w.credential(c, technician.id);
        await w.evidence(c, credential.id);
        return {
          path: `/manage/credentials/${credential.id}/start-verification`,
          body: { expected_version: credential.version },
          technicianId: technician.id,
          credentialId: credential.id,
        };
      },
    },
    {
      operationId: 'confirmOnboardingStep',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: atStatus(
        'IDENTITY_PENDING',
        (id) => `/manage/technicians/${id}/steps/identity/confirm`,
        (version) => ({ expected_version: version }),
      ),
    },
    {
      // FIX-OPSW-007: matching ranks by soonest availability, so the staff fallback is no way to
      // draw jobs to one's own company or to empty a colleague's list
      operationId: 'overrideTechnicianAvailability',
      refusals: [SELF, SELF, SELF, UNKNOWN_SCOPE],
      prepare: atStatus(
        'APPROVED',
        (id) => `/manage/technicians/${id}/availability`,
        (version) => ({
          expected_version: version,
          windows: [{ starts_at: '2030-01-07T15:00:00Z', ends_at: '2030-01-07T19:00:00Z' }],
          reason_code: 'TECHNICIAN_REQUEST',
        }),
      ),
    },
  ];

  test.each(routes.map((route) => [route.operationId, route] as const))(
    '%s: P1 to P4 are refused with nothing written; P5 and P6, independent, succeed',
    async (_name, route) => {
      const first = await route.prepare(company, world);
      const second = await route.prepare(company, world);
      const ids = (prepared: Prepared) => ({
        technicians: [prepared.technicianId],
        credentials: prepared.credentialId === undefined ? [] : [prepared.credentialId],
        contractors: [company.id],
      });
      const call = (who: Person, prepared: Prepared) =>
        world.post(who, route.operationId, prepared.path, prepared.body);
      const before = await world.fingerprint(ids(first));
      const refusals = route.refusals;
      if (refusals === null) throw new Error('every route of this matrix takes the check');

      // P1: the administrator of the company who holds staff
      const own = await call(p1, first);
      expect([own.status, own.code]).toEqual([403, refusals[0]]);
      // P2: a Supply technician of the company, no Identity membership
      const colleague = await call(p2, first);
      expect([colleague.status, colleague.code]).toEqual([403, refusals[1]]);
      // P3: the technician themselves (the row names this staff member), no membership
      const [row] = await world.sql<{ user_id: string | null }>(
        'SELECT user_id FROM supply.technicians WHERE id = $1',
        [first.technicianId],
      );
      await world.sql('UPDATE supply.technicians SET user_id = $1 WHERE id = $2', [
        p3.userId,
        first.technicianId,
      ]);
      const self = await call(p3, first);
      expect([self.status, self.code]).toEqual([403, refusals[2]]);
      await world.sql('UPDATE supply.technicians SET user_id = $1 WHERE id = $2', [
        row?.user_id ?? null,
        first.technicianId,
      ]);
      // P4: Identity cannot say whom the staff member acts for
      world.api.supply.control.scope = 'reject';
      const unknown = await call(p5, first);
      expect([unknown.status, unknown.code]).toEqual([403, refusals[3]]);
      world.api.supply.control.scope = 'real';

      expect(await world.fingerprint(ids(first)), 'a refusal wrote').toEqual(before);

      // the controls: staff of no company, and staff of another company, are independent
      const nobody = await call(p5, first);
      expect([nobody.status, nobody.code ?? null]).toEqual([200, null]);
      expect(await world.fingerprint(ids(first))).not.toEqual(before);
      const another = await call(p6, second);
      expect([another.status, another.code ?? null]).toEqual([200, null]);
    },
  );

  test('getCredentialEvidence: a person of the company reads no document; a reader of no company or of another one does', async () => {
    const technician = await world.invite(company);
    const credential = await world.credential(company, technician.id);
    await world.evidence(company, credential.id);
    const path = `/manage/credentials/${credential.id}/evidence`;
    const read = (who: Person) => world.get(who, 'getCredentialEvidence', path);
    const audited = async () =>
      (
        await world.sql<{ n: string }>(
          "SELECT count(*)::text AS n FROM platform.audit_events WHERE action = 'credential-evidence.read' AND resource_id = $1",
          [credential.id],
        )
      )[0]?.n;
    const refuse = async (who: Person, code: string, name: string) => {
      const answer = await read(who);
      expect([answer.status, answer.code], name).toEqual([403, code]);
      expect(JSON.stringify(answer.body), name).not.toContain('read_url');
    };
    await refuse(p1, SELF, 'the administrator of the company');
    await refuse(p2, SELF, 'a technician of the company');
    const [row] = await world.sql<{ user_id: string | null }>(
      'SELECT user_id FROM supply.technicians WHERE id = $1',
      [technician.id],
    );
    await world.sql('UPDATE supply.technicians SET user_id = $1 WHERE id = $2', [
      p3.userId,
      technician.id,
    ]);
    await refuse(p3, SELF, 'the technician the document is about');
    await world.sql('UPDATE supply.technicians SET user_id = $1 WHERE id = $2', [
      row?.user_id ?? null,
      technician.id,
    ]);
    world.api.supply.control.scope = 'reject';
    await refuse(p5, UNKNOWN_SCOPE, 'nobody knows whom the reader acts for');
    world.api.supply.control.scope = 'real';
    expect(await audited()).toBe('0');
    for (const who of [p5, p6]) expect((await read(who)).status).toBe(200);
    expect(await audited()).toBe('2');
  });

  test('the routes that decide nothing cannot be used to get round it: the verdict after them still refuses the same person', async () => {
    const technician = await world.invite(company);
    // a background check is read from the provider, never taken from the caller, and moves no state
    world.api.supply.control.backgroundChecks['fixture-provider/ref-1'] = {
      outcomeCode: 'FIXTURE_CLEAR',
      occurredAt: new Date(),
    };
    const checked = await world.post(
      p1,
      'recordBackgroundCheck',
      `/manage/technicians/${technician.id}/background-checks`,
      { provider_key: 'fixture-provider', provider_reference: 'ref-1' },
    );
    expect(checked.status).toBe(201);
    const eligibility = await world.get(
      company.admin,
      'getTechnicianEligibility',
      `/technicians/${technician.id}/eligibility`,
    );
    expect(eligibility.data.eligible).toBe(false);

    // suspension only narrows: it cannot make anyone active or eligible
    const approved = await world.technicianAt(company, 'APPROVED');
    const suspended = await world.post(
      p1,
      'suspendTechnician',
      `/manage/technicians/${approved.id}/suspend`,
      { expected_version: approved.version, reason_code: 'CREDENTIAL_EXPIRED' },
    );
    expect([suspended.status, suspended.data.status]).toEqual([200, 'SUSPENDED']);
  });
});
