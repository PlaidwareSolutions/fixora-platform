import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  NewServiceRequest,
  ServiceRequest,
  ServiceRequestChange,
  ServiceRequestRepository,
} from '../../domain/aggregates/model.js';
import { FULFILLMENT_SERVICE_REQUEST_NOT_FOUND } from '../../domain/errors/fulfillment-errors.js';
import {
  assertThat,
  isCode,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
  isZip,
} from '../../domain/value-objects/checks.js';
import {
  type ServiceRequestState,
  isServiceRequestState,
} from '../../domain/value-objects/vocabulary.js';
import { assertLimit, assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The ServiceRequest repository (FIX-FUL-001 decisions D-1, D-2, D-16), saved by compare-and-set. It
 * writes the state it is given: which moves are legal is FIX-FUL-003's.
 */

const COLUMNS = `id, state, state_changed_at, requested_at, requester_user_id, property_id,
  diagnostic_case_id, trade_code, service_region_id, postal_code, version, created_at, updated_at`;

export interface ServiceRequestRow extends QueryRow {
  readonly id: string;
  readonly state: ServiceRequestState;
  readonly state_changed_at: Date;
  readonly requested_at: Date;
  readonly requester_user_id: string;
  readonly property_id: string;
  readonly diagnostic_case_id: string;
  readonly trade_code: string;
  readonly service_region_id: string | null;
  readonly postal_code: string | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export const toServiceRequest = (row: ServiceRequestRow): ServiceRequest =>
  Object.freeze({
    id: row.id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    requestedAt: row.requested_at,
    requesterUserId: row.requester_user_id,
    propertyId: row.property_id,
    diagnosticCaseId: row.diagnostic_case_id,
    tradeCode: row.trade_code,
    serviceRegionId: row.service_region_id,
    postalCode: row.postal_code,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM fulfillment.service_requests WHERE id = $1`;
// status_changed_at moves only when the state does
const UPDATE_SQL = `UPDATE fulfillment.service_requests SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $3 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM fulfillment.service_requests WHERE id = $1';

export function createServiceRequestRepository(): ServiceRequestRepository {
  return Object.freeze<ServiceRequestRepository>({
    async createServiceRequest(tx: Transaction, input: NewServiceRequest) {
      const operation = 'createServiceRequest';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      const regionId = input.serviceRegionId ?? null;
      const postalCode = input.postalCode ?? null;
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a valid Date');
      assertThat(isUuid(input.requesterUserId), operation, 'requesterUserId', 'a lowercase uuid');
      assertThat(isUuid(input.propertyId), operation, 'propertyId', 'a lowercase uuid');
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(isCode(input.tradeCode), operation, 'tradeCode', 'an upper-case code');
      assertThat(
        regionId === null || isUuid(regionId),
        operation,
        'serviceRegionId',
        'a uuid or null',
      );
      assertThat(
        postalCode === null || isZip(postalCode),
        operation,
        'postalCode',
        'a ZIP or null',
      );
      assertThat(
        regionId !== null || postalCode !== null,
        operation,
        'serviceRegionId or postalCode',
        'present (an area is required)',
      );
      const { rows } = await write<ServiceRequestRow>(
        tx,
        `INSERT INTO fulfillment.service_requests
           (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code,
            service_region_id, postal_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
        [
          id,
          input.requestedAt,
          input.requesterUserId,
          input.propertyId,
          input.diagnosticCaseId,
          input.tradeCode,
          regionId,
          postalCode,
        ],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toServiceRequest(row);
    },

    async loadServiceRequest(tx: Transaction, id: string) {
      assertTransaction(tx, 'loadServiceRequest');
      assertThat(isUuid(id), 'loadServiceRequest', 'id', 'a lowercase uuid');
      const row = (await tx.query<ServiceRequestRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toServiceRequest(row);
    },

    async saveServiceRequest(tx: Transaction, next: ServiceRequestChange) {
      const operation = 'saveServiceRequest';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isServiceRequestState(next.state), operation, 'state', 'a known state');
      await saveVersioned(tx, {
        id: next.id,
        updateSql: UPDATE_SQL,
        updateParams: [next.id, next.state, next.version],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: FULFILLMENT_SERVICE_REQUEST_NOT_FOUND,
      });
      const row = (await tx.query<ServiceRequestRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toServiceRequest(row);
    },

    async listServiceRequestsForRequester(tx: Transaction, requesterUserId, limit) {
      const operation = 'listServiceRequestsForRequester';
      assertTransaction(tx, operation);
      assertThat(isUuid(requesterUserId), operation, 'requesterUserId', 'a lowercase uuid');
      const bounded = assertLimit(limit, operation);
      const { rows } = await tx.query<ServiceRequestRow>(
        `SELECT ${COLUMNS} FROM fulfillment.service_requests
         WHERE requester_user_id = $1 ORDER BY requested_at DESC, id LIMIT $2`,
        [requesterUserId, bounded],
      );
      return Object.freeze(rows.map(toServiceRequest));
    },

    async listServiceRequestsInStates(tx: Transaction, states, limit) {
      const operation = 'listServiceRequestsInStates';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(states) && states.length > 0 && states.every(isServiceRequestState),
        operation,
        'states',
        'a non-empty array of known states',
      );
      const bounded = assertLimit(limit, operation);
      const { rows } = await tx.query<ServiceRequestRow>(
        `SELECT ${COLUMNS} FROM fulfillment.service_requests
         WHERE state = ANY($1::text[]) ORDER BY state_changed_at, id LIMIT $2`,
        [[...states], bounded],
      );
      return Object.freeze(rows.map(toServiceRequest));
    },
  });
}

export const serviceRequestRepository: ServiceRequestRepository = createServiceRequestRepository();
