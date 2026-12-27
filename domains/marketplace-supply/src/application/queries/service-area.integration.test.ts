import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import { type Rig, buildRig, newOperation } from '../commands/application.test-support.js';

/**
 * G-TECH-020-3 on PostgreSQL: the places a technician can be matched in, from their own and their
 * company's zones only. The API reads the time zones of these places.
 */
const user = (userId: string) => ({ type: 'user', userId }) as const;

describe('G-TECH-020-3: the service area of a technician', () => {
  let handle: TestHandle | undefined;
  let rig: Rig | undefined;
  const r = (): Rig => {
    if (rig === undefined) throw new Error('rig not initialised');
    return rig;
  };
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    const database: Database = handle.database;
    rig = buildRig(database, createMemoryObjectStore());
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  const admin = newId();
  async function company(): Promise<string> {
    const made = await r().run((tx) =>
      r().app.commands.createContractor(tx, {
        actor: user(newId()),
        operationId: newOperation(),
        body: { legal_name: 'Fixture Heating LLC' },
      }),
    );
    return made.data.id;
  }
  async function slot(contractorId: string): Promise<string> {
    const made = await r().run((tx) =>
      r().app.commands.inviteTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        contractorId,
        body: undefined,
      }),
    );
    return made.data.id;
  }
  async function setZones(
    scope: { readonly contractorId: string } | { readonly technicianId: string },
    zones: readonly { service_region_id?: string; postal_code?: string }[],
  ): Promise<void> {
    const { version } = await r().app.queries.getServiceZones(scope);
    await r().run((tx) =>
      r().app.commands.setServiceZones(tx, {
        actor: user(admin),
        operationId: newOperation(),
        scope,
        confirmedRegionIds: zones.flatMap((zone) => zone.service_region_id ?? []),
        body: { expected_version: version, zones },
      }),
    );
  }

  test('their own and their company zones, each place once and sorted; never a colleague or another company', async () => {
    const [first, second, colleagueRegion, foreignRegion] = [newId(), newId(), newId(), newId()];
    const contractorId = await company();
    const me = await slot(contractorId);
    const colleague = await slot(contractorId);
    const read = (id: string) => r().app.queries.serviceAreaOfTechnician(id);
    expect(await read(me)).toEqual({ serviceRegionIds: [], postalCodes: [] });

    await setZones({ contractorId }, [
      { service_region_id: first, postal_code: '77002' },
      { postal_code: '77001' },
    ]);
    await setZones({ technicianId: me }, [
      { service_region_id: second },
      { service_region_id: first },
      { postal_code: '77002' },
    ]);
    await setZones({ technicianId: colleague }, [{ service_region_id: colleagueRegion }]);
    await setZones({ contractorId: await company() }, [{ service_region_id: foreignRegion }]);

    expect(await read(me)).toEqual({
      serviceRegionIds: [first, second].sort(),
      postalCodes: ['77001', '77002'],
    });
    expect(await read(colleague)).toEqual({
      serviceRegionIds: [first, colleagueRegion].sort(),
      postalCodes: ['77001', '77002'],
    });
    for (const unknown of [newId(), 'not-an-id']) {
      expect((await appRejection(read(unknown))).code).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
    }
  });
});
