import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createMarketplaceSupplyFacade } from '../../contracts/public.js';
import { referenceRepository } from '../../infrastructure/repositories/reference-repository.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';
import {
  type TestHandle,
  closeTestDatabase,
  createContractor,
  createTechnician,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';

/**
 * FIX-ID-007 AC-02: the Supply facade answers whether a contractor (the organization of ADR-0012 R9)
 * exists, on its own transaction; an unknown or malformed id is `false`, and a failed read rejects
 * and is never read as "no such contractor" (ADR-0011 S6).
 */
describe('FIX-ID-007: the Supply facade confirms an organization', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a contractor exists; an unknown id and a malformed one do not', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const created = await db().transaction((tx) => createContractor(tx));
    expect(await facade.contractorExists(created.id)).toBe(true);
    expect(await facade.contractorExists(newId())).toBe(false);
    expect(await facade.contractorExists('not-a-uuid')).toBe(false);
  });

  test('a failed read rejects: it is never "false"', async () => {
    const broken = {
      transaction: () => Promise.reject(new Error('database is down')),
    } as unknown as Database;
    await expect(
      createMarketplaceSupplyFacade({ database: broken }).contractorExists(newId()),
    ).rejects.toThrow('database is down');
  });

  test('FIX-RISK-012 D-7: a technician belongs to a contractor and may have a user; ids only', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const userId = newId();
    const { contractor, technician } = await db().transaction((tx) =>
      createTechnician(tx, { userId }),
    );
    expect(await facade.technicianAffiliation(technician.id)).toEqual({
      contractorId: contractor.id,
      userId,
    });
    const invited = await db().transaction((tx) => createTechnician(tx));
    expect(await facade.technicianAffiliation(invited.technician.id)).toEqual({
      contractorId: invited.contractor.id,
      userId: null,
    });
    expect(await facade.technicianAffiliation(newId())).toBeNull();
    expect(await facade.technicianAffiliation('not-a-uuid')).toBeNull();
  });

  test('FIX-FUL-002 Part B: techniciansOfUser returns every working row, none for a non-technician; SUSPENDED counts, INACTIVE and onboarding do not', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const userId = newId();
    const setStatus = (id: string, status: string) =>
      db().transaction((tx) =>
        tx.query('UPDATE supply.technicians SET status = $2 WHERE id = $1', [id, status]),
      );
    // none
    expect(await facade.techniciansOfUser(userId)).toEqual([]);
    expect(await facade.techniciansOfUser('not-a-uuid')).toEqual([]);
    // an onboarding (invited) row is not a working technician
    const first = await db().transaction((tx) => createTechnician(tx, { userId }));
    expect(await facade.techniciansOfUser(userId)).toEqual([]);
    // one
    await setStatus(first.technician.id, 'ACTIVE');
    expect(await facade.techniciansOfUser(userId)).toEqual([
      { technicianId: first.technician.id, contractorId: first.contractor.id, status: 'ACTIVE' },
    ]);
    // several: a second company's row is NOT collapsed into null; SUSPENDED sits beside ACTIVE
    const second = await db().transaction((tx) => createTechnician(tx, { userId }));
    await setStatus(second.technician.id, 'SUSPENDED');
    const both = await facade.techniciansOfUser(userId);
    expect(both.map((r) => r.status).sort()).toEqual(['ACTIVE', 'SUSPENDED']);
    expect(both.map((r) => r.contractorId).sort()).toEqual(
      [first.contractor.id, second.contractor.id].sort(),
    );
    // an INACTIVE row beside an ACTIVE one is not returned
    await setStatus(second.technician.id, 'INACTIVE');
    expect(await facade.techniciansOfUser(userId)).toEqual([
      { technicianId: first.technician.id, contractorId: first.contractor.id, status: 'ACTIVE' },
    ]);
    // a failed read rejects, never "none"
    const broken = {
      transaction: () => Promise.reject(new Error('database is down')),
    } as unknown as Database;
    await expect(
      createMarketplaceSupplyFacade({ database: broken }).techniciansOfUser(userId),
    ).rejects.toThrow('database is down');
  });

  test('FIX-RISK-012 D-7: a failed technician read rejects: it is never null', async () => {
    const broken = {
      transaction: () => Promise.reject(new Error('database is down')),
    } as unknown as Database;
    await expect(
      createMarketplaceSupplyFacade({ database: broken }).technicianAffiliation(newId()),
    ).rejects.toThrow('database is down');
  });

  test('FIX-RISK-012 SEC-1: a technician row makes a user a colleague of the contractor, with no membership', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const userId = newId();
    const { contractor } = await db().transaction((tx) => createTechnician(tx, { userId }));
    expect(await facade.isTechnicianOfContractor(contractor.id, userId)).toBe(true);
    expect(await facade.isTechnicianOfContractor(contractor.id, newId())).toBe(false);
    expect(await facade.isTechnicianOfContractor(newId(), userId)).toBe(false);
    expect(await facade.isTechnicianOfContractor('x', userId)).toBe(false);
    const broken = {
      transaction: () => Promise.reject(new Error('database is down')),
    } as unknown as Database;
    await expect(
      createMarketplaceSupplyFacade({ database: broken }).isTechnicianOfContractor(
        contractor.id,
        userId,
      ),
    ).rejects.toThrow('database is down');
  });

  test('G-FUL-002-1: only the rows that are exactly ACTIVE, whatever else was asked; a failed read rejects', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const rows = new Map<string, string>();
    for (const status of ['ACTIVE', 'ACTIVE', 'SUSPENDED', 'INACTIVE', 'APPROVED']) {
      const { technician } = await db().transaction((tx) =>
        createTechnician(tx, { userId: newId() }),
      );
      await db().transaction((tx) =>
        tx.query('UPDATE supply.technicians SET status = $2 WHERE id = $1', [
          technician.id,
          status,
        ]),
      );
      rows.set(technician.id, status);
    }
    const active = [...rows].filter(([, status]) => status === 'ACTIVE').map(([id]) => id);
    expect(await facade.activeTechniciansAmong([...rows.keys(), newId()])).toEqual(active.sort());
    expect(await facade.activeTechniciansAmong(active.slice(0, 1))).toEqual(active.slice(0, 1));
    expect(await facade.activeTechniciansAmong([])).toEqual([]);
    await expect(facade.activeTechniciansAmong(['not-a-uuid'])).rejects.toThrow();
    const broken = {
      transaction: () => Promise.reject(new Error('database is down')),
    } as unknown as Database;
    await expect(
      createMarketplaceSupplyFacade({ database: broken }).activeTechniciansAmong(active),
    ).rejects.toThrow('database is down');
  });

  test('the factory refuses anything that is not a database', () => {
    expect(() => createMarketplaceSupplyFacade({ database: {} as Database })).toThrow(TypeError);
    expect(() => createMarketplaceSupplyFacade(undefined as never)).toThrow(TypeError);
  });

  test('FIX-FUL-002: the trade candidate list and the eligibility facts are plain data, active technicians only', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const code = `TRADE_${newId().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
    const { technician, active } = await db().transaction(async (tx) => {
      const trade = await referenceRepository.createTrade(tx, { tradeCode: code });
      const skill = await referenceRepository.createSkill(tx, {
        tradeId: trade.id,
        skillCode: 'SKILL_A',
      });
      const made = await createTechnician(tx, { userId: newId() });
      const other = await createTechnician(tx, { userId: newId() });
      for (const t of [made.technician, other.technician]) {
        await technicianRepository.replaceSkills(tx, { technicianId: t.id, version: t.version }, [
          skill.id,
        ]);
      }
      const fresh = await technicianRepository.loadTechnician(tx, made.technician.id);
      if (fresh === undefined) throw new Error('missing');
      await technicianRepository.replaceAvailability(
        tx,
        { technicianId: made.technician.id, version: fresh.technician.version },
        [{ startsAt: new Date('2026-11-12T09:00:00Z'), endsAt: new Date('2026-11-12T17:00:00Z') }],
      );
      const current = await technicianRepository.loadTechnician(tx, made.technician.id);
      if (current === undefined) throw new Error('missing');
      const saved = await technicianRepository.saveTechnician(tx, {
        id: made.technician.id,
        userId: made.technician.userId,
        status: 'ACTIVE',
        version: current.technician.version,
      });
      return { technician: made.technician, active: saved };
    });
    expect(active.status).toBe('ACTIVE');
    const candidates = await facade.techniciansForTrade(code, 10);
    // the other technician holds the skill but is not ACTIVE: it is not listed
    expect(candidates?.technicianIds).toEqual([technician.id]);
    expect(await facade.techniciansForTrade('NO_SUCH_TRADE', 10)).toBeNull();
    const facts = await facade.technicianEligibilityFacts(technician.id);
    expect(facts).toMatchObject({ technicianId: technician.id, status: 'ACTIVE' });
    expect(facts?.availability).toHaveLength(1);
    expect(await facade.technicianEligibilityFacts(newId())).toBeNull();
    expect(await facade.technicianEligibilityFacts('not-a-uuid')).toBeNull();
  });

  test("FIX-FUL-009 review M3: matching facts carry Supply's coverage answer; Supply's own rule evaluates its own rows", async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const { technician, tradeId } = await db().transaction(async (tx) => {
      const trade = await referenceRepository.createTrade(tx, {
        tradeCode: `TRADE_${newId().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
      });
      const made = await createTechnician(tx, { userId: newId() });
      await tx.query(
        'INSERT INTO supply.service_zones (contractor_id, technician_id, postal_code) VALUES ($1, NULL, $2)',
        [made.technician.contractorId, '77406'],
      );
      return { technician: made.technician, tradeId: trade.id };
    });
    const area = { tradeId, serviceRegionId: null, postalCode: '77406' };
    expect(await facade.technicianMatchingFacts(technician.id, area)).toMatchObject({
      technicianId: technician.id,
      contractorId: technician.contractorId,
      userId: technician.userId,
      coverage: 'POSTAL_CODE',
    });
    expect(
      (await facade.technicianMatchingFacts(technician.id, { ...area, postalCode: '10001' }))
        ?.coverage,
    ).toBe('NONE');
    expect(await facade.technicianMatchingFacts(newId(), area)).toBeNull();
    expect(await facade.technicianMatchingFacts('not-a-uuid', area)).toBeNull();
    // not ACTIVE, no requirement set, an unknown block state: Supply's reasons, in Supply's order
    const answer = await facade.evaluateTechnicianEligibility(technician.id, {
      requirements: null,
      blockState: 'UNKNOWN',
      serviceArea: 'COVERED',
      now: new Date(),
    });
    expect(answer?.eligible).toBe(false);
    expect(answer?.reasons).toEqual(
      expect.arrayContaining([
        'NO_ACTIVE_REQUIREMENTS',
        'TECHNICIAN_NOT_ACTIVE',
        'BLOCK_STATE_UNKNOWN',
      ]),
    );
    expect(
      await facade.evaluateTechnicianEligibility(newId(), {
        requirements: null,
        blockState: 'CLEAR',
        serviceArea: 'COVERED',
        now: new Date(),
      }),
    ).toBeNull();
  });
});
