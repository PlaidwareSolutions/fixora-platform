import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';
import { FIXTURE_CODE, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-TECH-014 D-2 over the real pipeline, the real PostgreSQL and the real Customer & Identity
 * `Authorizer` with the migrated seeds: `GET /technicians/{id}/my-credential-status`. The matrix row
 * in `supply-matrix.integration.test.ts` proves who is allowed and refused; this suite proves what the
 * technician is told: the server-held states an alert is drawn from (suspended, blocked, a credential's
 * status), on the caller's own record in any status, and the same refusal for every other record.
 */

interface Eligibility {
  readonly eligible: boolean;
  readonly reason_codes: readonly string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function masked(body: Record<string, unknown>): Record<string, unknown> {
  const meta = body.meta as Record<string, unknown> | undefined;
  if (meta === undefined) return body;
  const ids = Object.fromEntries(
    Object.entries(meta).map(([key, value]) => {
      if (key !== 'correlation_id' && key !== 'request_id') return [key, value];
      if (typeof value !== 'string' || !UUID.test(value)) throw new Error(`meta.${key} is no id`);
      return [key, '<id>'];
    }),
  );
  return { ...body, meta: ids };
}

describe('FIX-TECH-014: the technician own credential status over HTTP', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: Person;

  beforeAll(async () => {
    api = await startIdentityApi();
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    world.reset();
  });

  const read = (who: Person, technicianId: string) =>
    world.get(who, 'getMyCredentialStatus', `/technicians/${technicianId}/my-credential-status`);

  test('an ACTIVE technician reads one answer; a block and a suspension are stated by the server; nothing is written', async () => {
    const company = await world.company();
    const person = await world.member(company.id, 'technician');
    const technician = await world.technicianAt(company, 'ACTIVE', { person });
    // the company's own credential: counted by eligibility, never listed for the technician (D-3)
    const companyHeld = await world.verifiedCredential(company, null, FIXTURE_CODE);

    const before = await world.fingerprint({
      technicians: [technician.id],
      contractors: [company.id],
    });
    const clear = await read(person, technician.id);
    expect(clear.status).toBe(200);
    expect(clear.data.technician_id).toBe(technician.id);
    expect(clear.data.technician_status).toBe('ACTIVE');
    const credentials = clear.data.credentials as { id: string; status: string }[];
    expect(credentials.map((credential) => credential.status)).toEqual(['VERIFIED']);
    expect(credentials.map((credential) => credential.id)).not.toContain(companyHeld.id);
    expect(clear.data.eligibility).toMatchObject({
      technician_id: technician.id,
      eligible: true,
      reason_codes: [],
    });
    // the administrator's read of the same record gives the same eligibility answer
    const adminRead = await world.get(
      company.admin,
      'getTechnicianEligibility',
      `/technicians/${technician.id}/eligibility`,
    );
    expect(adminRead.data).toEqual(clear.data.eligibility);

    // Trust & Risk's block (the harness port answers BLOCKED): the server names it
    a().supply.control.block = 'BLOCKED';
    const blocked = await read(person, technician.id);
    expect([
      blocked.status,
      (blocked.data.eligibility as Eligibility).eligible,
      (blocked.data.eligibility as Eligibility).reason_codes,
    ]).toEqual([200, false, ['ELIGIBILITY_BLOCKED']]);
    a().supply.control.block = 'CLEAR';
    expect(
      await world.fingerprint({ technicians: [technician.id], contractors: [company.id] }),
    ).toBe(before);

    // staff suspend the technician through the real route: the record stays readable to its person
    const suspended = await world.post(
      staff,
      'suspendTechnician',
      `/manage/technicians/${technician.id}/suspend`,
      { expected_version: technician.version, reason_code: 'CREDENTIAL_EXPIRED' },
    );
    expect([suspended.status, suspended.data.status]).toEqual([200, 'SUSPENDED']);
    const afterSuspension = await read(person, technician.id);
    expect([
      afterSuspension.status,
      afterSuspension.data.technician_status,
      (afterSuspension.data.eligibility as Eligibility).eligible,
      (afterSuspension.data.eligibility as Eligibility).reason_codes,
    ]).toEqual([200, 'SUSPENDED', false, ['TECHNICIAN_NOT_ACTIVE']]);
    // the administrator routes still refuse the technician, even on their own record
    const adminOnly = await world.get(
      person,
      'listTechnicianCredentials',
      `/technicians/${technician.id}/credentials`,
    );
    expect([adminOnly.status, adminOnly.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  test("the caller's own record is read in a closed status too; every other record is refused with the same status, code and body, and nothing is written", async () => {
    const companyA = await world.company();
    const companyB = await world.company();
    const me = await world.member(companyA.id, 'technician');
    const mine = await world.technicianAt(companyA, 'PROFILE_STARTED', { person: me });
    const colleague = await world.technicianAt(companyA, 'PROFILE_STARTED');
    const foreign = await world.technicianAt(companyB, 'PROFILE_STARTED');
    const slot = await world.invite(companyA);
    const companyR = await world.company();
    await world.enroll(me, companyR.id, 'technician');
    const toReject = await world.technicianAt(companyR, 'REVIEW', { person: me });
    const rejected = await world.post(
      staff,
      'rejectTechnician',
      `/manage/technicians/${toReject.id}/reject`,
      { expected_version: toReject.version, reason_code: 'REQUIREMENTS_NOT_MET' },
    );
    expect([rejected.status, rejected.data.status]).toEqual([200, 'REJECTED']);

    const all = [mine.id, colleague.id, foreign.id, slot.id, toReject.id];
    const before = await world.fingerprint({ technicians: all });
    const own = await read(me, mine.id);
    expect([own.status, own.data.technician_status, own.data.credentials]).toEqual([
      200,
      'PROFILE_STARTED',
      [],
    ]);
    // unlike the own-availability routes, a closed record of the caller's is still theirs to read
    const closed = await read(me, toReject.id);
    expect([closed.status, closed.data.technician_status]).toEqual([200, 'REJECTED']);

    const answers: Record<string, unknown> = {};
    for (const [label, id] of Object.entries({
      colleague: colleague.id,
      foreign: foreign.id,
      slot: slot.id,
      unknown: randomUUID(),
    })) {
      const refused = await read(me, id);
      answers[label] = [refused.status, masked(refused.body)];
    }
    const distinct = new Set(Object.values(answers).map((answer) => JSON.stringify(answer)));
    expect(distinct.size).toBe(1);
    expect((answers.colleague as [number, unknown])[0]).toBe(403);
    expect(await world.fingerprint({ technicians: all })).toBe(before);
  });
  test('review note: the own record of a person whose membership of the company ended is refused, and nothing is written', async () => {
    const company = await world.company();
    const person = await world.member(company.id, 'technician');
    const technician = await world.technicianAt(company, 'PROFILE_STARTED', { person });
    expect((await read(person, technician.id)).status).toBe(200);
    // removed from the company as RemoveOrganizationMember does: the roles revoked, then the membership
    // ended (the guards require this order; the matrix's former member is built the same way)
    await world.sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
      [person.userId, company.id],
    );
    await world.endMembership(company.id, person.userId);
    const before = await world.fingerprint({ technicians: [technician.id] });
    const refused = await read(person, technician.id);
    expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await world.fingerprint({ technicians: [technician.id] })).toBe(before);
  });
});
