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
import { assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The Appointment repository (FIX-FUL-001 decisions D-1, D-8, D-16), saved by compare-and-set. The
 * window, the lead time, the overlap rule and the reschedule allowance are OD-W4-04: this repository
 * checks only the order of the window's ends and leaves the rest to the policy. A time left out of a
 * save keeps the stored one.
 */

const COLUMNS = `id, service_request_id, assignment_id, state, state_changed_at, window_starts_at,
  window_ends_at, en_route_at, arrived_at, cancelled_at, version, created_at, updated_at`;

interface AppointmentRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly assignment_id: string;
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
        `INSERT INTO fulfillment.appointments (id, service_request_id, assignment_id)
         VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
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
