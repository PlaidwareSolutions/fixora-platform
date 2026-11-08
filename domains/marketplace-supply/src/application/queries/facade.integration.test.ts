import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createMarketplaceSupplyFacade } from '../../contracts/public.js';
import {
  type TestHandle,
  closeTestDatabase,
  createContractor,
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

  test('the factory refuses anything that is not a database', () => {
    expect(() => createMarketplaceSupplyFacade({ database: {} as Database })).toThrow(TypeError);
    expect(() => createMarketplaceSupplyFacade(undefined as never)).toThrow(TypeError);
  });
});
