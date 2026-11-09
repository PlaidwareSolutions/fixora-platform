import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createMarketplaceSupplyFacade } from '../../contracts/public.js';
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

  test('the factory refuses anything that is not a database', () => {
    expect(() => createMarketplaceSupplyFacade({ database: {} as Database })).toThrow(TypeError);
    expect(() => createMarketplaceSupplyFacade(undefined as never)).toThrow(TypeError);
  });
});
