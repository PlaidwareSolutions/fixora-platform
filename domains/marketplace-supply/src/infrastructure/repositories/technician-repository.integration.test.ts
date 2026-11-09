import * as testing from '@fixora/platform-database/testing';
import { type Database, type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { contractorRepository } from './contractor-repository.js';
import { operationRepository } from './operation-repository.js';
import { referenceRepository } from './reference-repository.js';
import { serviceZoneRepository } from './service-zone-repository.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  constraintOf,
  createContractor,
  createTechnician,
  newId,
  openTestDatabase,
  rejection,
} from './supply.test-support.js';
import { technicianRepository as repository } from './technician-repository.js';

describe('FIX-SUP-001 AC-7: contractor, technician, zones, reference data and operations', () => {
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

  test('a contractor is created, loaded and saved by compare-and-set', async () => {
    const created = await inTx(createContractor);
    expect(created.version).toBe(1);
    const saved = await inTx((tx) =>
      contractorRepository.saveContractor(tx, {
        id: created.id,
        legalName: 'Renamed LLC',
        version: 1,
      }),
    );
    expect(saved).toMatchObject({ legalName: 'Renamed LLC', version: 2 });
    const stale = await appRejection(
      inTx((tx) =>
        contractorRepository.saveContractor(tx, { id: created.id, legalName: 'Old', version: 1 }),
      ),
    );
    expect(stale.code).toBe(VERSION_CONFLICT.code);
    expect(
      (await inTx((tx) => contractorRepository.loadContractor(tx, created.id)))?.legalName,
    ).toBe('Renamed LLC');
    expect(
      (
        await appRejection(
          inTx((tx) =>
            contractorRepository.saveContractor(tx, { id: newId(), legalName: 'x', version: 1 }),
          ),
        )
      ).code,
    ).toBe('SUPPLY_CONTRACTOR_NOT_FOUND');
  });

  test('a technician starts INVITED without a user and a save moves status_changed_at', async () => {
    const { technician, contractor } = await inTx((tx) => createTechnician(tx));
    expect(technician).toMatchObject({
      contractorId: contractor.id,
      userId: null,
      status: 'INVITED',
      version: 1,
    });
    const userId = newId();
    const saved = await inTx((tx) =>
      repository.saveTechnician(tx, {
        id: technician.id,
        userId,
        status: 'PROFILE_STARTED',
        version: 1,
      }),
    );
    expect(saved).toMatchObject({ userId, status: 'PROFILE_STARTED', version: 2 });
    expect(saved.statusChangedAt.getTime()).toBeGreaterThan(technician.statusChangedAt.getTime());
    const same = await inTx((tx) =>
      repository.saveTechnician(tx, {
        id: technician.id,
        userId,
        status: 'PROFILE_STARTED',
        version: 2,
      }),
    );
    expect(same.statusChangedAt).toEqual(saved.statusChangedAt);
  });

  test('a stale technician save is VERSION_CONFLICT and writes nothing; a missing one is not found', async () => {
    const { technician } = await inTx((tx) => createTechnician(tx));
    const state = { id: technician.id, userId: null, status: 'INACTIVE', version: 9 } as const;
    expect((await appRejection(inTx((tx) => repository.saveTechnician(tx, state)))).code).toBe(
      VERSION_CONFLICT.code,
    );
    const loaded = await inTx((tx) => repository.loadTechnician(tx, technician.id));
    expect(loaded?.technician).toMatchObject({ status: 'INVITED', version: 1 });
    const missing = { ...state, id: newId(), version: 1 };
    expect((await appRejection(inTx((tx) => repository.saveTechnician(tx, missing)))).code).toBe(
      'SUPPLY_TECHNICIAN_NOT_FOUND',
    );
  });

  test('past INVITED a technician needs a user; a withdrawn invitation can end without one', async () => {
    const { technician } = await inTx((tx) => createTechnician(tx));
    const error = await rejection(
      inTx((tx) =>
        repository.saveTechnician(tx, {
          id: technician.id,
          userId: null,
          status: 'PROFILE_STARTED',
          version: 1,
        }),
      ),
    );
    expect(constraintOf(error)).toBe('technicians_user_required_check');
    const ended = await inTx((tx) =>
      repository.saveTechnician(tx, {
        id: technician.id,
        userId: null,
        status: 'INACTIVE',
        version: 1,
      }),
    );
    expect(ended.status).toBe('INACTIVE');
  });

  test('one user is one technician per contractor, and may be one at another contractor', async () => {
    const userId = newId();
    const { contractor } = await inTx((tx) => createTechnician(tx, { userId }));
    const duplicate = await appRejection(
      inTx((tx) => repository.createTechnician(tx, { contractorId: contractor.id, userId })),
    );
    expect(duplicate.code).toBe('SUPPLY_WRITE_CONFLICT');
    await expect(inTx((tx) => createTechnician(tx, { userId }))).resolves.toBeDefined();
  });

  test('a technician of an unknown contractor is a rejected write', async () => {
    const error = await appRejection(
      inTx((tx) => repository.createTechnician(tx, { contractorId: newId() })),
    );
    expect(error.code).toBe('SUPPLY_WRITE_REJECTED');
  });

  test('the child sets are replaced whole and read back with the aggregate', async () => {
    const suffix = newId().slice(0, 8).toUpperCase();
    const { technician } = await inTx((tx) => createTechnician(tx));
    const id = technician.id;
    const starts = new Date('2026-12-01T14:00:00.000Z');
    const ends = new Date('2026-12-01T22:00:00.000Z');
    const trade = await inTx((tx) =>
      referenceRepository.createTrade(tx, { tradeCode: `FIXTURE_${suffix}` }),
    );
    const skill = await inTx((tx) =>
      referenceRepository.createSkill(tx, { tradeId: trade.id, skillCode: 'FIXTURE_SKILL' }),
    );
    const at = (version: number) => ({ technicianId: id, version });
    await inTx(async (tx) => {
      const profile = await repository.ensureServiceProfile(tx, id);
      expect((await repository.ensureServiceProfile(tx, id)).id).toBe(profile.id);
      await repository.replaceSkills(tx, at(1), [skill.id, skill.id]);
      await repository.replaceEquipment(tx, at(2), ['FIXTURE_A', 'FIXTURE_B']);
      await repository.replacePreferences(tx, at(3), ['FIXTURE_NO_ATTICS']);
      await repository.replaceMinimumTickets(tx, at(4), [trade.id, null]);
      expect(
        await repository.replaceAvailability(tx, at(5), [{ startsAt: starts, endsAt: ends }]),
      ).toBe(6);
    });
    const first = await inTx((tx) => repository.loadTechnician(tx, id));
    expect(first).toMatchObject({
      skillIds: [skill.id],
      equipmentCodes: ['FIXTURE_A', 'FIXTURE_B'],
      preferenceCodes: ['FIXTURE_NO_ATTICS'],
      availability: [{ startsAt: starts, endsAt: ends }],
    });
    expect(first?.serviceProfile).toMatchObject({ technicianId: id, approvedAt: null });
    expect([...(first?.minimumTicketTradeIds ?? [])].sort()).toEqual([trade.id, null].sort());
    await inTx(async (tx) => {
      await repository.replaceSkills(tx, at(6), []);
      await repository.replaceEquipment(tx, at(7), ['FIXTURE_B']);
      await repository.replacePreferences(tx, at(8), []);
      await repository.replaceMinimumTickets(tx, at(9), []);
      await repository.replaceAvailability(tx, at(10), []);
    });
    expect(await inTx((tx) => repository.loadTechnician(tx, id))).toMatchObject({
      skillIds: [],
      equipmentCodes: ['FIXTURE_B'],
      preferenceCodes: [],
      minimumTicketTradeIds: [],
      availability: [],
    });
  });

  test('a replace on a missing technician is not found, and an inverted window is refused', async () => {
    const missing = { technicianId: newId(), version: 1 };
    expect((await appRejection(inTx((tx) => repository.replaceSkills(tx, missing, [])))).code).toBe(
      'SUPPLY_TECHNICIAN_NOT_FOUND',
    );
    const { technician } = await inTx((tx) => createTechnician(tx));
    const at = new Date('2026-12-01T14:00:00.000Z');
    const error = await rejection(
      inTx((tx) =>
        repository.replaceAvailability(tx, { technicianId: technician.id, version: 1 }, [
          { startsAt: at, endsAt: at },
        ]),
      ),
    );
    expect(constraintOf(error)).toBe('availability_window_check');
  });

  test('D-15: of two concurrent commands at one version, one wins and the other is told', async () => {
    const { technician } = await inTx((tx) => createTechnician(tx));
    const at = { technicianId: technician.id, version: 1 };
    const settled = await Promise.allSettled([
      inTx((tx) => repository.replaceEquipment(tx, at, ['FIXTURE_FIRST'])),
      inTx((tx) => repository.replaceEquipment(tx, at, ['FIXTURE_SECOND'])),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(
      settled.flatMap((s) => (s.status === 'rejected' ? [s.reason as unknown] : [])),
    ).toMatchObject([{ code: VERSION_CONFLICT.code }]);
    const loaded = await inTx((tx) => repository.loadTechnician(tx, technician.id));
    expect(loaded?.technician.version).toBe(2);
    expect(loaded?.equipmentCodes).toHaveLength(1);
  });

  test('two concurrent saves at one version apply once', async () => {
    const { technician } = await inTx((tx) => createTechnician(tx));
    const state = { id: technician.id, userId: null, status: 'INACTIVE', version: 1 } as const;
    const settled = await Promise.allSettled([
      inTx((tx) => repository.saveTechnician(tx, state)),
      inTx((tx) => repository.saveTechnician(tx, state)),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const loaded = await inTx((tx) => repository.loadTechnician(tx, technician.id));
    expect(loaded?.technician.version).toBe(2);
  });

  test('a record for an unknown technician is not found, and a retried create is a conflict', async () => {
    const check = {
      technicianId: newId(),
      providerKey: 'fixture-provider',
      outcomeCode: 'FIXTURE_OUTCOME',
      occurredAt: new Date(),
    };
    expect(
      (await appRejection(inTx((tx) => repository.recordBackgroundCheck(tx, check)))).code,
    ).toBe('SUPPLY_TECHNICIAN_NOT_FOUND');
    const contractor = await inTx(createContractor);
    const input = { id: newId(), contractorId: contractor.id };
    await inTx((tx) => repository.createTechnician(tx, input));
    expect((await appRejection(inTx((tx) => repository.createTechnician(tx, input)))).code).toBe(
      'SUPPLY_WRITE_CONFLICT',
    );
  });

  test('a listed contractor returns its technicians in creation order', async () => {
    // created first, so a cursor that leaked across contractors would return the whole other roster
    const other = await inTx((tx) => createTechnician(tx));
    const { contractor, technician } = await inTx((tx) => createTechnician(tx));
    const second = await inTx((tx) =>
      repository.createTechnician(tx, { contractorId: contractor.id }),
    );
    const listed = await inTx((tx) =>
      repository.listTechniciansForContractor(tx, contractor.id, 10),
    );
    expect(listed.map((t) => t.id)).toEqual([technician.id, second.id]);
    // FIX-CON-003: a keyset page after the first, and a cursor from another contractor reads nothing
    const after = await inTx((tx) =>
      repository.listTechniciansForContractor(tx, contractor.id, 10, technician.id),
    );
    expect(after.map((t) => t.id)).toEqual([second.id]);
    const foreign = await inTx((tx) =>
      repository.listTechniciansForContractor(tx, contractor.id, 10, other.technician.id),
    );
    expect(foreign).toEqual([]);
  });

  test('zones are a replaced set for a contractor or one of its technicians', async () => {
    const { contractor, technician } = await inTx((tx) => createTechnician(tx));
    const region = newId();
    const place = { tradeId: null, serviceRegionId: null };
    const whole = { contractorId: contractor.id, technicianId: null };
    const own = { contractorId: contractor.id, technicianId: technician.id };
    await inTx(async (tx) => {
      await serviceZoneRepository.replaceZones(tx, { ...whole, contractorVersion: 1 }, [
        { ...place, postalCode: '77002' },
        { tradeId: null, serviceRegionId: region, postalCode: null },
      ]);
      await serviceZoneRepository.replaceZones(tx, { ...own, contractorVersion: 2 }, [
        { ...place, postalCode: '77003' },
      ]);
    });
    expect(await inTx((tx) => serviceZoneRepository.listZones(tx, whole))).toHaveLength(2);
    const zones = await inTx((tx) => serviceZoneRepository.listZones(tx, own));
    expect(zones.map((z) => z.postalCode)).toEqual(['77003']);
    const replaced = await inTx((tx) =>
      serviceZoneRepository.replaceZones(tx, { ...whole, contractorVersion: 3 }, []),
    );
    expect(replaced).toEqual({ zones: [], contractorVersion: 4 });
    const stale = await appRejection(
      inTx((tx) => serviceZoneRepository.replaceZones(tx, { ...whole, contractorVersion: 3 }, [])),
    );
    expect(stale.code).toBe(VERSION_CONFLICT.code);
    expect(await inTx((tx) => serviceZoneRepository.listZones(tx, own))).toHaveLength(1);
  });

  test('a zone needs a place, is listed once, and a technician of another contractor is refused', async () => {
    const { contractor } = await inTx((tx) => createTechnician(tx));
    const other = await inTx((tx) => createTechnician(tx));
    const scope = { contractorId: contractor.id, technicianId: null, contractorVersion: 1 };
    const empty = { tradeId: null, serviceRegionId: null, postalCode: null };
    const none = await rejection(
      inTx((tx) => serviceZoneRepository.replaceZones(tx, scope, [empty])),
    );
    expect(constraintOf(none)).toBe('service_zones_place_check');
    const zip = { ...empty, postalCode: '77002' };
    const twice = await appRejection(
      inTx((tx) => serviceZoneRepository.replaceZones(tx, scope, [zip, zip])),
    );
    expect(twice.code).toBe('SUPPLY_WRITE_CONFLICT');
    const crossed = await rejection(
      inTx((tx) =>
        serviceZoneRepository.replaceZones(
          tx,
          { contractorId: contractor.id, technicianId: other.technician.id, contractorVersion: 1 },
          [zip],
        ),
      ),
    );
    expect(constraintOf(crossed)).toBe('service_zones_technician_fkey');
    expect(
      (
        await appRejection(
          inTx((tx) =>
            serviceZoneRepository.replaceZones(
              tx,
              { contractorId: newId(), technicianId: null, contractorVersion: 1 },
              [],
            ),
          ),
        )
      ).code,
    ).toBe('SUPPLY_CONTRACTOR_NOT_FOUND');
  });

  test('trades and skills are unique opaque codes', async () => {
    const code = `FIXTURE_${newId().slice(0, 8).toUpperCase()}`;
    const trade = await inTx((tx) => referenceRepository.createTrade(tx, { tradeCode: code }));
    expect(
      (await appRejection(inTx((tx) => referenceRepository.createTrade(tx, { tradeCode: code }))))
        .code,
    ).toBe('SUPPLY_WRITE_CONFLICT');
    await inTx((tx) =>
      referenceRepository.createSkill(tx, { tradeId: trade.id, skillCode: 'FIXTURE_ONE' }),
    );
    expect(
      (
        await appRejection(
          inTx((tx) =>
            referenceRepository.createSkill(tx, { tradeId: trade.id, skillCode: 'FIXTURE_ONE' }),
          ),
        )
      ).code,
    ).toBe('SUPPLY_WRITE_CONFLICT');
    expect((await inTx((tx) => referenceRepository.listTrades(tx))).map((t) => t.id)).toContain(
      trade.id,
    );
    expect(await inTx((tx) => referenceRepository.listSkills(tx, trade.id))).toHaveLength(1);
  });

  test('an operation id is recorded once per aggregate and its command can be read back', async () => {
    const aggregate = { type: 'Technician', id: newId() } as const;
    const operationId = newId();
    const record = () =>
      inTx((tx) => operationRepository.recordOperation(tx, aggregate, operationId, 'startProfile'));
    expect(await record()).toEqual({ recorded: true });
    expect(await record()).toEqual({ recorded: false });
    expect(await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId))).toBe(
      'startProfile',
    );
    expect(
      await inTx((tx) => operationRepository.commandOf(tx, aggregate, newId())),
    ).toBeUndefined();
  });
});
