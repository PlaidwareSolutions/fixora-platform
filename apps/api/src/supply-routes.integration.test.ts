import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';
import { SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SUP-002 through the real pipeline, the real PostgreSQL and the real Customer & Identity
 * authoriser: the organization is resolved from the resource each route names (ADR-0012 R9
 * amendment; FIX-ID-007 hand-off H-3), the staff decisions are platform-typed and mounted under
 * /manage, the decider's scope is read from Identity, and every response is checked against its
 * schema in `contracts/api/openapi.yaml` by `call`.
 */

const hoursAgo = (n: number): string => new Date(Date.now() - n * 3_600_000).toISOString();
/** Founder round 10 decision 3: a technician's own routes refuse a session begun over 12 hours ago. */
const SESSIONS = {
  'eleven-hours': {
    authenticatedAt: hoursAgo(0),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: hoursAgo(11),
  },
  'thirteen-hours': {
    authenticatedAt: hoursAgo(0),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: hoursAgo(13),
  },
  'homeowner-29-days': {
    authenticatedAt: hoursAgo(29 * 24),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: hoursAgo(29 * 24),
  },
} as const;

interface Person {
  readonly principal: Principal;
  readonly userId: string;
}

describe('FIX-SUP-002 Supply routes through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => a().database.transaction(async (tx) => [...(await tx.query<Row>(text, params)).rows]);

  let staff: Person;
  let stranger: Person;

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
    a().authorizer.useReal();
    staff = await activeUser(a());
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
      [staff.userId],
    );
    stranger = await activeUser(a());
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    const control = a().supply.control;
    control.scope = 'real';
    control.gate = 'allow';
    control.requirements = 'none';
    control.block = 'CLEAR';
    control.area = 'COVERED';
    control.regionLookupFails = false;
  });

  /** A member of an organization with a role, written straight to the tables (the join the authoriser reads). */
  async function member(organizationId: string, roleKey: string): Promise<Person> {
    const user = await activeUser(a());
    await sql(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
      [organizationId, user.userId],
    );
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = $3",
      [user.userId, organizationId, roleKey],
    );
    return user;
  }

  const post = (
    who: Person,
    operationId: string,
    path: string,
    body?: unknown,
  ): Promise<CallResult> =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      principal: who.principal,
      ...(body === undefined ? {} : { body }),
    });
  const get = (who: Person, operationId: string, path: string): Promise<CallResult> =>
    a().call({ operationId, method: 'GET', path: `/api/v1${path}`, principal: who.principal });

  interface Company {
    readonly id: string;
    readonly admin: Person;
    readonly tech: Person;
  }

  async function company(): Promise<Company> {
    const created = await post(staff, 'createContractor', '/manage/contractors', {
      legal_name: 'Fixture Heating LLC',
    });
    expect(created.status).toBe(201);
    const id = created.data.id as string;
    return {
      id,
      admin: await member(id, 'contractor_admin'),
      tech: await member(id, 'technician'),
    };
  }

  async function invitedSlot(c: Company): Promise<{ id: string; version: number }> {
    const invited = await post(c.admin, 'inviteTechnician', `/contractors/${c.id}/technicians`);
    expect(invited.status).toBe(201);
    expect(invited.data).not.toHaveProperty('user_id');
    return { id: invited.data.id as string, version: invited.data.version as number };
  }

  test('the administrator works inside their company; the same calls on another company, and on unknown ids, answer 403 alike (H-3)', async () => {
    const a1 = await company();
    const b1 = await company();
    const slotA = await invitedSlot(a1);
    const slotB = await invitedSlot(b1);
    const credentialB = await post(
      b1.admin,
      'submitContractorCredential',
      `/contractors/${b1.id}/credentials`,
      {
        credential_code: 'FIXTURE_OTHER',
        kind: 'OTHER',
      },
    );
    expect(credentialB.status).toBe(201);
    const credB = credentialB.data.id as string;

    const own = await get(a1.admin, 'getTechnician', `/technicians/${slotA.id}`);
    expect(own.status).toBe(200);
    expect(own.data).not.toHaveProperty('user_id');

    const unknownId = randomUUID();
    const foreign: readonly (readonly [string, 'GET' | 'POST', string, unknown?])[] = [
      ['getContractor', 'GET', `/contractors/${b1.id}`],
      ['inviteTechnician', 'POST', `/contractors/${b1.id}/technicians`],
      ['getContractorServiceZones', 'GET', `/contractors/${b1.id}/service-zones`],
      ['getTechnician', 'GET', `/technicians/${slotB.id}`],
      ['getTechnicianSkills', 'GET', `/technicians/${slotB.id}/skills`],
      ['getTechnicianAvailability', 'GET', `/technicians/${slotB.id}/availability`],
      ['getTechnicianServiceZones', 'GET', `/technicians/${slotB.id}/service-zones`],
      ['listTechnicianCredentials', 'GET', `/technicians/${slotB.id}/credentials`],
      ['getTechnicianEligibility', 'GET', `/technicians/${slotB.id}/eligibility`],
      ['getCredential', 'GET', `/credentials/${credB}`],
      [
        'assignTechnicianSkills',
        'POST',
        `/technicians/${slotB.id}/skills`,
        { expected_version: slotB.version, skill_ids: [] },
      ],
      [
        'deactivateTechnician',
        'POST',
        `/technicians/${slotB.id}/deactivate`,
        { expected_version: slotB.version, reason_code: 'FIXTURE' },
      ],
      [
        'submitTechnicianCredential',
        'POST',
        `/technicians/${slotB.id}/credentials`,
        { credential_code: 'FIXTURE_OTHER', kind: 'OTHER' },
      ],
      [
        'requestCredentialEvidenceUpload',
        'POST',
        `/credentials/${credB}/evidence-uploads`,
        { content_type: 'application/pdf', size_bytes: 10 },
      ],
      [
        'confirmCredentialEvidenceUpload',
        'POST',
        `/credentials/${credB}/evidence-uploads/${unknownId}/confirm`,
      ],
      [
        'setContractorServiceZones',
        'POST',
        `/contractors/${b1.id}/service-zones`,
        { expected_version: 1, zones: [] },
      ],
      [
        'setTechnicianServiceZones',
        'POST',
        `/technicians/${slotB.id}/service-zones`,
        { expected_version: 1, zones: [] },
      ],
      [
        'submitContractorCredential',
        'POST',
        `/contractors/${b1.id}/credentials`,
        { credential_code: 'FIXTURE_OTHER', kind: 'OTHER' },
      ],
      [
        'recordInsurance',
        'POST',
        `/contractors/${b1.id}/insurance`,
        {
          credential_code: 'FIXTURE_INS',
          carrier_name: 'X',
          policy_number: 'Y',
          effective_at: '2026-01-01T00:00:00Z',
        },
      ],
      [
        'setTechnicianAvailability',
        'POST',
        `/technicians/${slotB.id}/availability`,
        { expected_version: slotB.version, windows: [] },
      ],
      // unknown ids resolve to no organization and are denied like a foreign one
      ['getTechnician', 'GET', `/technicians/${unknownId}`],
      ['getCredential', 'GET', `/credentials/${unknownId}`],
      ['getContractor', 'GET', `/contractors/${unknownId}`],
    ];
    for (const [operationId, method, path, body] of foreign) {
      const refused =
        method === 'GET'
          ? await get(a1.admin, operationId, path)
          : await post(a1.admin, operationId, path, body);
      expect([operationId, refused.status, refused.code]).toEqual([
        operationId,
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    // H-3 attack: the caller names their own company (A) in the body and the query against B's
    // resource. The decision is made on B, the resource's own contractor, and is a refusal.
    const seen = a().authorizer.requests.length;
    const attackBody = await post(
      a1.admin,
      'assignTechnicianSkills',
      `/technicians/${slotB.id}/skills`,
      {
        expected_version: slotB.version,
        skill_ids: [],
        contractor_id: a1.id,
        organization_id: a1.id,
      },
    );
    expect([attackBody.status, attackBody.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const attackQuery = await get(
      a1.admin,
      'getTechnician',
      `/technicians/${slotB.id}?contractor_id=${a1.id}&organization_id=${a1.id}`,
    );
    expect(attackQuery.status).toBe(403);
    const decided = a().authorizer.requests.slice(seen);
    expect(decided.map((request) => request.organizationId)).toEqual([b1.id, b1.id]);

    // a technician of A is neither an administrator of A nor of B
    expect((await get(a1.tech, 'getTechnician', `/technicians/${slotA.id}`)).status).toBe(403);
    expect((await get(stranger, 'getTechnician', `/technicians/${slotA.id}`)).status).toBe(403);
  });

  test('every decision is a staff route: a contractor administrator and a technician are refused, even on their own company', async () => {
    const c = await company();
    const slot = await invitedSlot(c);
    const credential = await post(
      c.admin,
      'submitContractorCredential',
      `/contractors/${c.id}/credentials`,
      {
        credential_code: 'FIXTURE_OTHER',
        kind: 'OTHER',
      },
    );
    const credentialId = credential.data.id as string;
    const decisions: readonly (readonly [string, string, unknown])[] = [
      ['createContractor', '/manage/contractors', { legal_name: 'X' }],
      [
        'confirmOnboardingStep',
        `/manage/technicians/${slot.id}/steps/identity/confirm`,
        { expected_version: 1 },
      ],
      [
        'confirmPaymentReadiness',
        `/manage/technicians/${slot.id}/payment-readiness/confirm`,
        { expected_version: 1, reason_code: 'PAYEE_DETAILS_VERIFIED' },
      ],
      ['approveTechnician', `/manage/technicians/${slot.id}/approve`, { expected_version: 1 }],
      [
        'rejectTechnician',
        `/manage/technicians/${slot.id}/reject`,
        { expected_version: 1, reason_code: 'REQUIREMENTS_NOT_MET' },
      ],
      ['activateTechnician', `/manage/technicians/${slot.id}/activate`, { expected_version: 1 }],
      [
        'suspendTechnician',
        `/manage/technicians/${slot.id}/suspend`,
        { expected_version: 1, reason_code: 'CREDENTIAL_EXPIRED' },
      ],
      [
        'recordBackgroundCheck',
        `/manage/technicians/${slot.id}/background-checks`,
        { provider_key: 'x', provider_reference: 'y' },
      ],
      [
        'startCredentialVerification',
        `/manage/credentials/${credentialId}/start-verification`,
        { expected_version: 1 },
      ],
      ['verifyCredential', `/manage/credentials/${credentialId}/verify`, { expected_version: 1 }],
      [
        'rejectCredential',
        `/manage/credentials/${credentialId}/reject`,
        { expected_version: 1, reason_code: 'DOCUMENT_UNREADABLE' },
      ],
    ];
    for (const who of [c.admin, c.tech, stranger]) {
      for (const [operationId, path, body] of decisions) {
        const refused = await post(
          who,
          operationId,
          `/api/v1${path}`.slice('/api/v1'.length),
          body,
        );
        expect([operationId, refused.status, refused.code]).toEqual([
          operationId,
          403,
          'AUTH_FORBIDDEN',
        ]);
      }
    }
    // nothing moved
    const row = await sql<{ status: string; version: number }>(
      'SELECT status, version FROM supply.technicians WHERE id = $1',
      [slot.id],
    );
    expect(row).toEqual([{ status: 'INVITED', version: 1 }]);
  });

  test('the technician self routes refuse a session begun over 12 hours ago, on the real pipeline; a younger one and the admin surface pass', async () => {
    const c = await company();
    const slot = await invitedSlot(c);
    const as = (who: Person, name: string): Person => ({
      ...who,
      principal: sessionAs(who.principal, name),
    });
    const claimPath = `/technicians/${slot.id}/profile`;
    const mePath = `/contractors/${c.id}/technicians/me`;

    for (const name of ['thirteen-hours', 'homeowner-29-days']) {
      const tech = as(c.tech, name);
      const refused = [
        await post(tech, 'createTechnicianProfile', claimPath, { expected_version: slot.version }),
        await post(tech, 'submitTechnicianProfile', `${claimPath}/submit`, {
          expected_version: slot.version,
        }),
        await get(tech, 'getMyTechnician', mePath),
        await get(tech, 'listClaimableTechnicians', `/contractors/${c.id}/technicians/claimable`),
      ];
      expect(
        refused.map((r) => [r.status, r.code]),
        name,
      ).toEqual(Array(4).fill([401, 'AUTH_SESSION_TOO_OLD']));
    }
    // nothing was written by the refused claim: the slot is still INVITED at its version
    expect(
      await sql('SELECT status, version FROM supply.technicians WHERE id = $1', [slot.id]),
    ).toEqual([{ status: 'INVITED', version: slot.version }]);

    // eleven hours passes (the staff limit of 8 hours is not the technician's)
    const young = as(c.tech, 'eleven-hours');
    const claimed = await post(young, 'createTechnicianProfile', claimPath, {
      expected_version: slot.version,
    });
    expect([claimed.status, claimed.data.status]).toEqual([200, 'PROFILE_STARTED']);
    expect((await get(young, 'getMyTechnician', mePath)).status).toBe(200);

    // the contractor administrator's surface does not carry the rule
    const admin = as(c.admin, 'thirteen-hours');
    expect((await get(admin, 'getTechnician', `/technicians/${slot.id}`)).status).toBe(200);
    expect(
      (await get(as(c.admin, 'homeowner-29-days'), 'getTechnician', `/technicians/${slot.id}`))
        .status,
    ).toBe(200);
  });

  test('the claimable slot (FIX-VS-003 7.5): only the oldest INVITED slot with no person of that company, as one item of two fields; empty once the caller holds a record', async () => {
    const c = await company();
    const other = await company();
    const claimablePath = `/contractors/${c.id}/technicians/claimable`;
    const ids = (r: CallResult): string[] =>
      (r.data.technicians as { id: string }[]).map((item) => item.id);

    const taken = await invitedSlot(c);
    const closed = await invitedSlot(c);
    const first = await invitedSlot(c);
    const second = await invitedSlot(c);
    await invitedSlot(other);
    // a slot another technician claimed, and a slot the administrator closed, are not open
    const colleague = await member(c.id, 'technician');
    const claimedByColleague = await post(
      colleague,
      'createTechnicianProfile',
      `/technicians/${taken.id}/profile`,
      { expected_version: taken.version },
    );
    expect(claimedByColleague.status).toBe(200);
    const deactivated = await post(
      c.admin,
      'deactivateTechnician',
      `/technicians/${closed.id}/deactivate`,
      { expected_version: closed.version, reason_code: 'FIXTURE' },
    );
    expect([deactivated.status, deactivated.data.status]).toEqual([200, 'INACTIVE']);

    // the oldest open slot only: the second open slot is not answered, nor how many are open
    const listed = await get(c.tech, 'listClaimableTechnicians', claimablePath);
    expect(listed.status).toBe(200);
    expect(listed.data.contractor_id).toBe(c.id);
    expect(listed.data.technicians).toEqual([{ id: first.id, version: first.version }]);
    expect(Object.keys(listed.data).sort()).toEqual(['contractor_id', 'technicians']);

    // the colleague holds a record in this company: nothing to claim
    const colleagueList = await get(colleague, 'listClaimableTechnicians', claimablePath);
    expect([colleagueList.status, ids(colleagueList)]).toEqual([200, []]);

    // the caller claims the oldest; their list empties, another member now sees the next one
    const claim = await post(
      c.tech,
      'createTechnicianProfile',
      `/technicians/${first.id}/profile`,
      {
        expected_version: first.version,
      },
    );
    expect(claim.status).toBe(200);
    expect(ids(await get(c.tech, 'listClaimableTechnicians', claimablePath))).toEqual([]);
    const newcomer = await member(c.id, 'technician');
    expect(ids(await get(newcomer, 'listClaimableTechnicians', claimablePath))).toEqual([
      second.id,
    ]);

    // the holder of a record who tries to claim another open slot (a second tab) is refused 409:
    // the one-record-per-company key turns the claim into a write conflict, and nothing changes
    const again = await post(
      c.tech,
      'createTechnicianProfile',
      `/technicians/${second.id}/profile`,
      {
        expected_version: second.version,
      },
    );
    expect([again.status, again.code]).toEqual([409, 'SUPPLY_WRITE_CONFLICT']);
    expect(
      await sql('SELECT status, user_id FROM supply.technicians WHERE id = $1', [second.id]),
    ).toEqual([{ status: 'INVITED', user_id: null }]);
  });

  test('the claimable slot: staff and an unregistered caller are refused; a record in another company does not count; an INACTIVE or REJECTED own record still empties it', async () => {
    const c = await company();
    const claimablePath = `/contractors/${c.id}/technicians/claimable`;
    const open = await invitedSlot(c);

    // platform staff hold no technician membership of the company
    const byStaff = await get(staff, 'listClaimableTechnicians', claimablePath);
    expect([byStaff.status, byStaff.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    // a signed-in principal with no Fixora account
    const unregistered = await a().call({
      operationId: 'listClaimableTechnicians',
      method: 'GET',
      path: `/api/v1${claimablePath}`,
      principal: a().principal(),
    });
    expect([unregistered.status, unregistered.code]).toEqual([403, 'API_ACTOR_NOT_REGISTERED']);

    // a technician of both companies whose only record is in the OTHER company still sees this one's slot
    const other = await company();
    const both = await member(other.id, 'technician');
    await sql(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
      [c.id, both.userId],
    );
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = 'technician'",
      [both.userId, c.id],
    );
    const elsewhere = await invitedSlot(other);
    expect(
      (
        await post(both, 'createTechnicianProfile', `/technicians/${elsewhere.id}/profile`, {
          expected_version: elsewhere.version,
        })
      ).status,
    ).toBe(200);
    const seen = await get(both, 'listClaimableTechnicians', claimablePath);
    expect(seen.data.technicians).toEqual([{ id: open.id, version: open.version }]);

    // an own record that ended (INACTIVE) still holds the one place: empty
    const ended = await member(c.id, 'technician');
    const endedSlot = await invitedSlot(c);
    const endedClaim = await post(
      ended,
      'createTechnicianProfile',
      `/technicians/${endedSlot.id}/profile`,
      { expected_version: endedSlot.version },
    );
    const inactive = await post(
      c.admin,
      'deactivateTechnician',
      `/technicians/${endedSlot.id}/deactivate`,
      { expected_version: endedClaim.data.version, reason_code: 'FIXTURE' },
    );
    expect(inactive.data.status).toBe('INACTIVE');
    expect((await get(ended, 'listClaimableTechnicians', claimablePath)).data.technicians).toEqual(
      [],
    );

    // REJECTED: walked to REVIEW through the real routes and rejected by independent staff
    const world = new SupplyWorld(a());
    await world.start();
    const wc = await world.company();
    await world.invite(wc); // an open slot of that company
    const rejectedPerson = await world.member(wc.id, 'technician');
    const inReview = await world.technicianAt(wc, 'REVIEW', { person: rejectedPerson });
    const rejected = await world.post(
      world.reviewer,
      'rejectTechnician',
      `/manage/technicians/${inReview.id}/reject`,
      { expected_version: inReview.version, reason_code: 'REQUIREMENTS_NOT_MET' },
    );
    expect([rejected.status, rejected.data.status]).toEqual([200, 'REJECTED']);
    const afterReject = await world.get(
      rejectedPerson,
      'listClaimableTechnicians',
      `/contractors/${wc.id}/technicians/claimable`,
    );
    expect([afterReject.status, afterReject.data.technicians]).toEqual([200, []]);
    world.reset();
  });

  test('onboarding to ACTIVE over HTTP: the claim, the gates, the manual payment record and invariant 4 from real memberships', async () => {
    const c = await company();
    const other = await company();
    const slot = await invitedSlot(c);
    const control = a().supply.control;

    // another company's technician cannot claim the slot; the technician of this company can, once
    const foreignClaim = await post(
      other.tech,
      'createTechnicianProfile',
      `/technicians/${slot.id}/profile`,
      {
        expected_version: slot.version,
      },
    );
    expect(foreignClaim.status).toBe(403);
    const claim = await post(c.tech, 'createTechnicianProfile', `/technicians/${slot.id}/profile`, {
      expected_version: slot.version,
    });
    expect([claim.status, claim.data.status]).toEqual([200, 'PROFILE_STARTED']);
    expect(claim.data).not.toHaveProperty('user_id');
    const colleague = await member(c.id, 'technician');
    const second = await post(
      colleague,
      'createTechnicianProfile',
      `/technicians/${slot.id}/profile`,
      {
        expected_version: claim.data.version,
      },
    );
    expect([second.status, second.code]).toEqual([409, 'SUPPLY_PROFILE_NOT_CLAIMABLE']);
    const intruder = await post(
      colleague,
      'submitTechnicianProfile',
      `/technicians/${slot.id}/profile/submit`,
      {
        expected_version: claim.data.version,
      },
    );
    expect([intruder.status, intruder.code]).toEqual([403, 'SUPPLY_ACTOR_NOT_PERMITTED']);
    const mine = await get(c.tech, 'getMyTechnician', `/contractors/${c.id}/technicians/me`);
    expect([mine.status, mine.data.id]).toEqual([200, slot.id]);
    expect(
      (await get(colleague, 'getMyTechnician', `/contractors/${c.id}/technicians/me`)).status,
    ).toBe(404);

    let version = (
      await post(c.tech, 'submitTechnicianProfile', `/technicians/${slot.id}/profile/submit`, {
        expected_version: claim.data.version,
      })
    ).data.version as number;

    // a policy that cannot answer: undetermined, to a person, and nothing written
    control.gate = 'reject';
    const undetermined = await post(
      staff,
      'confirmOnboardingStep',
      `/manage/technicians/${slot.id}/steps/identity/confirm`,
      {
        expected_version: version,
      },
    );
    expect([undetermined.status, undetermined.code]).toEqual([
      422,
      'SUPPLY_STEP_GATE_UNDETERMINED',
    ]);
    expect(
      (
        await sql('SELECT 1 FROM supply.technicians WHERE id = $1 AND version = $2', [
          slot.id,
          String(version),
        ])
      ).length,
    ).toBe(1);
    control.gate = 'allow';
    for (const step of ['identity', 'documents'] as const) {
      const done = await post(
        staff,
        'confirmOnboardingStep',
        `/manage/technicians/${slot.id}/steps/${step}/confirm`,
        {
          expected_version: version,
        },
      );
      expect(done.status).toBe(200);
      version = done.data.version as number;
    }
    const unknownStep = await post(
      staff,
      'confirmOnboardingStep',
      `/manage/technicians/${slot.id}/steps/payment/confirm`,
      {
        expected_version: version,
      },
    );
    expect([unknownStep.status, unknownStep.code]).toEqual([400, 'SUPPLY_REQUEST_INVALID']);
    const payment = await post(
      staff,
      'confirmPaymentReadiness',
      `/manage/technicians/${slot.id}/payment-readiness/confirm`,
      {
        expected_version: version,
        reason_code: 'PAYEE_DETAILS_VERIFIED',
      },
    );
    expect([payment.status, payment.data.status]).toEqual([200, 'TRAINING_PENDING']);
    version = payment.data.version as number;
    expect(
      await sql<{ confirmed_by_user_id: string; reason_code: string }>(
        'SELECT confirmed_by_user_id, reason_code FROM supply.manual_confirmations WHERE technician_id = $1',
        [slot.id],
      ),
    ).toEqual([{ confirmed_by_user_id: staff.userId, reason_code: 'PAYEE_DETAILS_VERIFIED' }]);
    for (const step of ['training', 'sandbox'] as const) {
      const done = await post(
        staff,
        'confirmOnboardingStep',
        `/manage/technicians/${slot.id}/steps/${step}/confirm`,
        {
          expected_version: version,
        },
      );
      expect(done.status).toBe(200);
      version = done.data.version as number;
    }

    // invariant 4 from the real Identity memberships: a staff member who is also a member of the
    // technician's company cannot approve; a staff member who is not can
    await sql(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
      [c.id, staff.userId],
    );
    const own = await post(staff, 'approveTechnician', `/manage/technicians/${slot.id}/approve`, {
      expected_version: version,
    });
    expect([own.status, own.code]).toEqual([403, 'SUPPLY_SELF_APPROVAL_REFUSED']);
    await sql(
      'UPDATE identity.organization_memberships SET ended_at = now() WHERE organization_id = $1 AND user_id = $2',
      [c.id, staff.userId],
    );
    control.scope = 'reject';
    const unknownScope = await post(
      staff,
      'approveTechnician',
      `/manage/technicians/${slot.id}/approve`,
      {
        expected_version: version,
      },
    );
    expect([unknownScope.status, unknownScope.code]).toEqual([403, 'SUPPLY_DECIDER_SCOPE_UNKNOWN']);
    control.scope = 'real';
    const approved = await post(
      staff,
      'approveTechnician',
      `/manage/technicians/${slot.id}/approve`,
      {
        expected_version: version,
      },
    );
    expect([approved.status, approved.data.service_profile_approved]).toEqual([200, true]);
    version = approved.data.version as number;

    // nobody is eligible without an active requirement set (OD-W3-02), so activation refuses
    const refused = await post(
      staff,
      'activateTechnician',
      `/manage/technicians/${slot.id}/activate`,
      {
        expected_version: version,
      },
    );
    expect([refused.status, refused.code]).toEqual([422, 'SUPPLY_NOT_ELIGIBLE']);
    const eligibility = await get(
      c.admin,
      'getTechnicianEligibility',
      `/technicians/${slot.id}/eligibility`,
    );
    expect(eligibility.data.eligible).toBe(false);
    expect(eligibility.data.reason_codes).toContain('NO_ACTIVE_REQUIREMENTS');
    expect(
      await sql('SELECT 1 FROM supply.technicians WHERE id = $1 AND status = $2', [
        slot.id,
        'APPROVED',
      ]),
    ).toHaveLength(1);
  });

  test('zones: the route confirms the regions with Home Intelligence before the command writes, and a lookup that fails writes nothing', async () => {
    const c = await company();
    const control = a().supply.control;
    const region = randomUUID();
    const before = await get(
      c.admin,
      'getContractorServiceZones',
      `/contractors/${c.id}/service-zones`,
    );
    const version = before.data.version as number;
    const unknown = await post(
      c.admin,
      'setContractorServiceZones',
      `/contractors/${c.id}/service-zones`,
      {
        expected_version: version,
        zones: [{ service_region_id: region }],
      },
    );
    expect([unknown.status, unknown.code]).toEqual([422, 'SUPPLY_REFERENCE_UNKNOWN']);
    control.regionLookupFails = true;
    const failed = await post(
      c.admin,
      'setContractorServiceZones',
      `/contractors/${c.id}/service-zones`,
      {
        expected_version: version,
        zones: [{ service_region_id: region }],
      },
    );
    expect(failed.status).toBeGreaterThanOrEqual(500);
    control.regionLookupFails = false;
    expect(
      (await get(c.admin, 'getContractorServiceZones', `/contractors/${c.id}/service-zones`)).data
        .version,
    ).toBe(version);
    control.regions.add(region);
    const ok = await post(
      c.admin,
      'setContractorServiceZones',
      `/contractors/${c.id}/service-zones`,
      {
        expected_version: version,
        zones: [{ service_region_id: region, postal_code: '77001' }],
      },
    );
    expect([ok.status, (ok.data.zones as unknown[]).length]).toEqual([200, 1]);
    const stale = await post(
      c.admin,
      'setContractorServiceZones',
      `/contractors/${c.id}/service-zones`,
      {
        expected_version: version,
        zones: [],
      },
    );
    expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
  });

  test('credential evidence over HTTP: a private slot, a verified upload, the key under the holder, and no document detail in any answer', async () => {
    const c = await company();
    const slot = await invitedSlot(c);
    const submitted = await post(
      c.admin,
      'submitTechnicianCredential',
      `/technicians/${slot.id}/credentials`,
      {
        credential_code: 'FIXTURE_LICENSE',
        kind: 'LICENSE',
        expires_at: '2030-01-01T00:00:00Z',
        license: {
          license_number: 'needle-778',
          issuing_authority: 'needle-authority-778',
          jurisdiction: 'US-NDQ',
        },
      },
    );
    expect(submitted.status).toBe(201);
    expect(JSON.stringify(submitted.body)).not.toContain('needle-778');
    const credentialId = submitted.data.id as string;
    const upload = await post(
      c.admin,
      'requestCredentialEvidenceUpload',
      `/credentials/${credentialId}/evidence-uploads`,
      {
        content_type: 'application/pdf',
        size_bytes: 100,
      },
    );
    expect(upload.status).toBe(201);
    const key = `technicians/${slot.id}/credentials/${upload.data.evidence_id as string}`;
    const confirmEarly = await post(
      c.admin,
      'confirmCredentialEvidenceUpload',
      `/credentials/${credentialId}/evidence-uploads/${upload.data.evidence_id as string}/confirm`,
    );
    expect([confirmEarly.status, confirmEarly.code]).toEqual([409, 'SUPPLY_EVIDENCE_NOT_UPLOADED']);
    a().supply.store.put(key, { contentType: 'application/pdf', sizeBytes: 100 });
    const confirmed = await post(
      c.admin,
      'confirmCredentialEvidenceUpload',
      `/credentials/${credentialId}/evidence-uploads/${upload.data.evidence_id as string}/confirm`,
    );
    expect([confirmed.status, confirmed.data.verified]).toEqual([200, true]);
    const stored = await sql<{ bucket: string; classification: string }>(
      'SELECT bucket, classification FROM supply.evidence_objects WHERE owner_entity_id = $1',
      [credentialId],
    );
    expect(stored).toEqual([{ bucket: a().supply.store.bucket, classification: 'RESTRICTED' }]);
    // the credential view carries status and dates only
    const view = await get(c.admin, 'getCredential', `/credentials/${credentialId}`);
    expect(Object.keys(view.data).sort()).toEqual([
      'contractor_id',
      'credential_code',
      'decision_reason_code',
      'expires_at',
      'id',
      'kind',
      'status',
      'technician_id',
      'version',
    ]);
    // the typed licence detail is the reviewer's evidence read only (OD-SUP-007-01): the company's
    // reads withhold each value
    const listed = await get(
      c.admin,
      'listTechnicianCredentials',
      `/technicians/${slot.id}/credentials`,
    );
    expect(listed.status).toBe(200);
    expect(JSON.stringify([submitted.body, view.body, listed.body])).not.toMatch(
      /needle-778|needle-authority-778|US-NDQ/,
    );
    // no signed link or key is in any log line
    expect(JSON.stringify(a().sink.records)).not.toMatch(/needle-778|needle-authority-778|US-NDQ/);
    expect(JSON.stringify(a().sink.records)).not.toContain(key);
  });

  test('a credential document asked for again: the same key is the same record and link, a new key is a second record', async () => {
    const c = await company();
    const slot = await invitedSlot(c);
    const submitted = await post(
      c.admin,
      'submitTechnicianCredential',
      `/technicians/${slot.id}/credentials`,
      {
        credential_code: 'FIXTURE_LICENSE',
        kind: 'LICENSE',
        expires_at: '2030-01-01T00:00:00Z',
        license: { license_number: '1', issuing_authority: 'A', jurisdiction: 'US-TX' },
      },
    );
    const credentialId = submitted.data.id as string;
    const ask = (key: string) =>
      a().call({
        operationId: 'requestCredentialEvidenceUpload',
        method: 'POST',
        path: `/api/v1/credentials/${credentialId}/evidence-uploads`,
        principal: c.admin.principal,
        key,
        body: { content_type: 'application/pdf', size_bytes: 100 },
      });
    const records = () =>
      sql('SELECT id FROM supply.evidence_objects WHERE owner_entity_id = $1', [credentialId]);
    const key = `key-${randomUUID()}`;
    const first = await ask(key);
    const again = await ask(key);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.data).toEqual(first.data);
    expect(await records()).toHaveLength(1);
    await ask(`key-${randomUUID()}`);
    expect(await records()).toHaveLength(2);
  });

  test('an HTTP retry with the same Idempotency-Key replays the stored answer and creates nothing', async () => {
    const c = await company();
    const key = `key-${randomUUID()}`;
    const call = () =>
      a().call({
        operationId: 'inviteTechnician',
        method: 'POST',
        path: `/api/v1/contractors/${c.id}/technicians`,
        principal: c.admin.principal,
        key,
      });
    const first = await call();
    const second = await call();
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.data).toEqual(first.data);
    expect(
      await sql('SELECT 1 FROM supply.technicians WHERE contractor_id = $1', [c.id]),
    ).toHaveLength(1);
  });
});
