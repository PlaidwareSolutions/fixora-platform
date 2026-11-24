import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  AvailabilityWindowRecord,
  RequestAvailabilityRepository,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The homeowner availability windows of a service request (FIX-FUL-002, migration 0042): written once
 * with the request and never changed (the table is append only). No length, lead time or horizon is
 * decided here: the scheduling policy and the command are.
 */

interface WindowRow extends QueryRow {
  readonly id: string;
  readonly service_request_id: string;
  readonly starts_at: Date;
  readonly ends_at: Date;
}

const toWindow = (row: WindowRow): AvailabilityWindowRecord =>
  Object.freeze({
    id: row.id,
    serviceRequestId: row.service_request_id,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
  });

export function createRequestAvailabilityRepository(): RequestAvailabilityRepository {
  return Object.freeze<RequestAvailabilityRepository>({
    async addWindows(tx: Transaction, serviceRequestId, windows) {
      const operation = 'addWindows';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(
        Array.isArray(windows) &&
          windows.every(
            (w: { readonly startsAt: Date; readonly endsAt: Date }) =>
              isDate(w.startsAt) && isDate(w.endsAt) && w.endsAt.getTime() > w.startsAt.getTime(),
          ),
        operation,
        'windows',
        'an array of ordered windows',
      );
      const saved: AvailabilityWindowRecord[] = [];
      for (const window of windows) {
        const { rows } = await write<WindowRow>(
          tx,
          `INSERT INTO fulfillment.request_availability_windows (service_request_id, starts_at, ends_at)
           VALUES ($1, $2, $3) RETURNING id, service_request_id, starts_at, ends_at`,
          [serviceRequestId, window.startsAt, window.endsAt],
        );
        const row = rows[0];
        if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
        saved.push(toWindow(row));
      }
      return Object.freeze(saved);
    },

    async listWindowsForRequests(tx: Transaction, serviceRequestIds) {
      const operation = 'listWindowsForRequests';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(serviceRequestIds) && serviceRequestIds.every(isUuid),
        operation,
        'serviceRequestIds',
        'an array of uuids',
      );
      const byRequest = new Map<string, AvailabilityWindowRecord[]>();
      if (serviceRequestIds.length === 0) return byRequest;
      const { rows } = await tx.query<WindowRow>(
        `SELECT id, service_request_id, starts_at, ends_at
         FROM fulfillment.request_availability_windows
         WHERE service_request_id = ANY($1::uuid[]) ORDER BY service_request_id, starts_at, id`,
        [[...serviceRequestIds]],
      );
      for (const row of rows) {
        const list = byRequest.get(row.service_request_id) ?? [];
        list.push(toWindow(row));
        byRequest.set(row.service_request_id, list);
      }
      return byRequest;
    },

    async listWindows(tx: Transaction, serviceRequestId) {
      const operation = 'listWindows';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      const { rows } = await tx.query<WindowRow>(
        `SELECT id, service_request_id, starts_at, ends_at
         FROM fulfillment.request_availability_windows
         WHERE service_request_id = $1 ORDER BY starts_at, id`,
        [serviceRequestId],
      );
      return Object.freeze(rows.map(toWindow));
    },
  });
}

export const requestAvailabilityRepository: RequestAvailabilityRepository =
  createRequestAvailabilityRepository();
