import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { TechnicianView } from '../../contracts/application.js';
import { createMarketplaceSupplyFacade } from '../../contracts/public.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { FUTURE, type Rig, buildRig, newOperation } from './application.test-support.js';

/**
 * FIX-SUP-007 on PostgreSQL (OD-W8-23 A; plan decisions D-6 to D-8): retiring a trade or a skill.
 * A retired code disappears from the choices (`listTrades`, the facade's `listTradeCodes`), stays in
 * the staff history (`listTradesWithSkills`), is refused when a write **adds** it to a record
 * (`SUPPLY_REFERENCE_RETIRED`), and stays on every record that already holds it, even through a
 * replace of the set. Retiring is idempotent, needs a reason and writes one audit row. The 15-minute
 * sign-in is the route's (the API matrix); this suite proves the domain's rules.
 */

const user = (userId: string) => ({ type: 'user', userId }) as const;
/** A fresh opaque code per call: the suite shares one database. */
const code = (prefix: string): string =>
  `${prefix}_${newId()
    .slice(0, 8)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, 'X')}`;

describe('FIX-SUP-007: trade and skill retirement', () => {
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
    rig = buildRig(db(), createMemoryObjectStore({ now: () => new Date('2026-11-28T12:00:00Z') }));
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(() => {
    const c = r().control;
    c.scope = [];
    c.gate = 'allow';
  });

  const staff = newId();
  const admin = newId();

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly string[] = []) =>
    db().transaction(async (tx) => (await tx.query<T>(text, params)).rows);
  /** The staff member's audit rows of one action on one resource, through the platform's test reader. */
  const auditRows = async (action: string, resourceId: string) =>
    (await readAuditEvents(db(), { actorId: staff }))
      .filter((row) => row.action === action && row.resource_id === resourceId)
      .map((row) => ({ reason: row.reason, actor_id: row.actor_id }));

  const createTrade = async (): Promise<{ id: string; trade_code: string }> =>
    (
      await r().run((tx) =>
        r().app.commands.createTrade(tx, {
          actor: user(staff),
          operationId: newOperation(),
          body: { trade_code: code('TRADE') },
        }),
      )
    ).data;
  const createSkill = async (tradeId: string): Promise<{ id: string }> =>
    (
      await r().run((tx) =>
        r().app.commands.createSkill(tx, {
          actor: user(staff),
          operationId: newOperation(),
          tradeId,
          body: { skill_code: code('SKILL') },
        }),
      )
    ).data;
  const retireTrade = (tradeId: string, body: unknown = { reason_code: 'FIXTURE_MISTYPED' }) =>
    r().run((tx) =>
      r().app.commands.retireTrade(tx, {
        actor: user(staff),
        operationId: newOperation(),
        tradeId,
        body,
      }),
    );
  const retireSkill = (skillId: string, body: unknown = { reason_code: 'FIXTURE_OBSOLETE' }) =>
    r().run((tx) =>
      r().app.commands.retireSkill(tx, {
        actor: user(staff),
        operationId: newOperation(),
        skillId,
        body,
      }),
    );

  async function contractor(): Promise<string> {
    const made = await r().run((tx) =>
      r().app.commands.createContractor(tx, {
        actor: user(staff),
        operationId: newOperation(),
        body: { legal_name: 'Fixture Retire LLC' },
      }),
    );
    return made.data.id;
  }

  async function startedTechnician(): Promise<{
    contractorId: string;
    technician: TechnicianView;
  }> {
    const contractorId = await contractor();
    const invited = await r().run((tx) =>
      r().app.commands.inviteTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        contractorId,
        body: undefined,
      }),
    );
    const started = await r().run((tx) =>
      r().app.commands.createTechnicianProfile(tx, {
        actor: user(newId()),
        operationId: newOperation(),
        technicianId: invited.data.id,
        body: { expected_version: invited.data.version },
      }),
    );
    return { contractorId, technician: started.data };
  }

  const assignSkills = (technician: { id: string; version: number }, skillIds: string[]) =>
    r().run((tx) =>
      r().app.commands.assignTechnicianSkills(tx, {
        actor: user(admin),
        operationId: newOperation(),
        technicianId: technician.id,
        body: { expected_version: technician.version, skill_ids: skillIds },
      }),
    );

  test('retiring a trade: a reason is required, the flag is set once with one audit row, and a retry changes nothing (idempotent)', async () => {
    const trade = await createTrade();
    // no reason, a malformed reason and an unknown field: refused before anything is read
    for (const body of [
      null,
      {},
      { reason_code: '' },
      { reason_code: 'lower case' },
      { reason_code: 'OK', x: 1 },
    ]) {
      expect((await appRejection(retireTrade(trade.id, body))).code).toBe('SUPPLY_REQUEST_INVALID');
    }
    expect(await sql('SELECT retired_at FROM supply.trades WHERE id = $1', [trade.id])).toEqual([
      { retired_at: null },
    ]);
    expect(await auditRows('trade.retire', trade.id)).toEqual([]);
    expect((await appRejection(retireTrade(newId()))).code).toBe('SUPPLY_REFERENCE_UNKNOWN');

    const first = await retireTrade(trade.id);
    expect(first.outcome).toBe('changed');
    expect(first.data.retired_at).toBe('2026-11-08T12:00:00.000Z');
    const second = await retireTrade(trade.id, { reason_code: 'ANOTHER_REASON' });
    expect(second.outcome).toBe('unchanged');
    expect(second.data.retired_at).toBe(first.data.retired_at);
    expect(await auditRows('trade.retire', trade.id)).toEqual([
      { reason: 'FIXTURE_MISTYPED', actor_id: staff },
    ]);
  });

  test('retiring a skill: one flag, one audit row, idempotent; an unknown skill is refused', async () => {
    const trade = await createTrade();
    const skill = await createSkill(trade.id);
    expect((await appRejection(retireSkill(skill.id, {}))).code).toBe('SUPPLY_REQUEST_INVALID');
    expect((await appRejection(retireSkill(newId()))).code).toBe('SUPPLY_REFERENCE_UNKNOWN');
    const first = await retireSkill(skill.id);
    expect([first.outcome, first.data.retired_at]).toEqual(['changed', '2026-11-08T12:00:00.000Z']);
    expect((await retireSkill(skill.id)).outcome).toBe('unchanged');
    expect(await auditRows('skill.retire', skill.id)).toEqual([
      { reason: 'FIXTURE_OBSOLETE', actor_id: staff },
    ]);
    // the trade is untouched
    expect(await sql('SELECT retired_at FROM supply.trades WHERE id = $1', [trade.id])).toEqual([
      { retired_at: null },
    ]);
  });

  test('a retired trade leaves the choices and the cross-domain list, and stays in the staff history with its skills', async () => {
    const kept = await createTrade();
    const retired = await createTrade();
    const skill = await createSkill(retired.id);
    await retireTrade(retired.id);
    const choices = (await r().app.queries.listTrades()).trades.map((t) => t.trade_code);
    expect(choices).toContain(kept.trade_code);
    expect(choices).not.toContain(retired.trade_code);
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const codes = await facade.listTradeCodes();
    expect(codes).toContain(kept.trade_code);
    expect(codes).not.toContain(retired.trade_code);
    // C-10: a booked job keeps its trade; something new takes only one that is not retired
    expect(await facade.tradeIdOfCode(retired.trade_code)).toBe(retired.id);
    expect(await facade.tradeIdOfCode(kept.trade_code)).toBe(kept.id);
    expect(await facade.tradeIdOfCode('NO_SUCH_TRADE')).toBeNull();
    expect(await facade.activeTradeExists(kept.id)).toBe(true);
    expect(await facade.activeTradeExists(retired.id)).toBe(false);
    expect(await facade.activeTradeExists(newId())).toBe(false);
    const history = (await r().app.queries.listTradesWithSkills()).trades;
    const row = history.find((t) => t.id === retired.id);
    expect(row?.retired_at).toBe('2026-11-08T12:00:00.000Z');
    // the skill is not stamped: it is retired by derivation through its trade
    expect(row?.skills).toEqual([expect.objectContaining({ id: skill.id, retired_at: null })]);
    expect(history.find((t) => t.id === kept.id)?.retired_at).toBeNull();
    // no new skill under a retired trade
    expect(
      (
        await appRejection(
          r().run((tx) =>
            r().app.commands.createSkill(tx, {
              actor: user(staff),
              operationId: newOperation(),
              tradeId: retired.id,
              body: { skill_code: code('LATE') },
            }),
          ),
        )
      ).code,
    ).toBe('SUPPLY_REFERENCE_RETIRED');
  });

  test('skills: a retired skill (or a skill of a retired trade) cannot be added, but one the technician holds stays through a replace', async () => {
    const trade = await createTrade();
    const held = await createSkill(trade.id);
    const other = await createSkill(trade.id);
    const otherTrade = await createTrade();
    const ofRetiredTrade = await createSkill(otherTrade.id);
    let { technician } = await startedTechnician();
    technician = (await assignSkills(technician, [held.id])).data;
    await retireSkill(held.id);
    await retireSkill(other.id);
    await retireTrade(otherTrade.id);

    // adding a retired skill, or a skill of a retired trade, is refused and writes nothing
    for (const added of [other.id, ofRetiredTrade.id]) {
      const refused = await appRejection(assignSkills(technician, [held.id, added]));
      expect([refused.code, refused.details]).toEqual([
        'SUPPLY_REFERENCE_RETIRED',
        { fields: ['skill_ids'] },
      ]);
    }
    expect(
      await sql('SELECT skill_id FROM supply.technician_skills WHERE technician_id = $1', [
        technician.id,
      ]),
    ).toEqual([{ skill_id: held.id }]);
    // the held retired skill is kept on a replace (the record is not stuck)
    const fresh = await createSkill(trade.id);
    technician = (await assignSkills(technician, [held.id, fresh.id])).data;
    const skills = await r().app.queries.getTechnicianSkills(technician.id);
    expect([...skills.skill_ids].sort()).toEqual([held.id, fresh.id].sort());
    // and dropping it is always possible; once dropped it cannot come back
    technician = (await assignSkills(technician, [fresh.id])).data;
    expect((await appRejection(assignSkills(technician, [fresh.id, held.id]))).code).toBe(
      'SUPPLY_REFERENCE_RETIRED',
    );
  });

  test('zones: a retired trade cannot be added to a zone set, but a zone that names it stays through a replace', async () => {
    const kept = await createTrade();
    const later = await createTrade();
    const contractorId = await contractor();
    const setZones = async (tradeIds: string[]) => {
      const version = (await r().app.queries.getServiceZones({ contractorId })).version;
      return r().run((tx) =>
        r().app.commands.setServiceZones(tx, {
          actor: user(admin),
          operationId: newOperation(),
          scope: { contractorId },
          confirmedRegionIds: [],
          body: {
            expected_version: version,
            zones: tradeIds.map((tradeId) => ({ trade_id: tradeId, postal_code: '77406' })),
          },
        }),
      );
    };
    await setZones([kept.id]);
    await retireTrade(kept.id);
    await retireTrade(later.id);
    const refused = await appRejection(setZones([kept.id, later.id]));
    expect([refused.code, refused.details]).toEqual([
      'SUPPLY_REFERENCE_RETIRED',
      { fields: ['trade_id'] },
    ]);
    expect((await r().app.queries.getServiceZones({ contractorId })).zones).toEqual([
      { trade_id: kept.id, service_region_id: null, postal_code: '77406' },
    ]);
    // the zone naming the retired trade is kept when the set is written again
    await setZones([kept.id]);
    expect((await r().app.queries.getServiceZones({ contractorId })).zones).toHaveLength(1);
  });

  test('a new licence naming a retired trade is refused and nothing is written', async () => {
    const trade = await createTrade();
    await retireTrade(trade.id);
    const { technician } = await startedTechnician();
    const before = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM supply.credentials WHERE technician_id = $1',
      [technician.id],
    );
    const refused = await appRejection(
      r().run((tx) =>
        r().app.commands.submitCredential(tx, {
          actor: user(admin),
          operationId: newOperation(),
          holder: { technicianId: technician.id },
          body: {
            credential_code: 'FIXTURE_LICENSE',
            kind: 'LICENSE',
            expires_at: FUTURE,
            license: {
              license_number: 'needle-license-sup7',
              issuing_authority: 'Fixture Board',
              jurisdiction: 'US-TX',
              trade_id: trade.id,
            },
          },
        }),
      ),
    );
    expect(refused.code).toBe('SUPPLY_REFERENCE_RETIRED');
    expect(
      await sql<{ n: string }>(
        'SELECT count(*)::text AS n FROM supply.credentials WHERE technician_id = $1',
        [technician.id],
      ),
    ).toEqual(before);
  });

  test('the guard: a code never changes and a retired code never comes back, whatever writes the row', async () => {
    const trade = await createTrade();
    const skill = await createSkill(trade.id);
    await retireTrade(trade.id);
    await retireSkill(skill.id);
    const refusedBy = async (text: string, params: string[]): Promise<string | undefined> => {
      try {
        await db().transaction((tx) => tx.query(text, params));
        return undefined;
      } catch (error) {
        return String((error as { cause?: { message?: string } }).cause?.message ?? error);
      }
    };
    for (const [text, params] of [
      ['UPDATE supply.trades SET retired_at = NULL WHERE id = $1', [trade.id]],
      ['UPDATE supply.trades SET retired_at = now() WHERE id = $1', [trade.id]],
      ["UPDATE supply.trades SET trade_code = 'RENAMED_X' WHERE id = $1", [trade.id]],
      ['UPDATE supply.skills SET retired_at = NULL WHERE id = $1', [skill.id]],
      ["UPDATE supply.skills SET skill_code = 'RENAMED_Y' WHERE id = $1", [skill.id]],
      // review of 2026-11-28: nothing deletes a code either, retired or not
      ['DELETE FROM supply.skills WHERE id = $1', [skill.id]],
      ['DELETE FROM supply.trades WHERE id = $1', [trade.id]],
      ['TRUNCATE supply.skills CASCADE', []],
      ['TRUNCATE supply.trades CASCADE', []],
    ] as const) {
      expect(await refusedBy(text, [...params]), text).toBeDefined();
    }
    // an active row can be renamed or deleted by nothing either
    const activeSkillTrade = await createTrade();
    const activeSkill = await createSkill(activeSkillTrade.id);
    expect(
      await refusedBy('DELETE FROM supply.skills WHERE id = $1', [activeSkill.id]),
    ).toBeDefined();
    expect(
      await sql<{ n: string }>('SELECT count(*)::text AS n FROM supply.skills WHERE id = $1', [
        activeSkill.id,
      ]),
    ).toEqual([{ n: '1' }]);
    const active = await createTrade();
    expect(
      await refusedBy("UPDATE supply.trades SET trade_code = 'RENAMED_Z' WHERE id = $1", [
        active.id,
      ]),
    ).toBeDefined();
    expect(
      await sql(
        'SELECT trade_code, retired_at IS NOT NULL AS retired FROM supply.trades WHERE id = $1',
        [trade.id],
      ),
    ).toEqual([{ trade_code: trade.trade_code, retired: true }]);
  });
  // review of 2026-11-28: a retire racing an assignment. Either the assignment is refused, or it
  // committed before the retire; never a new assignment after the retirement committed.
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: newId(), request_id: newId() }, work);
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  /** A promise and whether it has settled yet. */
  function watched<T>(promise: Promise<T>) {
    const state = { settled: false };
    const done = promise.finally(() => {
      state.settled = true;
    });
    // a rejection is asserted by the caller; keep it from being reported as unhandled meanwhile
    done.catch(() => undefined);
    return { state, done };
  }
  const heldSkills = (technicianId: string) =>
    sql<{ skill_id: string }>(
      'SELECT skill_id FROM supply.technician_skills WHERE technician_id = $1 ORDER BY skill_id',
      [technicianId],
    );

  test('race: a retire in flight makes the assignment wait, and once it commits the assignment is refused', async () => {
    const trade = await createTrade();
    const skill = await createSkill(trade.id);
    const { technician } = await startedTechnician();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const retireWritten = new Promise<void>((resolve) => (written = resolve));
    const retiring = inContext(() =>
      db().transaction(async (tx) => {
        await r().app.commands.retireSkill(tx, {
          actor: user(staff),
          operationId: newOperation(),
          skillId: skill.id,
          body: { reason_code: 'FIXTURE_RACE' },
        });
        written();
        await gate;
      }),
    );
    await retireWritten;
    const assigning = watched(assignSkills(technician, [skill.id]));
    await pause(400);
    expect(assigning.state.settled, 'the assignment waited for the retire').toBe(false);
    release();
    await retiring;
    expect((await appRejection(assigning.done)).code).toBe('SUPPLY_REFERENCE_RETIRED');
    expect(await heldSkills(technician.id)).toEqual([]);
  });

  test('race: an assignment in flight makes the retire wait, so the assignment committed before the retirement', async () => {
    const trade = await createTrade();
    const skill = await createSkill(trade.id);
    const { technician } = await startedTechnician();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let checked!: () => void;
    const assignmentChecked = new Promise<void>((resolve) => (checked = resolve));
    const assigning = inContext(() =>
      db().transaction(async (tx) => {
        await r().app.commands.assignTechnicianSkills(tx, {
          actor: user(admin),
          operationId: newOperation(),
          technicianId: technician.id,
          body: { expected_version: technician.version, skill_ids: [skill.id] },
        });
        checked();
        await gate;
      }),
    );
    await assignmentChecked;
    const retiring = watched(retireSkill(skill.id));
    await pause(400);
    expect(retiring.state.settled, 'the retire waited for the assignment').toBe(false);
    release();
    await assigning;
    expect((await retiring.done).outcome).toBe('changed');
    // the assignment is history now: it committed while the skill was active, and it stays
    expect(await heldSkills(technician.id)).toEqual([{ skill_id: skill.id }]);
  });

  test('race: a trade retire in flight makes a zone write wait, and once it commits the zone is refused', async () => {
    const trade = await createTrade();
    const contractorId = await contractor();
    const version = (await r().app.queries.getServiceZones({ contractorId })).version;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const retireWritten = new Promise<void>((resolve) => (written = resolve));
    const retiring = inContext(() =>
      db().transaction(async (tx) => {
        await r().app.commands.retireTrade(tx, {
          actor: user(staff),
          operationId: newOperation(),
          tradeId: trade.id,
          body: { reason_code: 'FIXTURE_RACE' },
        });
        written();
        await gate;
      }),
    );
    await retireWritten;
    const zoning = watched(
      r().run((tx) =>
        r().app.commands.setServiceZones(tx, {
          actor: user(admin),
          operationId: newOperation(),
          scope: { contractorId },
          confirmedRegionIds: [],
          body: {
            expected_version: version,
            zones: [{ trade_id: trade.id, postal_code: '77406' }],
          },
        }),
      ),
    );
    await pause(400);
    expect(zoning.state.settled, 'the zone write waited for the retire').toBe(false);
    release();
    await retiring;
    expect((await appRejection(zoning.done)).code).toBe('SUPPLY_REFERENCE_RETIRED');
    expect((await r().app.queries.getServiceZones({ contractorId })).zones).toEqual([]);
  });
});
