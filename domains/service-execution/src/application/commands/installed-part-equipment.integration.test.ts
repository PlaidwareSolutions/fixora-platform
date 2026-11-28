import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  type Party,
  TEST_PRICE,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
  user,
} from './application.test-support.js';
import { codeOf } from './proving.test-support.js';

/**
 * FIX-SVC-008 Part A on a real PostgreSQL with the REAL outbox (plan D-1 to D-3, D-14): the
 * equipment reference on an installed part. A part names at most one equipment, only one of the
 * work order's property as the route read it (the command checks it after its actor checks); the
 * stored part and `GetInstalledParts` hold it; `PART_INSTALLED` version 2 carries the request, the
 * equipment and the identifiers as stored; the audit row carries the equipment id and never a make,
 * model or serial number. A refusal writes no part, no outbox row and no audit row.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

describe('FIX-SVC-008: the equipment a part was fitted to', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: ServiceApplication;
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    app = composeFor(db(), world, { outbox });
  };
  const STAFF = op();
  const asTech = (party: Party, workOrderId: string, extra: Record<string, unknown> = {}) =>
    ({ actor: user(party.technicianUserId), operationId: op(), workOrderId, ...extra }) as never;

  async function inProgress(party: Party): Promise<string> {
    const id = (
      await inTx((tx) =>
        app.commands.createWorkOrder(tx, {
          actor: user(STAFF),
          operationId: op(),
          assignmentId: party.assignmentId,
        }),
      )
    ).aggregateId;
    await inTx((tx) => app.commands.acceptWorkOrder(tx, asTech(party, id)));
    await inTx((tx) =>
      app.commands.confirmScope(
        tx,
        asTech(party, id, { workDescription: 'Replace the igniter.', price: TEST_PRICE }),
      ),
    );
    await inTx((tx) => app.commands.startWork(tx, asTech(party, id)));
    return id;
  }

  /** The technician's part-record audit rows of a work order. */
  const partAudits = async (party: Party, workOrderId: string) =>
    (await readAuditEvents(db(), { actorId: party.technicianUserId })).filter(
      (row) => row.action === 'work-order.part.record' && row.resource_id === workOrderId,
    );
  const counts = async (party: Party, workOrderId: string) => ({
    parts: (
      await handle.inTx((tx) =>
        tx.query<{ n: string }>(
          'SELECT count(*)::text AS n FROM service.installed_parts WHERE work_order_id = $1',
          [workOrderId],
        ),
      )
    ).rows[0]?.n,
    audits: (await partAudits(party, workOrderId)).length,
  });
  const partEvents = async (partId: string) =>
    (await readOutboxEvents(db(), { aggregateId: partId })).filter(
      (row) => row.event_type === 'fixora.service_execution.part_installed',
    );

  const EQUIPMENT = randomUUID();
  const OTHER = randomUUID();
  const identifiers = {
    manufacturer: 'NEEDLE-maker-acme',
    modelNumber: 'NEEDLE-model-x1',
    serialNumber: 'NEEDLE-serial-0042',
  };

  test('AC-1, AC-2: the part holds the equipment it names; PART_INSTALLED version 2 carries the request, the equipment and the identifiers as stored', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await inProgress(party);
    const recorded = await inTx((tx) =>
      app.commands.recordInstalledPart(
        tx,
        asTech(party, id, {
          description: 'Hot surface igniter',
          quantity: 1,
          installedAt: new Date('2026-11-28T10:30:00.000Z'),
          ...identifiers,
          equipmentId: EQUIPMENT,
          propertyEquipmentIds: [OTHER, EQUIPMENT],
        }),
      ),
    );
    const part = recorded.data.installed_part as { id: string; equipment_id: string | null };
    expect(part.equipment_id).toBe(EQUIPMENT);
    const stored = await handle.inTx((tx) =>
      tx.query<{ equipment_id: string | null }>(
        'SELECT equipment_id FROM service.installed_parts WHERE id = $1',
        [part.id],
      ),
    );
    expect(stored.rows).toEqual([{ equipment_id: EQUIPMENT }]);
    const read = await app.queries.getInstalledParts(
      { kind: 'TECHNICIAN', userId: party.technicianUserId },
      id,
    );
    expect(read.parts.map((p) => [p.id, p.equipment_id])).toEqual([[part.id, EQUIPMENT]]);

    const [event, ...more] = await partEvents(part.id);
    expect(more).toEqual([]);
    expect(event?.event_version).toBe(2);
    expect(event?.actor_id).toBe(party.technicianUserId);
    expect(event?.payload_json).toEqual({
      installed_part_id: part.id,
      work_order_id: id,
      work_task_id: null,
      quantity: 1,
      technician_id: party.technicianId,
      installed_at: '2026-11-28T10:30:00.000Z',
      supersedes_installed_part_id: null,
      service_request_id: party.requestId,
      equipment_id: EQUIPMENT,
      manufacturer: identifiers.manufacturer,
      model_number: identifiers.modelNumber,
      serial_number: identifiers.serialNumber,
    });

    // D-14: the audit row names the equipment, never a make, model or serial number
    const audits = await partAudits(party, id);
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]?.after_summary)).toContain(EQUIPMENT);
    expect(JSON.stringify(audits)).not.toContain('NEEDLE');
  });

  test('a part that names no equipment stores and publishes null', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await inProgress(party);
    const recorded = await inTx((tx) =>
      app.commands.recordInstalledPart(
        tx,
        asTech(party, id, { description: 'Filter', quantity: 1, installedAt: new Date() }),
      ),
    );
    const part = recorded.data.installed_part as { id: string; equipment_id: string | null };
    expect(part.equipment_id).toBeNull();
    const [event] = await partEvents(part.id);
    expect(event?.payload_json).toMatchObject({
      equipment_id: null,
      manufacturer: null,
      model_number: null,
      serial_number: null,
      service_request_id: party.requestId,
    });
  });

  test("D-2: an equipment that is not one of the property's, no list read, or a malformed id is SERVICE_REQUEST_INVALID and writes nothing", async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await inProgress(party);
    const before = await counts(party, id);
    for (const extra of [
      { equipmentId: OTHER, propertyEquipmentIds: [EQUIPMENT] },
      { equipmentId: EQUIPMENT, propertyEquipmentIds: [] },
      { equipmentId: EQUIPMENT },
      { equipmentId: 'not-a-uuid', propertyEquipmentIds: ['not-a-uuid'] },
    ]) {
      const refused = inTx((tx) =>
        app.commands.recordInstalledPart(
          tx,
          asTech(party, id, {
            description: 'Igniter',
            quantity: 1,
            installedAt: new Date(),
            ...identifiers,
            ...extra,
          }),
        ),
      );
      let details: unknown;
      try {
        await refused;
      } catch (error) {
        details = (error as { code?: string; details?: unknown }).details;
        expect((error as { code?: string }).code).toBe('SERVICE_REQUEST_INVALID');
        expect(JSON.stringify(error)).not.toContain('NEEDLE');
      }
      expect(details, JSON.stringify(extra)).toEqual({ fields: ['equipment_id'] });
      expect(await counts(party, id)).toEqual(before);
    }
  });

  test('D-2: the actor is checked before the equipment: a colleague who is not the assignee is refused as before', async () => {
    fresh();
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const id = await inProgress(party);
    const before = await counts(party, id);
    expect(
      await codeOf(
        inTx((tx) =>
          app.commands.recordInstalledPart(tx, {
            actor: user(randomUUID()),
            operationId: op(),
            workOrderId: id,
            description: 'Igniter',
            quantity: 1,
            installedAt: new Date(),
            equipmentId: OTHER,
            propertyEquipmentIds: [EQUIPMENT],
          }),
        ),
      ),
    ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    expect(await counts(party, id)).toEqual(before);
  });
});
