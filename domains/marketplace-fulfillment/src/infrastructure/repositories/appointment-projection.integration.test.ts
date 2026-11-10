import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { appointmentRepository } from './appointment-repository.js';
import { etaRecordRepository } from './eta-record-repository.js';
import { operationRepository } from './operation-repository.js';
import {
  createOperationalLocationRepository,
  operationalLocationRepository,
} from './operational-location-repository.js';
import {
  appRejection,
  constraintOf,
  createAssignment,
  createRequestWithCandidates,
  insertLocation,
  evaluatedAt,
  newId,
  rejection,
  useTestDatabase,
} from './fulfillment.test-support.js';
import { LOCATION_CAPTURE_DECIDED } from '../../domain/value-objects/decisions.js';
import { write } from './sql.js';

/**
 * The Appointment aggregate, the two ephemeral projections and the idempotency key of FIX-FUL-001
 * against a real PostgreSQL (decisions D-8, D-9, D-16, D-17; invariant 5).
 */
const placeholderCount = (sql: string): number =>
  Math.max(...[...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));

const enabledLocations = createOperationalLocationRepository({ captureDecided: true });

describe('FIX-FUL-001: Appointment, location, ETA and operation keys', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const start = new Date(evaluatedAt.getTime() + 86_400_000);
  const end = new Date(start.getTime() + 7_200_000);

  const appointmentFor = async () => {
    const technicianId = newId();
    const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
    const assignment = await inTx((tx) => createAssignment(tx, request, technicianId));
    const appointment = await inTx((tx) =>
      appointmentRepository.createAppointment(tx, {
        serviceRequestId: request.id,
        assignmentId: assignment.id,
      }),
    );
    return { technicianId, request, assignment, appointment };
  };

  describe('the appointment', () => {
    test('it starts UNSCHEDULED with no window; a save sets the window under the version', async () => {
      const { appointment, request } = await appointmentFor();
      expect(appointment).toMatchObject({ state: 'UNSCHEDULED', windowStartsAt: null, version: 1 });
      const scheduled = await inTx((tx) =>
        appointmentRepository.saveAppointment(tx, {
          id: appointment.id,
          state: 'SCHEDULED',
          windowStartsAt: start,
          windowEndsAt: end,
          version: 1,
        }),
      );
      expect(scheduled).toMatchObject({
        state: 'SCHEDULED',
        windowStartsAt: start,
        windowEndsAt: end,
        version: 2,
      });
      const enRoute = await inTx((tx) =>
        appointmentRepository.saveAppointment(tx, {
          id: appointment.id,
          state: 'EN_ROUTE',
          enRouteAt: start,
          version: 2,
        }),
      );
      expect(enRoute).toMatchObject({ state: 'EN_ROUTE', enRouteAt: start, windowStartsAt: start });
      const stale = await appRejection(
        inTx((tx) =>
          appointmentRepository.saveAppointment(tx, {
            id: appointment.id,
            state: 'ARRIVED',
            arrivedAt: end,
            version: 1,
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(
        await inTx((tx) => appointmentRepository.listAppointmentsForRequest(tx, request.id)),
      ).toHaveLength(1);
      const missing = await appRejection(
        inTx((tx) =>
          appointmentRepository.saveAppointment(tx, {
            id: newId(),
            state: 'CANCELLED',
            cancelledAt: end,
            version: 1,
          }),
        ),
      );
      expect(missing.code).toBe('FULFILLMENT_APPOINTMENT_NOT_FOUND');
    });

    test('the database keeps a scheduled appointment windowed and each business time with its state', async () => {
      const { appointment } = await appointmentFor();
      const attempt = (sql: string) =>
        rejection(
          inTx((tx) =>
            write(tx, sql, [appointment.id, start, end].slice(0, placeholderCount(sql))),
          ),
        );
      expect(
        constraintOf(
          await attempt("UPDATE fulfillment.appointments SET state = 'SCHEDULED' WHERE id = $1"),
        ),
      ).toBe('appointments_scheduled_window_check');
      expect(
        constraintOf(
          await attempt(
            'UPDATE fulfillment.appointments SET window_starts_at = $3, window_ends_at = $2 WHERE id = $1',
          ),
        ),
      ).toBe('appointments_window_order_check');
      expect(
        constraintOf(
          await attempt('UPDATE fulfillment.appointments SET window_starts_at = $2 WHERE id = $1'),
        ),
      ).toBe('appointments_window_pair_check');
      expect(
        constraintOf(
          await attempt(
            "UPDATE fulfillment.appointments SET state = 'EN_ROUTE', window_starts_at = $2, window_ends_at = $3 WHERE id = $1",
          ),
        ),
      ).toBe('appointments_en_route_check');
      expect(
        constraintOf(
          await attempt(
            "UPDATE fulfillment.appointments SET state = 'CANCELLED', window_starts_at = $2, window_ends_at = $3 WHERE id = $1",
          ),
        ),
      ).toBe('appointments_cancelled_check');
      expect(
        constraintOf(
          await attempt(
            "UPDATE fulfillment.appointments SET state = 'LATE', window_starts_at = $2, window_ends_at = $3 WHERE id = $1",
          ),
        ),
      ).toBe('appointments_state_check');
    });

    test('an appointment follows an assignment of the same request, and its identity is fixed', async () => {
      const { request, appointment } = await appointmentFor();
      const other = await inTx((tx) => createRequestWithCandidates(tx, [newId()]));
      const orphan = await appRejection(
        inTx((tx) =>
          appointmentRepository.createAppointment(tx, {
            serviceRequestId: other.id,
            assignmentId: appointment.assignmentId,
          }),
        ),
      );
      expect(orphan.code).toBe('FULFILLMENT_WRITE_REJECTED');
      expect(constraintOf(orphan)).toBe('appointments_assignment_fkey');
      const moved = await rejection(
        inTx((tx) =>
          write(tx, 'UPDATE fulfillment.appointments SET assignment_id = $2 WHERE id = $1', [
            appointment.id,
            newId(),
          ]),
        ),
      );
      expect(constraintOf(moved)).toBe('appointments_identity_fixed');
      expect(request.id).toBe(appointment.serviceRequestId);
    });
  });

  describe('ETA records (OD-W4-06: nothing writes them yet)', () => {
    test('a recalculation appends a row, the latest computed_at is current, and a row is never edited', async () => {
      const { appointment, request } = await appointmentFor();
      expect(await inTx((tx) => etaRecordRepository.latestEta(tx, appointment.id))).toBeUndefined();
      const first = await inTx((tx) =>
        etaRecordRepository.appendEta(tx, {
          serviceRequestId: request.id,
          appointmentId: appointment.id,
          expectedArrivalAt: start,
          sourceCode: 'FIXTURE_SOURCE',
          computedAt: evaluatedAt,
        }),
      );
      const second = await inTx((tx) =>
        etaRecordRepository.appendEta(tx, {
          serviceRequestId: request.id,
          appointmentId: appointment.id,
          expectedArrivalAt: end,
          sourceCode: 'FIXTURE_SOURCE',
          computedAt: new Date(evaluatedAt.getTime() + 1000),
        }),
      );
      expect((await inTx((tx) => etaRecordRepository.latestEta(tx, appointment.id)))?.id).toBe(
        second.id,
      );
      const error = await rejection(
        inTx((tx) =>
          write(tx, 'UPDATE fulfillment.eta_records SET source_code = $2 WHERE id = $1', [
            first.id,
            'OTHER',
          ]),
        ),
      );
      expect(constraintOf(error)).toBe('eta_records_append_only');
      const wrong = await appRejection(
        inTx((tx) =>
          etaRecordRepository.appendEta(tx, {
            serviceRequestId: newId(),
            appointmentId: appointment.id,
            expectedArrivalAt: start,
            sourceCode: 'FIXTURE_SOURCE',
            computedAt: evaluatedAt,
          }),
        ),
      );
      expect(constraintOf(wrong)).toBe('eta_records_appointment_fkey');
    });
  });

  describe('operational location (invariant 5; OD-W4-05: nothing writes it yet)', () => {
    test('the shipped repository refuses to write a position until OD-W4-05 is decided', async () => {
      expect(LOCATION_CAPTURE_DECIDED).toBe(false);
      const error = await appRejection(
        inTx((tx) =>
          operationalLocationRepository.upsertLocation(tx, {
            technicianId: newId(),
            latitude: 1,
            longitude: 1,
            observedAt: evaluatedAt,
            expiresAt: end,
          }),
        ),
      );
      expect(error.code).toBe('FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED');
    });

    test('a position must expire: infinity is refused', async () => {
      for (const expiresAt of ['infinity']) {
        const error = await rejection(
          inTx((tx) =>
            insertLocation(tx, {
              technicianId: newId(),
              latitude: 1,
              longitude: 1,
              observedAt: evaluatedAt,
              expiresAt,
            }),
          ),
        );
        expect(constraintOf(error)).toBe('technician_operational_locations_finite_check');
      }
    });

    test('one current position per technician, replaced in place, with an expiry and a placeholder class', async () => {
      const technicianId = newId();
      const first = await inTx((tx) =>
        enabledLocations.upsertLocation(tx, {
          technicianId,
          latitude: 29.5,
          longitude: -95.7,
          observedAt: evaluatedAt,
          expiresAt: start,
        }),
      );
      expect(first.retentionClass).toBe('FULFILLMENT_LOCATION_RETENTION_UNDECIDED');
      const replaced = await inTx((tx) =>
        enabledLocations.upsertLocation(tx, {
          technicianId,
          latitude: 29.6,
          longitude: -95.8,
          observedAt: new Date(evaluatedAt.getTime() + 1000),
          expiresAt: end,
        }),
      );
      expect(replaced).toMatchObject({ id: first.id, latitude: 29.6, expiresAt: end });
      expect(
        await inTx((tx) => operationalLocationRepository.loadLocation(tx, technicianId)),
      ).toEqual(replaced);
      expect(
        await inTx((tx) => operationalLocationRepository.loadLocation(tx, newId())),
      ).toBeUndefined();
      await expect(
        inTx((tx) =>
          enabledLocations.upsertLocation(tx, {
            technicianId,
            latitude: 91,
            longitude: 0,
            observedAt: evaluatedAt,
            expiresAt: start,
          }),
        ),
      ).rejects.toThrow(TypeError);
      const expiryBeforeObservation = await rejection(
        inTx((tx) =>
          enabledLocations.upsertLocation(tx, {
            technicianId: newId(),
            latitude: 1,
            longitude: 1,
            observedAt: start,
            expiresAt: evaluatedAt,
          }),
        ),
      );
      expect(constraintOf(expiryBeforeObservation)).toBe(
        'technician_operational_locations_expiry_check',
      );
    });

    test('expired positions are deleted in batches, and live ones stay', async () => {
      const [old, live] = [newId(), newId()] as const;
      const past = new Date('2020-01-01T00:00:00.000Z');
      await inTx(async (tx) => {
        await enabledLocations.upsertLocation(tx, {
          technicianId: old,
          latitude: 1,
          longitude: 1,
          observedAt: past,
          expiresAt: new Date(past.getTime() + 1000),
        });
        await enabledLocations.upsertLocation(tx, {
          technicianId: live,
          latitude: 2,
          longitude: 2,
          observedAt: evaluatedAt,
          expiresAt: end,
        });
      });
      const deleted = await inTx((tx) =>
        operationalLocationRepository.deleteExpiredLocations(tx, evaluatedAt, 1000),
      );
      expect(deleted).toBeGreaterThanOrEqual(1);
      expect(
        await inTx((tx) => operationalLocationRepository.loadLocation(tx, old)),
      ).toBeUndefined();
      expect(
        await inTx((tx) => operationalLocationRepository.loadLocation(tx, live)),
      ).toBeDefined();
    });
  });

  describe('the idempotency key (retried commands)', () => {
    test('an operation id is recorded once per aggregate, and its command is readable', async () => {
      const aggregate = { type: 'ServiceRequest', id: newId() } as const;
      const operationId = newId();
      expect(
        await inTx((tx) =>
          operationRepository.recordOperation(tx, aggregate, operationId, 'CreateServiceRequest'),
        ),
      ).toEqual({ recorded: true });
      expect(
        await inTx((tx) =>
          operationRepository.recordOperation(tx, aggregate, operationId, 'CreateServiceRequest'),
        ),
      ).toEqual({ recorded: false });
      expect(await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId))).toBe(
        'CreateServiceRequest',
      );
      expect(
        await inTx((tx) =>
          operationRepository.commandOf(tx, { type: 'JobOffer', id: aggregate.id }, operationId),
        ),
      ).toBeUndefined();
      expect(
        await inTx((tx) =>
          operationRepository.recordOperation(
            tx,
            { type: 'JobOffer', id: aggregate.id },
            operationId,
            'AcceptJobOffer',
          ),
        ),
      ).toEqual({ recorded: true });
      await expect(
        inTx((tx) =>
          operationRepository.recordOperation(
            tx,
            { type: 'Technician' as never, id: aggregate.id },
            operationId,
            'X',
          ),
        ),
      ).rejects.toThrow(TypeError);
    });
  });
});
