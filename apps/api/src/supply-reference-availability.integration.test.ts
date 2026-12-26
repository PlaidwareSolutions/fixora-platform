import { randomUUID } from 'node:crypto';

import { createMarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, sessionAs, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-SUP-006 over the real pipeline, the real PostgreSQL and the real Customer & Identity
 * `Authorizer` with the migrated seeds: the acceptance criteria the authorisation matrix does not
 * already prove row by row.
 *
 * AC1  staff enter the three pilot trades and their first skills through the routes the staff script
 *      calls; nothing is seeded (a fresh database holds no trade); `ListTrades` shows them.
 * AC2  an ACTIVE technician gains a skill only through the independent staff command; the contractor
 *      administrator is still refused `SUPPLY_SKILLS_LOCKED`; the skill then reaches the matching read
 *      Fulfillment uses (`techniciansForTrade`).
 * AC3  a technician reads and saves their own availability; every other record (a colleague's,
 *      another company's, an unknown id) is refused with one and the same answer; a person who is a
 *      technician of two companies is authorised in the company that holds the record named.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A response body with its two per-request identifiers checked and masked; everything else kept. */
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

const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  'not-recent': {
    authenticatedAt: minutes(20),
    factors: ['email_code', 'totp'],
    emailVerified: false,
    sessionStartedAt: minutes(20),
  },
} as const;

/** The pilot trades of founder round 20 (D-2a) and the codes staff enter (FIX-SUP-006 requirement). */
const PILOT = [
  ['ELECTRICAL', 'ELECTRICAL_SERVICE'],
  ['HVAC', 'HVAC_SERVICE'],
  ['PLUMBING', 'PLUMBING_SERVICE'],
] as const;

describe('FIX-SUP-006: reference data, the post-review skill change and the technician own availability', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: Person;

  beforeAll(async () => {
    api = await startIdentityApi({ sessions: SESSIONS });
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

  const count = async (sql: string, params: readonly (string | null)[] = []): Promise<number> =>
    Number((await world.sql<{ n: string }>(sql, params))[0]?.n);

  test('AC1: staff enter HVAC, PLUMBING and ELECTRICAL with their first skills as data; nothing is seeded, a retry replays, a duplicate is a conflict, and ListTrades shows them', async () => {
    // no migration seeds a trade or a skill: the migrated database holds none
    expect(await count('SELECT count(*)::text AS n FROM supply.trades')).toBe(0);
    expect(await count('SELECT count(*)::text AS n FROM supply.skills')).toBe(0);
    const empty = await world.get(staff, 'listTradesWithSkills', '/manage/trades');
    expect([empty.status, empty.data.trades]).toEqual([200, []]);

    for (const [tradeCode, skillCode] of PILOT) {
      const key = `key-${randomUUID()}`;
      const trade = await world.call(
        staff,
        'POST',
        'createTrade',
        '/manage/trades',
        {
          trade_code: tradeCode,
        },
        key,
      );
      expect([trade.status, trade.data.trade_code, trade.data.skills]).toEqual([
        201,
        tradeCode,
        [],
      ]);
      // the staff script's retry of an unknown outcome: the same key replays the stored answer
      const replay = await world.call(
        staff,
        'POST',
        'createTrade',
        '/manage/trades',
        {
          trade_code: tradeCode,
        },
        key,
      );
      expect([replay.status, replay.data.id, replay.headers.get('idempotency-replayed')]).toEqual([
        201,
        trade.data.id,
        'true',
      ]);
      // a second create under a new key is a conflict, never a second row
      const again = await world.post(staff, 'createTrade', '/manage/trades', {
        trade_code: tradeCode,
      });
      expect([again.status, again.code]).toEqual([409, 'SUPPLY_WRITE_CONFLICT']);
      const skill = await world.post(
        staff,
        'createSkill',
        `/manage/trades/${String(trade.data.id)}/skills`,
        { skill_code: skillCode },
      );
      expect([skill.status, skill.data.trade_code, skill.data.skill_code]).toEqual([
        201,
        tradeCode,
        skillCode,
      ]);
    }
    expect(await count('SELECT count(*)::text AS n FROM supply.trades')).toBe(3);
    expect(await count('SELECT count(*)::text AS n FROM supply.skills')).toBe(3);

    const listed = await world.get(staff, 'listTradesWithSkills', '/manage/trades');
    expect(
      (listed.data.trades as { trade_code: string; skills: { skill_code: string }[] }[]).map(
        (t) => [t.trade_code, t.skills.map((s) => s.skill_code)],
      ),
    ).toEqual(PILOT.map(([t, s]) => [t, [s]]));
    // the contractor-facing ListTrades (getServiceZoneOptions) reads the same rows
    const company = await world.company();
    const options = await world.get(
      company.admin,
      'getServiceZoneOptions',
      `/contractors/${company.id}/service-zone-options`,
    );
    expect((options.data.trades as { trade_code: string }[]).map((t) => t.trade_code)).toEqual(
      PILOT.map(([t]) => t),
    );
    // each create is one audit row naming the staff member; the refused duplicates wrote none
    const audit = await world.sql<{ action: string; actor_id: string; n: string }>(
      "SELECT action, actor_id, count(*)::text AS n FROM platform.audit_events WHERE action IN ('trade.create', 'skill.create') GROUP BY action, actor_id ORDER BY action",
    );
    expect(audit).toEqual([
      { action: 'skill.create', actor_id: staff.userId, n: '3' },
      { action: 'trade.create', actor_id: staff.userId, n: '3' },
    ]);

    // not staff, or staff whose last sign-in is older than 15 minutes: refused, nothing written
    const outsider = await world.member(company.id, 'contractor_admin');
    const refusedAdmin = await world.post(outsider, 'createTrade', '/manage/trades', {
      trade_code: 'FIXTURE_REFUSED',
    });
    expect([refusedAdmin.status, refusedAdmin.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const stale = await world.post(
      { ...staff, principal: sessionAs(staff.principal, 'not-recent') },
      'createTrade',
      '/manage/trades',
      { trade_code: 'FIXTURE_REFUSED' },
    );
    expect([stale.status, stale.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
    expect(await count('SELECT count(*)::text AS n FROM supply.trades')).toBe(3);
    // two simultaneous creates of one code over HTTP: exactly one 201 and one 409 (review m4)
    const raced = await Promise.all(
      [0, 1].map(() =>
        world.post(staff, 'createTrade', '/manage/trades', { trade_code: 'FIXTURE_RACE' }),
      ),
    );
    expect(raced.map((answer) => [answer.status, answer.code ?? null]).sort()).toEqual([
      [201, null],
      [409, 'SUPPLY_WRITE_CONFLICT'],
    ]);
    expect(
      await count(
        "SELECT count(*)::text AS n FROM supply.trades WHERE trade_code = 'FIXTURE_RACE'",
      ),
    ).toBe(1);
  });

  describe('AC2: the post-review skill change', () => {
    async function skillOf(tradeCode: string): Promise<string> {
      const listed = await world.get(staff, 'listTradesWithSkills', '/manage/trades');
      const trade = (listed.data.trades as { trade_code: string; skills: { id: string }[] }[]).find(
        (t) => t.trade_code === tradeCode,
      );
      const id = trade?.skills[0]?.id;
      if (id === undefined) throw new Error(`no skill of ${tradeCode}`);
      return id;
    }

    test('an ACTIVE technician gains a skill only through independent staff with a reason; the administrator stays locked; the matching read then sees them', async () => {
      const facade = createMarketplaceSupplyFacade({ database: a().database });
      const company: Company = await world.company();
      const technician = await world.technicianAt(company, 'ACTIVE');
      const hvac = await skillOf('HVAC');
      expect((await facade.techniciansForTrade('HVAC', 50))?.technicianIds).not.toContain(
        technician.id,
      );
      const path = `/manage/technicians/${technician.id}/skills`;
      const body = (extra: Record<string, unknown> = {}) => ({
        expected_version: technician.version,
        skill_ids: [hvac],
        reason_code: 'PILOT_TRADE_ONBOARDING',
        ...extra,
      });

      // the company's own command stays locked from review on (FIX-SUP-002 D14)
      const locked = await world.post(
        company.admin,
        'assignTechnicianSkills',
        `/technicians/${technician.id}/skills`,
        { expected_version: technician.version, skill_ids: [hvac] },
      );
      expect([locked.status, locked.code]).toEqual([409, 'SUPPLY_SKILLS_LOCKED']);
      // a staff member who is also an administrator of the company is not independent (invariant 4)
      const insider = await world.staffUser();
      await world.enroll(insider, company.id, 'contractor_admin');
      const own = await world.post(insider, 'reviseTechnicianSkills', path, body());
      expect([own.status, own.code]).toEqual([403, 'SUPPLY_SELF_APPROVAL_REFUSED']);
      // a staff member who is a Supply technician of the company, though no longer an Identity member
      // of it (the FIX-RISK-012 SEC-1 shape), is not independent either
      const colleagueStaff = await world.staffUser();
      await world.enroll(colleagueStaff, company.id, 'technician');
      await world.technicianAt(company, 'PROFILE_STARTED', { person: colleagueStaff });
      await world.sql(
        'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
        [colleagueStaff.userId, company.id],
      );
      await world.endMembership(company.id, colleagueStaff.userId);
      const colleague = await world.post(colleagueStaff, 'reviseTechnicianSkills', path, body());
      expect([colleague.status, colleague.code]).toEqual([403, 'SUPPLY_SELF_APPROVAL_REFUSED']);
      // the technician themself holding staff is not independent (review m4)
      const selfStaff = await world.staffUser();
      await world.enroll(selfStaff, company.id, 'technician');
      const ownRecord = await world.technicianAt(company, 'REVIEW', { person: selfStaff });
      const selfRevise = await world.post(
        selfStaff,
        'reviseTechnicianSkills',
        `/manage/technicians/${ownRecord.id}/skills`,
        { expected_version: ownRecord.version, skill_ids: [hvac], reason_code: 'FIXTURE_REASON' },
      );
      expect([selfRevise.status, selfRevise.code]).toEqual([403, 'SUPPLY_SELF_APPROVAL_REFUSED']);
      // memberships that cannot be read fail closed (the harness's Identity scope fault, review m4)
      world.api.supply.control.scope = 'reject';
      const unreadable = await world.post(staff, 'reviseTechnicianSkills', path, body());
      world.api.supply.control.scope = 'real';
      expect([unreadable.status, unreadable.code]).toEqual([403, 'SUPPLY_DECIDER_SCOPE_UNKNOWN']);
      // a reason is required
      const reasonless = await world.post(staff, 'reviseTechnicianSkills', path, {
        expected_version: technician.version,
        skill_ids: [hvac],
      });
      expect([reasonless.status, reasonless.code]).toEqual([400, 'SUPPLY_REQUEST_INVALID']);
      expect(
        await count(
          'SELECT count(*)::text AS n FROM supply.technician_skills WHERE technician_id = $1',
          [technician.id],
        ),
      ).toBe(0);

      // the independent staff member, with a reason
      const done = await world.post(staff, 'reviseTechnicianSkills', path, body());
      expect([done.status, done.data.status, done.data.version]).toEqual([
        200,
        'ACTIVE',
        technician.version + 1,
      ]);
      const [row] = await world.sql<{
        actor_id: string;
        reason: string;
        before_summary: unknown;
        after_summary: unknown;
      }>(
        "SELECT actor_id, reason, before_summary, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'technician.skills-revise'",
        [technician.id],
      );
      expect(row).toEqual({
        actor_id: staff.userId,
        reason: 'PILOT_TRADE_ONBOARDING',
        before_summary: { skill_ids: [], version: technician.version },
        after_summary: { skill_ids: [hvac], version: technician.version + 1, status: 'ACTIVE' },
      });
      // what matching reads: the technician is now a candidate of the trade, with the skill
      const candidates = await facade.techniciansForTrade('HVAC', 50);
      expect(candidates?.skillIds).toEqual([hvac]);
      expect(candidates?.technicianIds).toContain(technician.id);
      expect((await facade.technicianEligibilityFacts(technician.id))?.skillIds).toEqual([hvac]);
      // and not of another trade
      expect((await facade.techniciansForTrade('PLUMBING', 50))?.technicianIds).not.toContain(
        technician.id,
      );
      // the administrator is still locked after staff acted
      const stillLocked = await world.post(
        company.admin,
        'assignTechnicianSkills',
        `/technicians/${technician.id}/skills`,
        { expected_version: technician.version + 1, skill_ids: [] },
      );
      expect([stillLocked.status, stillLocked.code]).toEqual([409, 'SUPPLY_SKILLS_LOCKED']);
    });
  });

  describe("AC3: the technician's own availability", () => {
    const WINDOW = { starts_at: '2026-12-01T14:00:00Z', ends_at: '2026-12-01T18:00:00Z' };

    test('the technician reads and replaces their own windows; the change is audited and published as before', async () => {
      const company = await world.company();
      const person = await world.member(company.id, 'technician');
      const technician = await world.technicianAt(company, 'PROFILE_STARTED', { person });
      const path = `/technicians/${technician.id}/my-availability`;
      const read = await world.get(person, 'getMyAvailability', path);
      expect([read.status, read.data]).toEqual([
        200,
        {
          technician_id: technician.id,
          version: technician.version,
          windows: [],
          // G-TECH-020-3: no service zone yet, so no market and no zone (never a default one)
          time_zone: null,
          service_area_time_zones: [],
        },
      ]);
      const saved = await world.post(person, 'setMyAvailability', path, {
        expected_version: technician.version,
        windows: [WINDOW],
      });
      expect([saved.status, saved.data.version]).toEqual([200, technician.version + 1]);
      const again = await world.get(person, 'getMyAvailability', path);
      expect(again.data.windows).toEqual([
        { starts_at: '2026-12-01T14:00:00.000Z', ends_at: '2026-12-01T18:00:00.000Z' },
      ]);
      // a stale version is a conflict, not an overwrite
      const stale = await world.post(person, 'setMyAvailability', path, {
        expected_version: technician.version,
        windows: [],
      });
      expect([stale.status, stale.code]).toEqual([409, 'VERSION_CONFLICT']);
      // the audit row names the technician; the availability event follows, a count only
      const audit = await world.sql<{ actor_id: string; after_summary: unknown }>(
        "SELECT actor_id, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'technician.availability-set'",
        [technician.id],
      );
      expect(audit).toEqual([
        {
          actor_id: person.userId,
          after_summary: {
            window_count: 1,
            version: technician.version + 1,
            windows: ['2026-12-01T14:00:00.000Z/2026-12-01T18:00:00.000Z'],
          },
        },
      ]);
      expect(
        await count(
          "SELECT count(*)::text AS n FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.marketplace_supply.technician_availability_changed'",
          [technician.id],
        ),
      ).toBe(1);
      // the administrator routes still refuse the technician, even on their own record
      const admin = await world.get(
        person,
        'getTechnicianAvailability',
        `/technicians/${technician.id}/availability`,
      );
      expect([admin.status, admin.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    });

    test("every record that is not the caller's own is refused with the same status, code and body, and nothing is written", async () => {
      const companyA = await world.company();
      const companyB = await world.company();
      const me = await world.member(companyA.id, 'technician');
      const mine = await world.technicianAt(companyA, 'PROFILE_STARTED', { person: me });
      const colleague = await world.technicianAt(companyA, 'PROFILE_STARTED');
      const foreign = await world.technicianAt(companyB, 'PROFILE_STARTED');
      const slot = await world.invite(companyA); // an invited slot: no person owns it
      // review m1: the caller's OWN records in terminal states are closed alike (one company each:
      // a person holds one record per company)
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
      const companyI = await world.company();
      await world.enroll(me, companyI.id, 'technician');
      const toEnd = await world.technicianAt(companyI, 'PROFILE_STARTED', { person: me });
      const ended = await world.post(
        companyI.admin,
        'deactivateTechnician',
        `/technicians/${toEnd.id}/deactivate`,
        { expected_version: toEnd.version, reason_code: 'FIXTURE_REASON' },
      );
      expect([ended.status, ended.data.status]).toEqual([200, 'INACTIVE']);
      const targets = {
        colleague: colleague.id,
        foreign: foreign.id,
        slot: slot.id,
        ownRejected: toReject.id,
        ownInactive: toEnd.id,
        unknown: randomUUID(),
      };
      const all = [mine.id, colleague.id, foreign.id, slot.id, toReject.id, toEnd.id];
      const before = await world.fingerprint({ technicians: all });
      const answers: Record<string, unknown> = {};
      for (const [label, id] of Object.entries(targets)) {
        const read = await world.get(me, 'getMyAvailability', `/technicians/${id}/my-availability`);
        const write = await world.post(
          me,
          'setMyAvailability',
          `/technicians/${id}/my-availability`,
          { expected_version: 1, windows: [WINDOW] },
        );
        // the whole response body, not only the error object (review m4); only the two per-request
        // identifiers in `meta` differ by nature, and they are checked to be identifiers and masked
        answers[label] = [read.status, masked(read.body), write.status, masked(write.body)];
      }
      const reference = answers.unknown;
      const forbidden: unknown = {
        error: expect.objectContaining({ code: 'AUTH_FORBIDDEN' }) as unknown,
        meta: { correlation_id: '<id>', request_id: '<id>' },
      };
      expect(reference).toEqual([403, forbidden, 403, forbidden]);
      // unknown vs foreign vs not-permitted vs closed: identical refusals, no existence oracle
      for (const label of ['colleague', 'foreign', 'slot', 'ownRejected', 'ownInactive']) {
        expect([label, JSON.stringify(answers[label])]).toEqual([label, JSON.stringify(reference)]);
      }
      expect(await world.fingerprint({ technicians: all })).toEqual(before);
    });

    test('review m1: a SUSPENDED technician still reads and sets their own availability (supply intent)', async () => {
      const company = await world.company();
      const person = await world.member(company.id, 'technician');
      const approved = await world.technicianAt(company, 'APPROVED', { person });
      const suspended = await world.post(
        staff,
        'suspendTechnician',
        `/manage/technicians/${approved.id}/suspend`,
        { expected_version: approved.version, reason_code: 'CREDENTIAL_EXPIRED' },
      );
      expect([suspended.status, suspended.data.status]).toEqual([200, 'SUSPENDED']);
      const path = `/technicians/${approved.id}/my-availability`;
      expect((await world.get(person, 'getMyAvailability', path)).status).toBe(200);
      const saved = await world.post(person, 'setMyAvailability', path, {
        expected_version: suspended.data.version,
        windows: [WINDOW],
      });
      expect(saved.status).toBe(200);
    });

    test('review m2 (OD-W4-11 A): the company administrator reads but no longer writes a technician availability; staff keep the audited fallback', async () => {
      const company = await world.company();
      const person = await world.member(company.id, 'technician');
      const technician = await world.technicianAt(company, 'PROFILE_STARTED', { person });
      const read = await world.get(
        company.admin,
        'getTechnicianAvailability',
        `/technicians/${technician.id}/availability`,
      );
      expect(read.status).toBe(200);
      const body = { expected_version: technician.version, windows: [WINDOW] };
      // the retired administrator write, on the administrator's own company's technician
      const refused = await world.post(
        company.admin,
        'setTechnicianAvailability',
        `/technicians/${technician.id}/availability`,
        body,
      );
      expect([refused.status, refused.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      // nor can the administrator reach the staff fallback
      const notStaff = await world.post(
        company.admin,
        'overrideTechnicianAvailability',
        `/manage/technicians/${technician.id}/availability`,
        body,
      );
      expect([notStaff.status, notStaff.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      expect(
        await count(
          'SELECT count(*)::text AS n FROM supply.availability WHERE technician_id = $1',
          [technician.id],
        ),
      ).toBe(0);
      // staff say why, with a code of the fixed list; without one nothing is written (owner decision
      // 2026-12-25, statement 3). OTHER keeps the contract's pattern, so only the server refuses it
      const audited = () =>
        world.sql<{ reason: string | null; before_summary: unknown; after_summary: unknown }>(
          "SELECT reason, before_summary, after_summary FROM platform.audit_events WHERE resource_id = $1 AND action = 'technician.availability-set'",
          [technician.id],
        );
      for (const refusedBody of [body, { ...body, reason_code: 'OTHER' }]) {
        const unexplained = await world.post(
          staff,
          'overrideTechnicianAvailability',
          `/manage/technicians/${technician.id}/availability`,
          refusedBody,
        );
        expect([unexplained.status, unexplained.code]).toEqual([400, 'SUPPLY_REQUEST_INVALID']);
      }
      expect(await audited()).toEqual([]);
      const byStaff = await world.post(
        staff,
        'overrideTechnicianAvailability',
        `/manage/technicians/${technician.id}/availability`,
        { ...body, reason_code: 'TECHNICIAN_CANNOT_USE_APP' },
      );
      expect([byStaff.status, byStaff.data.version]).toEqual([200, technician.version + 1]);
      expect(await audited()).toEqual([
        {
          reason: 'TECHNICIAN_CANNOT_USE_APP',
          before_summary: { window_count: 0, version: technician.version, windows: [] },
          after_summary: {
            window_count: 1,
            version: technician.version + 1,
            windows: ['2026-12-01T14:00:00.000Z/2026-12-01T18:00:00.000Z'],
          },
        },
      ]);
    });

    test('a technician of two companies is authorised in the company that holds the record named, and loses it there when that membership ends', async () => {
      const companyA = await world.company();
      const companyB = await world.company();
      const person = await world.member(companyA.id, 'technician');
      await world.enroll(person, companyB.id, 'technician');
      const inA = await world.technicianAt(companyA, 'PROFILE_STARTED', { person });
      const inB = await world.technicianAt(companyB, 'PROFILE_STARTED', { person });
      const seen = a().authorizer.requests.length;
      expect(
        (await world.get(person, 'getMyAvailability', `/technicians/${inB.id}/my-availability`))
          .status,
      ).toBe(200);
      expect(
        (await world.get(person, 'getMyAvailability', `/technicians/${inA.id}/my-availability`))
          .status,
      ).toBe(200);
      const asked = a()
        .authorizer.requests.slice(seen)
        .filter((request) => request.permission.key === 'technician.self.availability.read')
        .map((request) => request.organizationId);
      expect(asked).toEqual([companyB.id, companyA.id]);
      // the membership in B ends: B's record is refused although the person is still a technician of A
      await world.sql(
        'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND scope_id = $2',
        [person.userId, companyB.id],
      );
      await world.endMembership(companyB.id, person.userId);
      const ended = await world.post(
        person,
        'setMyAvailability',
        `/technicians/${inB.id}/my-availability`,
        {
          expected_version: inB.version,
          windows: [WINDOW],
        },
      );
      expect([ended.status, ended.code]).toEqual([403, 'AUTH_FORBIDDEN']);
      const stillA = await world.post(
        person,
        'setMyAvailability',
        `/technicians/${inA.id}/my-availability`,
        {
          expected_version: inA.version,
          windows: [WINDOW],
        },
      );
      expect(stillA.status).toBe(200);
    });
  });
});
