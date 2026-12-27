import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { TechnicianView } from '../../contracts/application.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { type Rig, buildRig, newOperation } from './application.test-support.js';

/**
 * FIX-SUP-006 on PostgreSQL: the reference-data commands (`CreateTrade`, `CreateSkill`), the staff
 * read (`ListTradesWithSkills`), the post-review skill change (`ReviseTechnicianSkills`) and the
 * technician's own availability (`setMyAvailability`, `getMyAvailability`,
 * `contractorOfOwnTechnician`). Every refusal is followed by a check that nothing was written. The
 * authorisation of the routes is the API's Supply matrix; this suite proves the domain's own rules.
 */

const user = (userId: string) => ({ type: 'user', userId }) as const;
/** A fresh opaque code per call: the suite shares one database. */
const code = (prefix: string): string =>
  `${prefix}_${newId()
    .slice(0, 8)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, 'X')}`;

describe('FIX-SUP-006: reference data, the post-review skill change and the technician own availability', () => {
  let handle: TestHandle | undefined;
  let rig: Rig | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const r = (): Rig => {
    if (rig === undefined) throw new Error('rig not initialised');
    return rig;
  };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    rig = buildRig(db(), createMemoryObjectStore({ now: () => new Date('2026-11-24T12:00:00Z') }));
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(() => {
    const c = r().control;
    c.scope = [];
    c.gate = 'allow';
    c.requirements = 'none';
    c.block = 'CLEAR';
    c.area = 'COVERED';
  });

  const staff = newId();
  const admin = newId();

  const count = async (sql: string, params: readonly string[] = []): Promise<number> =>
    db().transaction(async (tx) => {
      const { rows } = await tx.query<{ n: string }>(sql, params);
      return Number(rows[0]?.n);
    });

  const createTrade = (body: unknown, who = staff) =>
    r().run((tx) =>
      r().app.commands.createTrade(tx, { actor: user(who), operationId: newOperation(), body }),
    );
  const createSkill = (tradeId: string, body: unknown, who = staff) =>
    r().run((tx) =>
      r().app.commands.createSkill(tx, {
        actor: user(who),
        operationId: newOperation(),
        tradeId,
        body,
      }),
    );

  async function contractor(): Promise<string> {
    const made = await r().run((tx) =>
      r().app.commands.createContractor(tx, {
        actor: user(staff),
        operationId: newOperation(),
        body: { legal_name: 'Fixture Heating LLC' },
      }),
    );
    return made.data.id;
  }

  /** A technician of a new company walked to `REVIEW` (or `APPROVED`), its person `userId`. */
  async function technicianAt(target: 'PROFILE_STARTED' | 'REVIEW' | 'APPROVED'): Promise<{
    contractorId: string;
    technician: TechnicianView;
    userId: string;
  }> {
    const contractorId = await contractor();
    const userId = newId();
    const c = r().app.commands;
    let technician = (
      await r().run((tx) =>
        c.inviteTechnician(tx, {
          actor: user(admin),
          operationId: newOperation(),
          contractorId,
          body: undefined,
        }),
      )
    ).data;
    const move = async (
      fn: (tx: Parameters<Parameters<Rig['run']>[0]>[0]) => Promise<{ data: TechnicianView }>,
    ) => {
      technician = (await r().run(fn)).data;
    };
    const base = () => ({
      operationId: newOperation(),
      technicianId: technician.id,
      body: { expected_version: technician.version },
    });
    await move((tx) => c.createTechnicianProfile(tx, { ...base(), actor: user(userId) }));
    if (target === 'PROFILE_STARTED') return { contractorId, technician, userId };
    await move((tx) => c.submitTechnicianProfile(tx, { ...base(), actor: user(userId) }));
    for (const step of ['identity', 'documents'] as const) {
      await move((tx) => c.confirmOnboardingStep(tx, { ...base(), actor: user(staff), step }));
    }
    await move((tx) =>
      c.confirmPaymentReadiness(tx, {
        ...base(),
        actor: user(staff),
        body: { expected_version: technician.version, reason_code: 'PAYEE_DETAILS_VERIFIED' },
      }),
    );
    for (const step of ['training', 'sandbox'] as const) {
      await move((tx) => c.confirmOnboardingStep(tx, { ...base(), actor: user(staff), step }));
    }
    if (target === 'APPROVED') {
      await move((tx) => c.approveTechnician(tx, { ...base(), actor: user(staff) }));
    }
    return { contractorId, technician, userId };
  }

  describe('CreateTrade and CreateSkill', () => {
    test('a trade and its skill are created as data, audited, and listed in code order with their skills', async () => {
      const before = await count('SELECT count(*) AS n FROM supply.trades');
      const second = code('ZZ');
      const first = code('AA');
      const tradeB = await createTrade({ trade_code: second });
      const tradeA = await createTrade({ trade_code: first });
      expect(tradeA.outcome).toBe('created');
      // FIX-SUP-007: a new trade is active (retired_at null)
      expect(tradeA.data).toEqual({
        id: tradeA.aggregateId,
        trade_code: first,
        retired_at: null,
        skills: [],
      });
      const skill = await createSkill(tradeA.data.id, { skill_code: 'FIXTURE_SERVICE' });
      expect(skill.data).toEqual({
        id: skill.aggregateId,
        trade_id: tradeA.data.id,
        trade_code: first,
        skill_code: 'FIXTURE_SERVICE',
        retired_at: null,
      });
      // the same skill code under another trade is another skill (unique within its trade)
      await createSkill(tradeB.data.id, { skill_code: 'FIXTURE_SERVICE' });
      expect(await count('SELECT count(*) AS n FROM supply.trades')).toBe(before + 2);

      const listed = await r().app.queries.listTradesWithSkills();
      const mine = listed.trades.filter((t) => [first, second].includes(t.trade_code));
      expect(mine.map((t) => t.trade_code)).toEqual([first, second]);
      expect(mine[0]?.skills).toEqual([
        { id: skill.data.id, skill_code: 'FIXTURE_SERVICE', retired_at: null },
      ]);
      // the contractor-facing ListTrades reads the same rows
      expect((await r().app.queries.listTrades()).trades.map((t) => t.trade_code)).toEqual(
        expect.arrayContaining([first, second]),
      );
      // one audit row each, the actor and the code, nothing else
      const tradeAudit = r().audits.filter((row) => row.resourceId === tradeA.data.id);
      expect(tradeAudit).toEqual([
        {
          action: 'trade.create',
          actorId: staff,
          resourceId: tradeA.data.id,
          reason: undefined,
          after: { trade_code: first },
        },
      ]);
      const skillAudit = r().audits.filter((row) => row.resourceId === skill.data.id);
      expect(skillAudit.map((row) => [row.action, row.after])).toEqual([
        [
          'skill.create',
          { trade_id: tradeA.data.id, trade_code: first, skill_code: 'FIXTURE_SERVICE' },
        ],
      ]);
    });

    test('a duplicate code is a conflict, never a second row, and writes no audit row', async () => {
      const tradeCode = code('DUP');
      const trade = await createTrade({ trade_code: tradeCode });
      const audits = r().audits.length;
      const again = await appRejection(createTrade({ trade_code: tradeCode }));
      expect([again.code, again.status]).toEqual(['SUPPLY_WRITE_CONFLICT', 409]);
      expect(
        await count('SELECT count(*) AS n FROM supply.trades WHERE trade_code = $1', [tradeCode]),
      ).toBe(1);
      await createSkill(trade.data.id, { skill_code: 'FIXTURE_ONE' });
      const twice = await appRejection(createSkill(trade.data.id, { skill_code: 'FIXTURE_ONE' }));
      expect([twice.code, twice.status]).toEqual(['SUPPLY_WRITE_CONFLICT', 409]);
      expect(
        await count('SELECT count(*) AS n FROM supply.skills WHERE trade_id = $1', [trade.data.id]),
      ).toBe(1);
      expect(r().audits.length).toBe(audits + 1);
    });

    test('the database constraint backs the read: a concurrent duplicate is the same conflict', async () => {
      const tradeCode = code('RACE');
      const results = await Promise.allSettled([
        createTrade({ trade_code: tradeCode }),
        createTrade({ trade_code: tradeCode }),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const refused = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(refused.map((result) => result.reason as unknown)).toEqual([
        expect.objectContaining({ code: 'SUPPLY_WRITE_CONFLICT' }),
      ]);
      expect(
        await count('SELECT count(*) AS n FROM supply.trades WHERE trade_code = $1', [tradeCode]),
      ).toBe(1);
    });

    test('codes are opaque upper-case tokens; anything else, an unknown field or an unknown trade is refused', async () => {
      const before = await count('SELECT count(*) AS n FROM supply.trades');
      for (const body of [
        { trade_code: 'hvac' },
        { trade_code: 'HVAC SERVICE' },
        { trade_code: '1HVAC' },
        { trade_code: '' },
        { trade_code: `H${'X'.repeat(64)}` },
        { trade_code: 42 },
        {},
        { trade_code: code('OK'), name: 'Heating' },
        undefined,
      ]) {
        const refused = await appRejection(createTrade(body));
        expect([JSON.stringify(body), refused.code]).toEqual([
          JSON.stringify(body),
          'SUPPLY_REQUEST_INVALID',
        ]);
      }
      expect(await count('SELECT count(*) AS n FROM supply.trades')).toBe(before);
      const unknown = await appRejection(createSkill(newId(), { skill_code: 'FIXTURE_SKILL' }));
      expect([unknown.code, unknown.status, unknown.details]).toEqual([
        'SUPPLY_REFERENCE_UNKNOWN',
        422,
        { fields: ['trade_id'] },
      ]);
      const malformed = await appRejection(createSkill('not-a-uuid', { skill_code: 'FIXTURE' }));
      expect(malformed.code).toBe('SUPPLY_REQUEST_INVALID');
    });
  });

  describe('ReviseTechnicianSkills', () => {
    async function skills(count_ = 2): Promise<string[]> {
      const trade = await createTrade({ trade_code: code('TRADE') });
      const ids: string[] = [];
      for (let i = 0; i < count_; i += 1) {
        ids.push(
          (await createSkill(trade.data.id, { skill_code: `FIXTURE_S${String(i)}` })).data.id,
        );
      }
      return ids;
    }
    const revise = (
      technician: TechnicianView,
      body: unknown,
      who = staff,
      operationId = newOperation(),
    ) =>
      r().run((tx) =>
        r().app.commands.reviseTechnicianSkills(tx, {
          actor: user(who),
          operationId,
          technicianId: technician.id,
          body,
        }),
      );
    async function fingerprint(technicianId: string) {
      return db().transaction(async (tx) => {
        const row = await tx.query('SELECT status, version FROM supply.technicians WHERE id = $1', [
          technicianId,
        ]);
        const held = await tx.query(
          'SELECT skill_id FROM supply.technician_skills WHERE technician_id = $1 ORDER BY skill_id',
          [technicianId],
        );
        const ops = await tx.query(
          'SELECT count(*) AS n FROM supply.aggregate_operations WHERE aggregate_id = $1',
          [technicianId],
        );
        // the committed audit rows of the resource (a refused command's rows rolled back)
        const audit = r().audits.filter((entry) => entry.resourceId === technicianId).length;
        return JSON.stringify([row.rows, held.rows, ops.rows, audit]);
      });
    }

    test('independent staff replace the skills of an approved technician with a reason: audited with the set before and after', async () => {
      const [first, second] = await skills();
      if (first === undefined || second === undefined) throw new Error('no skills');
      const { technician } = await technicianAt('APPROVED');
      r().control.scope = [newId()]; // a staff member of another company only: independent
      const body = {
        expected_version: technician.version,
        skill_ids: [second, first, first],
        reason_code: 'FIXTURE_PILOT_SKILL',
      };
      const operationId = newOperation();
      const done = await revise(technician, body, staff, operationId);
      expect(done.outcome).toBe('changed');
      expect(done.data.version).toBe(technician.version + 1);
      expect(done.data.status).toBe('APPROVED');
      expect((await r().app.queries.getTechnicianSkills(technician.id)).skill_ids).toEqual(
        [first, second].sort(),
      );
      const rows = r()
        .audits.filter(
          (entry) =>
            entry.resourceId === technician.id && entry.action === 'technician.skills-revise',
        )
        .map((entry) => ({
          actor_id: entry.actorId,
          action: entry.action,
          reason: entry.reason,
          before_summary: entry.before,
          after_summary: entry.after,
        }));
      expect(rows).toEqual([
        {
          actor_id: staff,
          action: 'technician.skills-revise',
          reason: 'FIXTURE_PILOT_SKILL',
          before_summary: { skill_ids: [], version: technician.version },
          after_summary: {
            skill_ids: [first, second].sort(),
            version: technician.version + 1,
            status: 'APPROVED',
          },
        },
      ]);
      // a replay of the operation id changes nothing and writes no second row
      const replay = await revise(technician, body, staff, operationId);
      expect([replay.outcome, replay.data.version]).toEqual(['unchanged', technician.version + 1]);
      // the next revision compares the version it read
      const stale = await appRejection(revise(technician, body));
      expect([stale.code, stale.details]).toEqual([
        'VERSION_CONFLICT',
        { current_version: technician.version + 1 },
      ]);
    });

    test('invariant 4: a person of the company, a Supply technician of it, the technician and an unknown scope are refused, and nothing is written', async () => {
      const [skill] = await skills(1);
      const { contractorId, technician, userId } = await technicianAt('REVIEW');
      const body = {
        expected_version: technician.version,
        skill_ids: [skill],
        reason_code: 'FIXTURE_REASON',
      };
      const before = await fingerprint(technician.id);
      // an Identity member of the company (an administrator who also holds staff)
      r().control.scope = [contractorId];
      expect((await appRejection(revise(technician, body))).code).toBe(
        'SUPPLY_SELF_APPROVAL_REFUSED',
      );
      // the technician themself
      r().control.scope = [];
      expect((await appRejection(revise(technician, body, userId))).code).toBe(
        'SUPPLY_SELF_APPROVAL_REFUSED',
      );
      // a Supply technician of the company who is no Identity member of it
      const otherOfSame = newId();
      await r().run((tx) =>
        r().app.commands.inviteTechnician(tx, {
          actor: user(admin),
          operationId: newOperation(),
          contractorId,
          body: undefined,
        }),
      );
      const slot = (
        await r().app.queries.listTechnicians(contractorId, { limit: 50 })
      ).technicians.find((t) => t.status === 'INVITED');
      if (slot === undefined) throw new Error('no slot');
      await r().run((tx) =>
        r().app.commands.createTechnicianProfile(tx, {
          actor: user(otherOfSame),
          operationId: newOperation(),
          technicianId: slot.id,
          body: { expected_version: slot.version },
        }),
      );
      expect((await appRejection(revise(technician, body, otherOfSame))).code).toBe(
        'SUPPLY_SELF_APPROVAL_REFUSED',
      );
      // a scope Identity cannot read
      r().control.scope = 'reject';
      expect((await appRejection(revise(technician, body))).code).toBe(
        'SUPPLY_DECIDER_SCOPE_UNKNOWN',
      );
      expect(await fingerprint(technician.id)).toBe(before);
      // the same call by an independent staff member succeeds
      r().control.scope = [];
      expect((await revise(technician, body)).outcome).toBe('changed');
    });

    test('a reason is required, skills must exist, and only REVIEW, APPROVED, ACTIVE and SUSPENDED are revisable (a refused state asks Identity nothing)', async () => {
      const [skill] = await skills(1);
      const { technician } = await technicianAt('REVIEW');
      const before = await fingerprint(technician.id);
      for (const body of [
        { expected_version: technician.version, skill_ids: [skill] },
        { expected_version: technician.version, skill_ids: [skill], reason_code: 'lower case' },
        { expected_version: technician.version, skill_ids: [skill], reason_code: 'X'.repeat(65) },
        { expected_version: technician.version, skill_ids: ['nope'], reason_code: 'FIXTURE' },
        { skill_ids: [skill], reason_code: 'FIXTURE' },
        { expected_version: technician.version, skill_ids: [skill], reason_code: 'F', note: 'x' },
      ]) {
        const refused = await appRejection(revise(technician, body));
        expect([JSON.stringify(body), refused.code]).toEqual([
          JSON.stringify(body),
          'SUPPLY_REQUEST_INVALID',
        ]);
      }
      const unknown = await appRejection(
        revise(technician, {
          expected_version: technician.version,
          skill_ids: [newId()],
          reason_code: 'FIXTURE',
        }),
      );
      expect([unknown.code, unknown.details]).toEqual([
        'SUPPLY_REFERENCE_UNKNOWN',
        { fields: ['skill_ids'] },
      ]);
      expect(await fingerprint(technician.id)).toBe(before);

      const open = await technicianAt('PROFILE_STARTED');
      const asked = r().control.calls.scope;
      const early = await appRejection(
        revise(open.technician, {
          expected_version: open.technician.version,
          skill_ids: [skill],
          reason_code: 'FIXTURE',
        }),
      );
      expect([early.code, early.details]).toEqual([
        'SUPPLY_INVALID_STATE_TRANSITION',
        { from: 'PROFILE_STARTED', operation: 'reviseSkills' },
      ]);
      expect(r().control.calls.scope).toBe(asked);
      const missing = await appRejection(
        r().run((tx) =>
          r().app.commands.reviseTechnicianSkills(tx, {
            actor: user(staff),
            operationId: newOperation(),
            technicianId: newId(),
            body: { expected_version: 1, skill_ids: [], reason_code: 'FIXTURE' },
          }),
        ),
      );
      expect(missing.code).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
    });

    test('the contractor administrator stays locked from review on (FIX-SUP-002 D14), whatever staff did', async () => {
      const [skill] = await skills(1);
      const { technician } = await technicianAt('APPROVED');
      const revised = await revise(technician, {
        expected_version: technician.version,
        skill_ids: [skill],
        reason_code: 'FIXTURE',
      });
      const locked = await appRejection(
        r().run((tx) =>
          r().app.commands.assignTechnicianSkills(tx, {
            actor: user(admin),
            operationId: newOperation(),
            technicianId: technician.id,
            body: { expected_version: revised.data.version, skill_ids: [] },
          }),
        ),
      );
      expect(locked.code).toBe('SUPPLY_SKILLS_LOCKED');
    });
  });

  /**
   * Owner decision 2026-12-25, statement 3: the record of a change of the available times keeps the
   * times before and after, and a reason picked from a fixed list.
   */
  describe('the audit record of a change of the available times', () => {
    const morning = { starts_at: '2026-12-01T09:00:00Z', ends_at: '2026-12-01T12:00:00Z' };
    const evening = { starts_at: '2026-12-01T18:00:00+01:00', ends_at: '2026-12-01T20:00:00Z' };
    const MORNING = '2026-12-01T09:00:00.000Z/2026-12-01T12:00:00.000Z';
    const EVENING = '2026-12-01T17:00:00.000Z/2026-12-01T20:00:00.000Z';
    const override = (technicianId: string, body: unknown, operationId = newOperation()) =>
      r().run((tx) =>
        r().app.commands.setTechnicianAvailability(tx, {
          actor: user(staff),
          operationId,
          technicianId,
          body,
        }),
      );
    const own = (technicianId: string, userId: string, body: unknown) =>
      r().run((tx) =>
        r().app.commands.setMyAvailability(tx, {
          actor: user(userId),
          operationId: newOperation(),
          technicianId,
          body,
        }),
      );
    /** The stored rows of this action on one technician, by the person who acted. */
    const stored = async (actorId: string, technicianId: string) =>
      (await readAuditEvents(db(), { actorId })).filter(
        (row) => row.resource_id === technicianId && row.action === 'technician.availability-set',
      );
    /** Everything a refused change could have written. */
    const state = async (technicianId: string) =>
      db().transaction(async (tx) => {
        const row = await tx.query('SELECT version FROM supply.technicians WHERE id = $1', [
          technicianId,
        ]);
        const windows = await tx.query(
          'SELECT starts_at, ends_at FROM supply.availability WHERE technician_id = $1 ORDER BY starts_at, ends_at',
          [technicianId],
        );
        const ops = await tx.query(
          'SELECT count(*) AS n FROM supply.aggregate_operations WHERE aggregate_id = $1',
          [technicianId],
        );
        return JSON.stringify([row.rows, windows.rows, ops.rows]);
      });

    test('a staff change keeps the times before and after, in time order, and the reason; a replay adds no row', async () => {
      const { technician } = await technicianAt('APPROVED');
      const first = await override(technician.id, {
        expected_version: technician.version,
        windows: [evening, morning],
        reason_code: 'TECHNICIAN_REQUEST',
      });
      const second = {
        expected_version: first.data.version,
        windows: [evening],
        reason_code: 'TIMES_ENTERED_IN_ERROR',
      };
      const operationId = newOperation();
      const done = await override(technician.id, second, operationId);
      expect((await override(technician.id, second, operationId)).outcome).toBe('unchanged');
      const rows = await stored(staff, technician.id);
      expect(rows.map((row) => [row.reason, row.before_summary, row.after_summary])).toEqual([
        [
          'TECHNICIAN_REQUEST',
          { window_count: 0, version: technician.version, windows: [] },
          { window_count: 2, version: first.data.version, windows: [MORNING, EVENING] },
        ],
        [
          'TIMES_ENTERED_IN_ERROR',
          { window_count: 2, version: first.data.version, windows: [MORNING, EVENING] },
          { window_count: 1, version: done.data.version, windows: [EVENING] },
        ],
      ]);
    });

    test('a staff change without a reason, or with one outside the list, is refused and nothing is written', async () => {
      const { technician } = await technicianAt('APPROVED');
      const before = await state(technician.id);
      const body = { expected_version: technician.version, windows: [morning] };
      for (const refusedBody of [
        body,
        { ...body, reason_code: null },
        { ...body, reason_code: '' },
        { ...body, reason_code: 'technician asked on the phone' },
        { ...body, reason_code: 'OTHER' },
        { ...body, reason_code: 'SAFETY_INCIDENT_UNDER_REVIEW' },
      ]) {
        const refused = await appRejection(override(technician.id, refusedBody));
        expect([refusedBody, refused.code, refused.details]).toEqual([
          refusedBody,
          'SUPPLY_REQUEST_INVALID',
          { fields: ['reason_code'] },
        ]);
      }
      expect(await state(technician.id)).toBe(before);
      expect(await stored(staff, technician.id)).toEqual([]);
    });

    test('the technician gives no reason for their own times, and may not send one; the times are kept all the same', async () => {
      const { technician, userId } = await technicianAt('PROFILE_STARTED');
      const before = await state(technician.id);
      const body = { expected_version: technician.version, windows: [morning] };
      const refused = await appRejection(
        own(technician.id, userId, { ...body, reason_code: 'TECHNICIAN_REQUEST' }),
      );
      expect(refused.code).toBe('SUPPLY_REQUEST_INVALID');
      expect(await state(technician.id)).toBe(before);
      const saved = await own(technician.id, userId, body);
      const rows = await stored(userId, technician.id);
      expect(rows.map((row) => [row.reason, row.before_summary, row.after_summary])).toEqual([
        [
          null,
          { window_count: 0, version: technician.version, windows: [] },
          { window_count: 1, version: saved.data.version, windows: [MORNING] },
        ],
      ]);
    });

    test('the longest list a request can hold is kept whole; a longer one in the store is cut, counted in full, and never stops the change', async () => {
      const { technician } = await technicianAt('APPROVED');
      const at = (n: number): string => new Date(Date.UTC(2027, 0, 1, n)).toISOString();
      const windows = Array.from({ length: 200 }, (_, n) => ({
        starts_at: at(2 * n),
        ends_at: at(2 * n + 1),
      }));
      const full = await override(technician.id, {
        expected_version: technician.version,
        windows,
        reason_code: 'TECHNICIAN_REQUEST',
      });
      // more rows than any request can write: only a repair in the store could leave them
      await db().transaction((tx) =>
        tx.query(
          `INSERT INTO supply.availability (technician_id, starts_at, ends_at)
           SELECT $1, timestamptz '2028-01-01Z' + n * interval '2 hours',
                  timestamptz '2028-01-01Z' + n * interval '2 hours' + interval '1 hour'
             FROM generate_series(1, 300) AS n`,
          [technician.id],
        ),
      );
      await override(technician.id, {
        expected_version: full.data.version,
        windows: [],
        reason_code: 'TIMES_ENTERED_IN_ERROR',
      });
      const kept = windows.map((window) => `${window.starts_at}/${window.ends_at}`);
      const [first, second] = await stored(staff, technician.id);
      expect(first?.after_summary).toEqual({
        window_count: 200,
        version: full.data.version,
        windows: kept,
      });
      expect(second?.before_summary).toEqual({
        window_count: 500,
        version: full.data.version,
        windows: kept,
      });
      expect(second?.after_summary).toMatchObject({ window_count: 0, windows: [] });
    });
  });

  describe("the technician's own availability", () => {
    const window = { starts_at: '2026-12-01T14:00:00Z', ends_at: '2026-12-01T18:00:00Z' };

    test('the technician replaces and reads their own windows; a colleague, a stranger and an invited slot are refused and nothing is written', async () => {
      const own = await technicianAt('PROFILE_STARTED');
      const { technician, userId, contractorId } = own;
      expect(await r().app.queries.contractorOfOwnTechnician(technician.id, userId)).toBe(
        contractorId,
      );
      const saved = await r().run((tx) =>
        r().app.commands.setMyAvailability(tx, {
          actor: user(userId),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { expected_version: technician.version, windows: [window] },
        }),
      );
      expect([saved.outcome, saved.data.version]).toEqual(['changed', technician.version + 1]);
      expect(await r().app.queries.getMyAvailability(technician.id, userId)).toEqual({
        technician_id: technician.id,
        version: technician.version + 1,
        windows: [{ starts_at: '2026-12-01T14:00:00.000Z', ends_at: '2026-12-01T18:00:00.000Z' }],
      });
      const audit = r().audits.filter(
        (row) => row.resourceId === technician.id && row.action === 'technician.availability-set',
      );
      expect(audit.map((row) => [row.actorId, row.after])).toEqual([
        [
          userId,
          {
            window_count: 1,
            version: technician.version + 1,
            windows: ['2026-12-01T14:00:00.000Z/2026-12-01T18:00:00.000Z'],
          },
        ],
      ]);

      const someoneElse = newId();
      const before = await db().transaction(async (tx) =>
        JSON.stringify(
          (
            await tx.query(
              'SELECT version, (SELECT count(*) FROM supply.availability w WHERE w.technician_id = t.id) AS n FROM supply.technicians t WHERE id = $1',
              [technician.id],
            )
          ).rows,
        ),
      );
      const refused = await appRejection(
        r().run((tx) =>
          r().app.commands.setMyAvailability(tx, {
            actor: user(someoneElse),
            operationId: newOperation(),
            technicianId: technician.id,
            body: { expected_version: technician.version + 1, windows: [] },
          }),
        ),
      );
      expect(refused.code).toBe('SUPPLY_ACTOR_NOT_PERMITTED');
      const after = await db().transaction(async (tx) =>
        JSON.stringify(
          (
            await tx.query(
              'SELECT version, (SELECT count(*) FROM supply.availability w WHERE w.technician_id = t.id) AS n FROM supply.technicians t WHERE id = $1',
              [technician.id],
            )
          ).rows,
        ),
      );
      expect(after).toBe(before);
      expect(
        (await appRejection(r().app.queries.getMyAvailability(technician.id, someoneElse))).code,
      ).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
      // the organization is resolved for the owner only: another person, an unknown id, a malformed id
      expect(await r().app.queries.contractorOfOwnTechnician(technician.id, someoneElse)).toBe(
        undefined,
      );
      expect(await r().app.queries.contractorOfOwnTechnician(newId(), userId)).toBe(undefined);
      expect(await r().app.queries.contractorOfOwnTechnician('nope', userId)).toBe(undefined);
      // an invited slot has no person: nobody owns it
      const slot = await r().run((tx) =>
        r().app.commands.inviteTechnician(tx, {
          actor: user(admin),
          operationId: newOperation(),
          contractorId,
          body: undefined,
        }),
      );
      expect(await r().app.queries.contractorOfOwnTechnician(slot.data.id, userId)).toBe(undefined);
    });

    test('review m1: a REJECTED or INACTIVE record is closed to its own technician (read, write, organization); a SUSPENDED one stays open', async () => {
      const c = r().app.commands;
      const rejected = await technicianAt('REVIEW');
      const done = await r().run((tx) =>
        c.rejectTechnician(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: rejected.technician.id,
          body: {
            expected_version: rejected.technician.version,
            reason_code: 'REQUIREMENTS_NOT_MET',
          },
        }),
      );
      expect(done.data.status).toBe('REJECTED');
      const inactive = await technicianAt('PROFILE_STARTED');
      const ended = await r().run((tx) =>
        c.deactivateTechnician(tx, {
          actor: user(admin),
          operationId: newOperation(),
          technicianId: inactive.technician.id,
          body: { expected_version: inactive.technician.version, reason_code: 'FIXTURE_REASON' },
        }),
      );
      expect(ended.data.status).toBe('INACTIVE');
      for (const [subject, version] of [
        [rejected, done.data.version],
        [inactive, ended.data.version],
      ] as const) {
        const { technician, userId } = subject;
        expect(await r().app.queries.contractorOfOwnTechnician(technician.id, userId)).toBe(
          undefined,
        );
        expect(
          (await appRejection(r().app.queries.getMyAvailability(technician.id, userId))).code,
        ).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
        const refused = await appRejection(
          r().run((tx) =>
            c.setMyAvailability(tx, {
              actor: user(userId),
              operationId: newOperation(),
              technicianId: technician.id,
              body: { expected_version: version, windows: [window] },
            }),
          ),
        );
        expect(refused.code).toBe('SUPPLY_ACTOR_NOT_PERMITTED');
      }
      const approved = await technicianAt('APPROVED');
      const suspended = await r().run((tx) =>
        c.suspendTechnician(tx, {
          actor: user(staff),
          operationId: newOperation(),
          technicianId: approved.technician.id,
          body: {
            expected_version: approved.technician.version,
            reason_code: 'CREDENTIAL_EXPIRED',
          },
        }),
      );
      expect(suspended.data.status).toBe('SUSPENDED');
      expect(
        await r().app.queries.contractorOfOwnTechnician(approved.technician.id, approved.userId),
      ).toBe(approved.contractorId);
      const saved = await r().run((tx) =>
        c.setMyAvailability(tx, {
          actor: user(approved.userId),
          operationId: newOperation(),
          technicianId: approved.technician.id,
          body: { expected_version: suspended.data.version, windows: [window] },
        }),
      );
      expect(saved.outcome).toBe('changed');
    });
  });
});
