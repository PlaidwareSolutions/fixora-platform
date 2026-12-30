import * as testing from '@fixora/platform-database/testing';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { assignmentRepository } from './assignment-repository.js';
import {
  createOperationalLocationRepository,
  operationalLocationRepository,
} from './operational-location-repository.js';
import { serviceRequestRepository } from './service-request-repository.js';
import {
  NEEDLE_LATITUDE,
  NEEDLE_POSTAL,
  appRejection,
  createAssignment,
  createRequestWithCandidates,
  createServiceRequest,
  evaluatedAt,
  newId,
  rejection,
  useTestDatabase,
} from './fulfillment.test-support.js';

/**
 * The failure tests of FIX-FUL-001: a rolled-back write leaves nothing, and no log line of the handle
 * carries a technician position or a postal code (requirement "Observability", decision D-20).
 */
const enabledLocations = createOperationalLocationRepository({ captureDecided: true });

describe('FIX-FUL-001: rollback and logging', () => {
  const sink = createMemorySink();
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll }, sink);

  test('a unit of work that throws after writing leaves no request, candidate, assignment or position', async () => {
    const technicianId = newId();
    const boom = new Error('rollback on purpose');
    let requestId = '';
    const error = await rejection(
      inTx(async (tx) => {
        const request = await createRequestWithCandidates(tx, [technicianId]);
        requestId = request.id;
        await createAssignment(tx, request, technicianId);
        await enabledLocations.upsertLocation(tx, {
          technicianId,
          latitude: 1,
          longitude: 1,
          observedAt: evaluatedAt,
          expiresAt: new Date(evaluatedAt.getTime() + 1000),
        });
        throw boom;
      }),
    );
    expect(error).toBe(boom);
    expect(
      await inTx((tx) => serviceRequestRepository.loadServiceRequest(tx, requestId)),
    ).toBeUndefined();
    expect(
      await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, requestId)),
    ).toBeUndefined();
    expect(
      await inTx((tx) => operationalLocationRepository.loadLocation(tx, technicianId)),
    ).toBeUndefined();
  });

  test('a refused second assignment rolls the whole unit back, the first assignment untouched', async () => {
    const [a, b] = [newId(), newId()] as const;
    const request = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
    const first = await inTx((tx) => createAssignment(tx, request, a));
    await appRejection(
      inTx(async (tx) => {
        await serviceRequestRepository.saveServiceRequest(tx, {
          id: request.id,
          state: 'ASSIGNED',
          version: request.version,
        });
        await createAssignment(tx, request, b);
      }),
    );
    expect(
      (await inTx((tx) => serviceRequestRepository.loadServiceRequest(tx, request.id)))?.state,
    ).toBe('CREATED');
    expect(
      (await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, request.id)))?.id,
    ).toBe(first.id);
  });

  test('no log line carries a position or a postal code, for a success or a refused statement', async () => {
    const technicianId = newId();
    await inTx(async (tx) => {
      await createServiceRequest(tx, { postalCode: NEEDLE_POSTAL });
      await enabledLocations.upsertLocation(tx, {
        technicianId,
        latitude: NEEDLE_LATITUDE,
        longitude: -NEEDLE_LATITUDE,
        observedAt: evaluatedAt,
        expiresAt: new Date(evaluatedAt.getTime() + 1000),
      });
    });
    await rejection(
      inTx((tx) =>
        enabledLocations.upsertLocation(tx, {
          technicianId: newId(),
          latitude: NEEDLE_LATITUDE,
          longitude: NEEDLE_LATITUDE,
          observedAt: new Date(evaluatedAt.getTime() + 5000),
          expiresAt: evaluatedAt,
        }),
      ),
    );
    expect(sink.records.length).toBeGreaterThan(0);
    // a random id can hold the same digits by chance, so ids are taken out first
    const lines = JSON.stringify(sink.records).replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '<id>',
    );
    expect(lines).not.toContain(String(NEEDLE_LATITUDE));
    expect(lines).not.toContain(NEEDLE_POSTAL);
  });
});
