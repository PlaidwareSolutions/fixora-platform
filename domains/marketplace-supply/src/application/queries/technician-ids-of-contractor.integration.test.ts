import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  closeTestDatabase,
  createContractor,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';
import { createMarketplaceSupplyFacade } from './facade.js';

/**
 * FIX-CON-009 (plan D-2) against a real PostgreSQL: the facade names every technician row of ONE
 * contractor, in any status, and never another company's.
 */
describe('FIX-CON-009: technicianIdsOfContractor', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('every row of the contractor in any status, in id order; another company never', async () => {
    const a = await inTx(createContractor);
    const b = await inTx(createContractor);
    const add = (contractorId: string) =>
      inTx((tx) => technicianRepository.createTechnician(tx, { contractorId, userId: null }));
    const mine = [await add(a.id), await add(a.id), await add(a.id)];
    const foreign = await add(b.id);
    // a row that ended still held its past jobs: it is named
    await inTx((tx) =>
      tx.query("UPDATE supply.technicians SET status = 'INACTIVE' WHERE id = $1", [
        mine[0]?.id ?? '',
      ]),
    );
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const ids = await facade.technicianIdsOfContractor(a.id);
    expect(ids).toEqual(mine.map((t) => t.id).sort());
    expect(ids).not.toContain(foreign.id);
    expect(await facade.technicianIdsOfContractor(b.id)).toEqual([foreign.id]);
  });

  test('an unknown contractor and an id that is not a uuid name no one', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    expect(await facade.technicianIdsOfContractor(newId())).toEqual([]);
    expect(await facade.technicianIdsOfContractor('not-a-uuid')).toEqual([]);
  });
});
