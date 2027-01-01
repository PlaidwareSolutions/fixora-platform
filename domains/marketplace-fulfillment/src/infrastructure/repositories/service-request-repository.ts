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
  type AssignmentEndReason,
  type JobOfferState,
  type ServiceRequestState,
  isServiceRequestState,
} from '../../domain/value-objects/vocabulary.js';
import { SERVICE_REQUEST_MACHINE } from '../../domain/state-machines/transitions.js';
import { assertLimit, assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The ServiceRequest repository (FIX-FUL-001 decisions D-1, D-2, D-16), saved by compare-and-set. It
 * writes the state it is given: which moves are legal is FIX-FUL-003's.
 */

const COLUMNS = `id, state, state_changed_at, requested_at, requester_user_id, property_id,
  diagnostic_case_id, trade_code, service_region_id, postal_code, geography_scope, version, created_at,
  updated_at`;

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
  readonly geography_scope: Readonly<Record<string, unknown>> | null;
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
    geographyScope: row.geography_scope,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

/** manual dispatch, offering, and the two offer states that can be live (a created or a sent offer). */
const DISPATCH_STATES: readonly [
  ServiceRequestState,
  ServiceRequestState,
  JobOfferState,
  JobOfferState,
] = ['MANUAL_DISPATCH', 'OFFERING', 'CREATED', 'OFFERED'];

/** A request whose work is completed stays ASSIGNED or SCHEDULED: how its assignment ended tells it. */
const WORK_COMPLETED: AssignmentEndReason = 'WORK_COMPLETED';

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
      const scope = input.geographyScope ?? null;
      assertThat(
        scope === null || isRecord(scope),
        operation,
        'geographyScope',
        'an object (the policy subject path) or null',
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
            service_region_id, postal_code, geography_scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`,
        [
          id,
          input.requestedAt,
          input.requesterUserId,
          input.propertyId,
          input.diagnosticCaseId,
          input.tradeCode,
          regionId,
          postalCode,
          scope === null ? null : JSON.stringify(scope),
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

    async loadServiceRequests(tx: Transaction, ids) {
      const operation = 'loadServiceRequests';
      assertTransaction(tx, operation);
      assertThat(Array.isArray(ids) && ids.every(isUuid), operation, 'ids', 'an array of uuids');
      if (ids.length === 0) return new Map();
      const { rows } = await tx.query<ServiceRequestRow>(
        `SELECT ${COLUMNS} FROM fulfillment.service_requests WHERE id = ANY($1::uuid[])`,
        [[...ids]],
      );
      return new Map(rows.map((row) => [row.id, toServiceRequest(row)]));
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

    async listServiceRequestsForCase(
      tx: Transaction,
      diagnosticCaseId,
      propertyId,
      requesterUserId,
      limit,
    ) {
      const operation = 'listServiceRequestsForCase';
      assertTransaction(tx, operation);
      assertThat(isUuid(diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(isUuid(propertyId), operation, 'propertyId', 'a lowercase uuid');
      assertThat(isUuid(requesterUserId), operation, 'requesterUserId', 'a lowercase uuid');
      const bounded = assertLimit(limit, operation);
      const { rows } = await tx.query<ServiceRequestRow>(
        `SELECT ${COLUMNS} FROM fulfillment.service_requests
         WHERE diagnostic_case_id = $1 AND property_id = $2 AND requester_user_id = $3
         ORDER BY requested_at DESC, id LIMIT $4`,
        [diagnosticCaseId, propertyId, requesterUserId, bounded],
      );
      return Object.freeze(rows.map(toServiceRequest));
    },

    async lockCaseBookings(tx: Transaction, diagnosticCaseId) {
      const operation = 'lockCaseBookings';
      assertTransaction(tx, operation);
      assertThat(isUuid(diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      // held to the end of the transaction; the key names the bookings of a case, no other lock family
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('fulfillment.case-bookings:' || $1::text, 0))",
        [diagnosticCaseId],
      );
    },

    async listOpenRequestIdsForCase(tx: Transaction, diagnosticCaseId, requesterUserId) {
      const operation = 'listOpenRequestIdsForCase';
      assertTransaction(tx, operation);
      assertThat(isUuid(diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(isUuid(requesterUserId), operation, 'requesterUserId', 'a lowercase uuid');
      const { rows } = await tx.query<{ readonly id: string } & QueryRow>(
        `SELECT r.id FROM fulfillment.service_requests r
         WHERE r.diagnostic_case_id = $1 AND r.requester_user_id = $2
           AND r.state <> ALL ($3::text[])
           AND NOT EXISTS (
             SELECT 1 FROM fulfillment.assignments a
             WHERE a.service_request_id = r.id AND a.end_reason = $4)
         ORDER BY r.requested_at DESC, r.id`,
        [diagnosticCaseId, requesterUserId, SERVICE_REQUEST_MACHINE.terminal, WORK_COMPLETED],
      );
      return Object.freeze(rows.map((row) => row.id));
    },

    async listServiceRequestsNeedingDispatch(tx: Transaction, now, limit) {
      const operation = 'listServiceRequestsNeedingDispatch';
      assertTransaction(tx, operation);
      assertThat(isDate(now), operation, 'now', 'a valid Date');
      const bounded = assertLimit(limit, operation);
      const { rows } = await tx.query<ServiceRequestRow>(
        `SELECT ${COLUMNS} FROM fulfillment.service_requests r
         WHERE r.state = $3
            OR (r.state = $4 AND NOT EXISTS (
                 SELECT 1 FROM fulfillment.job_offers o
                 WHERE o.service_request_id = r.id
                   AND (o.state = $5 OR (o.state = $6 AND o.expires_at > $1))))
         ORDER BY r.state_changed_at, r.id LIMIT $2`,
        // the states are bind values, so no state literal is written outside the state machines
        [now, bounded, ...DISPATCH_STATES],
      );
      return Object.freeze(rows.map(toServiceRequest));
    },
  });
}

export const serviceRequestRepository: ServiceRequestRepository = createServiceRequestRepository();
