import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  Appointment,
  AppointmentChange,
  AppointmentRepository,
  NewAppointment,
} from '../../domain/aggregates/model.js';
import { FULFILLMENT_APPOINTMENT_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type AppointmentState,
  isAppointmentState,
} from '../../domain/value-objects/vocabulary.js';
import { assertLimit, assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The Appointment repository (FIX-FUL-001 decisions D-1, D-8, D-16), saved by compare-and-set. The
 * window, the lead time, the overlap rule and the reschedule allowance are OD-W4-04: this repository
 * checks only the order of the window's ends and leaves the rest to the policy. A time left out of a
 * save keeps the stored one.
 */

const COLUMNS = `id, service_request_id, assignment_id, technician_id, state, state_changed_at, window_starts_at,
  window_ends_at, en_route_at, arrived_at, cancelled_at, version, created_at, updated_at`;

interface AppointmentRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly assignment_id: string;
  readonly technician_id: string;
  readonly state: AppointmentState;
  readonly state_changed_at: Date;
  readonly window_starts_at: Date | null;
  readonly window_ends_at: Date | null;
  readonly en_route_at: Date | null;
  readonly arrived_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toAppointment = (row: AppointmentRow): Appointment =>
  Object.freeze({
    id: row.id,
    serviceRequestId: row.service_request_id,
    assignmentId: row.assignment_id,
    technicianId: row.technician_id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    windowStartsAt: row.window_starts_at,
    windowEndsAt: row.window_ends_at,
    enRouteAt: row.en_route_at,
    arrivedAt: row.arrived_at,
    cancelledAt: row.cancelled_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM fulfillment.appointments WHERE id = $1`;
const UPDATE_SQL = `UPDATE fulfillment.appointments SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, window_starts_at = COALESCE($3, window_starts_at),
  window_ends_at = COALESCE($4, window_ends_at), en_route_at = COALESCE($5, en_route_at),
  arrived_at = COALESCE($6, arrived_at), cancelled_at = COALESCE($7, cancelled_at),
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $8 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM fulfillment.appointments WHERE id = $1';

const optionalDate = (value: Date | null | undefined): boolean =>
  value === undefined || value === null || isDate(value);

export function createAppointmentRepository(): AppointmentRepository {
  return Object.freeze<AppointmentRepository>({
    async createAppointment(tx: Transaction, input: NewAppointment) {
      const operation = 'createAppointment';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(isUuid(input.assignmentId), operation, 'assignmentId', 'a lowercase uuid');
      const { rows } = await write<AppointmentRow>(
        tx,
        // the technician is the assignment's own (0047 binds them by a composite foreign key)
        `INSERT INTO fulfillment.appointments (id, service_request_id, assignment_id, technician_id)
         VALUES ($1, $2, $3, (SELECT technician_id FROM fulfillment.assignments WHERE id = $3::uuid))
         RETURNING ${COLUMNS}`,
        [id, input.serviceRequestId, input.assignmentId],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toAppointment(row);
    },

    async loadAppointment(tx: Transaction, id) {
      assertTransaction(tx, 'loadAppointment');
      assertThat(isUuid(id), 'loadAppointment', 'id', 'a lowercase uuid');
      const row = (await tx.query<AppointmentRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toAppointment(row);
    },

    async saveAppointment(tx: Transaction, next: AppointmentChange) {
      const operation = 'saveAppointment';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isAppointmentState(next.state), operation, 'state', 'a known state');
      for (const field of [
        'windowStartsAt',
        'windowEndsAt',
        'enRouteAt',
        'arrivedAt',
        'cancelledAt',
      ] as const) {
        assertThat(optionalDate(next[field]), operation, field, 'a valid Date or null');
      }
      await saveVersioned(tx, {
        id: next.id,
        updateSql: UPDATE_SQL,
        updateParams: [
          next.id,
          next.state,
          next.windowStartsAt ?? null,
          next.windowEndsAt ?? null,
          next.enRouteAt ?? null,
          next.arrivedAt ?? null,
          next.cancelledAt ?? null,
          next.version,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: FULFILLMENT_APPOINTMENT_NOT_FOUND,
      });
      const row = (await tx.query<AppointmentRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toAppointment(row);
    },

    async liveWindowsForTechnicians(tx: Transaction, technicianIds) {
      const operation = 'liveWindowsForTechnicians';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(technicianIds) && technicianIds.every(isUuid),
        operation,
        'technicianIds',
        'an array of lowercase uuids',
      );
      const result = new Map<string, { startsAt: Date; endsAt: Date }[]>();
      if (technicianIds.length === 0) return result;
      const { rows } = await tx.query<{ technician_id: string; starts_at: Date; ends_at: Date }>(
        `SELECT a.technician_id, ap.window_starts_at AS starts_at, ap.window_ends_at AS ends_at
         FROM fulfillment.appointments ap
         JOIN fulfillment.assignments a ON a.id = ap.assignment_id
         WHERE a.technician_id = ANY($1::uuid[])
           AND ap.state IN ('SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED')
           AND ap.window_starts_at IS NOT NULL AND ap.window_ends_at IS NOT NULL`,
        [[...technicianIds]],
      );
      for (const row of rows) {
        const list = result.get(row.technician_id) ?? [];
        list.push({ startsAt: row.starts_at, endsAt: row.ends_at });
        result.set(row.technician_id, list);
      }
      return result;
    },

    async listLiveAppointmentsForTechnician(tx: Transaction, technicianId) {
      assertTransaction(tx, 'listLiveAppointmentsForTechnician');
      assertThat(
        isUuid(technicianId),
        'listLiveAppointmentsForTechnician',
        'technicianId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<AppointmentRow>(
        `SELECT ${COLUMNS} FROM fulfillment.appointments
         WHERE technician_id = $1 AND state IN ('SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED')
         ORDER BY id`,
        [technicianId],
      );
      return Object.freeze(rows.map(toAppointment));
    },

    async listAppointmentsForTechnician(tx: Transaction, technicianIds, limit) {
      assertTransaction(tx, 'listAppointmentsForTechnician');
      assertThat(
        Array.isArray(technicianIds) && technicianIds.length > 0 && technicianIds.every(isUuid),
        'listAppointmentsForTechnician',
        'technicianIds',
        'a non-empty array of lowercase uuids',
      );
      // FIX-FUL-007 D-8: an appointment of an ENDED assignment is not the technician's to read any
      // more (the displaced technician reads nothing; the access-after period is undecided)
      const { rows } = await tx.query<AppointmentRow>(
        `SELECT ${COLUMNS} FROM fulfillment.appointments ap
         WHERE ap.technician_id = ANY($1::uuid[]) AND ap.state NOT IN ('RESCHEDULED', 'CANCELLED')
           AND EXISTS (SELECT 1 FROM fulfillment.assignments s
                        WHERE s.id = ap.assignment_id AND s.ended_at IS NULL)
         ORDER BY ap.window_starts_at NULLS LAST, ap.id LIMIT $2`,
        [[...technicianIds], assertLimit(limit, 'listAppointmentsForTechnician')],
      );
      return Object.freeze(rows.map(toAppointment));
    },

    async listAppointmentsForAssignments(tx: Transaction, assignmentIds) {
      const operation = 'listAppointmentsForAssignments';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(assignmentIds) && assignmentIds.every(isUuid),
        operation,
        'assignmentIds',
        'an array of uuids',
      );
      if (assignmentIds.length === 0) return Object.freeze([]);
      const { rows } = await tx.query<AppointmentRow>(
        `SELECT ${COLUMNS} FROM fulfillment.appointments WHERE assignment_id = ANY($1::uuid[])
         ORDER BY assignment_id, created_at, id`,
        [[...assignmentIds]],
      );
      return Object.freeze(rows.map(toAppointment));
    },

    async currentAppointmentIdOfRequest(tx: Transaction, serviceRequestId) {
      const operation = 'currentAppointmentIdOfRequest';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      // FIX-FUL-007 D-6: the latest row that was not replaced; a reschedule creates its replacement
      // in the same transaction, so the answer follows it; a cancelled visit stays current
      const { rows } = await tx.query<{ readonly id: string }>(
        `SELECT id FROM fulfillment.appointments
         WHERE service_request_id = $1 AND state NOT IN ('RESCHEDULED')
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [serviceRequestId],
      );
      return rows[0]?.id ?? null;
    },

    async lockTechnicianCalendar(tx: Transaction, technicianId) {
      assertTransaction(tx, 'lockTechnicianCalendar');
      assertThat(
        isUuid(technicianId),
        'lockTechnicianCalendar',
        'technicianId',
        'a lowercase uuid',
      );
      // held to the end of the transaction; the key names the calendar, never another lock family
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('fulfillment.technician-calendar:' || $1::text, 0))",
        [technicianId],
      );
    },

    async listAppointmentsForRequest(tx: Transaction, serviceRequestId) {
      assertTransaction(tx, 'listAppointmentsForRequest');
      assertThat(
        isUuid(serviceRequestId),
        'listAppointmentsForRequest',
        'serviceRequestId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<AppointmentRow>(
        `SELECT ${COLUMNS} FROM fulfillment.appointments WHERE service_request_id = $1
         ORDER BY created_at, id`,
        [serviceRequestId],
      );
      return Object.freeze(rows.map(toAppointment));
    },
  });
}

export const appointmentRepository: AppointmentRepository = createAppointmentRepository();
