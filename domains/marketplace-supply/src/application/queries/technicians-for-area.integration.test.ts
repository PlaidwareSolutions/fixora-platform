import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { contractorRepository } from '../../infrastructure/repositories/contractor-repository.js';
import { referenceRepository } from '../../infrastructure/repositories/reference-repository.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';
import { createMarketplaceSupplyFacade } from './facade.js';

/**
 * `techniciansForArea` against a real PostgreSQL: who works in one trade and area, oldest record first,
 * with the name of the company and nothing of a person.
 */
describe('techniciansForArea', () => {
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

  const REGION = newId();
  const code = (): string => `TRADE_${newId().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
  const trade = () =>
    inTx(async (tx) => {
      const made = await referenceRepository.createTrade(tx, { tradeCode: code() });
      const skill = await referenceRepository.createSkill(tx, {
        tradeId: made.id,
        skillCode: code().replace('TRADE', 'SKILL'),
      });
      return { ...made, skillId: skill.id };
    });
  const company = (legalName: string) =>
    inTx((tx) => contractorRepository.createContractor(tx, { legalName }));
  /** `day`: when the record was made, so the order is known. */
  const technician = (
    contractorId: string,
    skillIds: readonly string[],
    day: number,
    status = 'ACTIVE',
  ): Promise<string> =>
    inTx(async (tx) => {
      const made = await technicianRepository.createTechnician(tx, {
        contractorId,
        userId: newId(),
      });
      await technicianRepository.replaceSkills(
        tx,
        { technicianId: made.id, version: made.version },
        skillIds,
      );
      await tx.query('UPDATE supply.technicians SET status = $2, created_at = $3 WHERE id = $1', [
        made.id,
        status,
        new Date(Date.UTC(2026, 0, day)),
      ]);
      return made.id;
    });
  const zone = (
    contractorId: string,
    technicianId: string | null,
    area: { zip?: string; region?: string; tradeId?: string },
  ) =>
    inTx((tx) =>
      tx.query(
        'INSERT INTO supply.service_zones (contractor_id, technician_id, trade_id, service_region_id, postal_code) VALUES ($1, $2, $3, $4, $5)',
        [contractorId, technicianId, area.tradeId ?? null, area.region ?? null, area.zip ?? null],
      ),
    );

  test('only ACTIVE technicians of the trade in the area, oldest record first, each once, with the company name only', async () => {
    const [plumbing, other] = [await trade(), await trade()];
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const [near, far] = [await company('Near Plumbing LLC'), await company('Far Plumbing LLC')];
    await zone(near.id, null, { zip: '77406' });
    // a second zone that fits too: nobody is listed twice
    await zone(near.id, null, { region: REGION });
    await zone(far.id, null, { zip: '10001' });
    const second = await technician(near.id, [plumbing.skillId], 2);
    const first = await technician(near.id, [plumbing.skillId, other.skillId], 1);
    await technician(near.id, [plumbing.skillId], 3, 'SUSPENDED');
    await technician(near.id, [other.skillId], 4);
    await technician(far.id, [plumbing.skillId], 5);
    // a zone of the technician's own, in a company that works elsewhere
    const ownZone = await technician(far.id, [plumbing.skillId], 6);
    await zone(far.id, ownZone, { zip: '77406', tradeId: plumbing.id });
    // the same zone for another trade does not count
    const wrongTrade = await technician(far.id, [plumbing.skillId], 7);
    await zone(far.id, wrongTrade, { zip: '77406', tradeId: other.id });

    const area = { tradeCode: plumbing.tradeCode, serviceRegionId: null, postalCode: '77406' };
    expect(await facade.techniciansForArea(area, 10)).toEqual({
      technicians: [
        { technicianId: first, companyName: 'Near Plumbing LLC' },
        { technicianId: second, companyName: 'Near Plumbing LLC' },
        { technicianId: ownZone, companyName: 'Far Plumbing LLC' },
      ],
      more: false,
    });
    // by region
    expect(
      (
        await facade.techniciansForArea({ ...area, serviceRegionId: REGION, postalCode: null }, 10)
      )?.technicians.map((one) => one.technicianId),
    ).toEqual([first, second]);
    // the limit cuts after the area was looked at, and says so
    const cut = await facade.techniciansForArea(area, 2);
    expect(cut?.technicians.map((one) => one.technicianId)).toEqual([first, second]);
    expect(cut?.more).toBe(true);
    expect((await facade.techniciansForArea(area, 3))?.more).toBe(false);
    // no area at all is nobody's area
    expect(await facade.techniciansForArea({ ...area, postalCode: null }, 10)).toEqual({
      technicians: [],
      more: false,
    });
  });

  test('an unknown trade is null; a trade without skills names nobody', async () => {
    const facade = createMarketplaceSupplyFacade({ database: db() });
    const area = { serviceRegionId: null, postalCode: '77406' };
    expect(await facade.techniciansForArea({ ...area, tradeCode: 'NO_SUCH_TRADE' }, 10)).toBeNull();
    const bare = await inTx((tx) => referenceRepository.createTrade(tx, { tradeCode: code() }));
    expect(await facade.techniciansForArea({ ...area, tradeCode: bare.tradeCode }, 10)).toEqual({
      technicians: [],
      more: false,
    });
  });
});
