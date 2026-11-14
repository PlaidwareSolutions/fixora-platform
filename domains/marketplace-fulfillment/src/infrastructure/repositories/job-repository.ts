import type { QueryRow, Transaction } from '@fixora/platform-database';

import { assertThat, isCode, isDate, isUuid } from '../../domain/value-objects/checks.js';
import {
  type JobOfferState,
  type ServiceRequestState,
  isServiceRequestState,
} from '../../domain/value-objects/vocabulary.js';
import { assertLimit, assertTransaction, write } from './sql.js';

/**
 * The reads and the one delete of the time-driven jobs, the consumers and the retention class of
 * FIX-FUL-004 (plan decisions D-8, D-10, D-12, D-16). Domain-private, `fulfillment` schema only, every
 * value bound, every state a bind value (no state literal is written outside the state machines), every
 * list bounded and in a stable order. It writes nothing but the expiry of stored operation keys; the
 * commands and the consumers write through the other repositories.
 */

export interface DueOffer {
  readonly id: string;
  readonly serviceRequestId: string;
  readonly technicianId: string;
  readonly expiresAt: Date;
}

export interface RequestStub {
  readonly id: string;
  readonly state: ServiceRequestState;
  readonly stateChangedAt: Date;
}

export interface OpenAdmission {
  readonly candidateId: string;
  readonly serviceRequestId: string;
  readonly requestState: ServiceRequestState;
}

export interface JobRepository {
  /** Sent offers whose expiry has passed, soonest expiry first (the partial index `job_offers_open_expiry_idx`). */
  listDueOffers(
    tx: Transaction,
    input: {
      readonly offered: JobOfferState;
      readonly asOf: Date;
      readonly limit: number;
    },
  ): Promise<readonly DueOffer[]>;
  /** Requests in one state, oldest state change first (`service_requests_state_changed_idx`). */
  listRequestsInState(
    tx: Transaction,
    input: { readonly state: ServiceRequestState; readonly limit: number },
  ): Promise<readonly RequestStub[]>;
  /** Requests in any of the states that changed state at or before the cutoff, oldest first. */
  listRequestsStalledSince(
    tx: Transaction,
    input: {
      readonly states: readonly ServiceRequestState[];
      readonly cutoff: Date;
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /**
   * Requests in `offering` with no offer in any of the `live` states: the next serial offer is due
   * (`DispatchRetry`). An expired offer the expiry job has not closed yet is still live here, so the
   * expiry always runs first.
   */
  listOfferingWithoutLiveOffer(
    tx: Transaction,
    input: {
      readonly offering: ServiceRequestState;
      readonly live: readonly JobOfferState[];
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /** The technician's current admissions on requests in the given states (`match_candidates_technician_idx`). */
  listOpenAdmissionsOfTechnician(
    tx: Transaction,
    input: {
      readonly technicianId: string;
      readonly states: readonly ServiceRequestState[];
      readonly limit: number;
    },
  ): Promise<readonly OpenAdmission[]>;
  /** Requests in the given states whose ACTIVE assignment is the technician's. */
  listAssignedRequestsOfTechnician(
    tx: Transaction,
    input: {
      readonly technicianId: string;
      readonly states: readonly ServiceRequestState[];
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /** Requests of a diagnostic case in the given states (`service_requests_diagnostic_case_idx`). */
  listRequestsOfCase(
    tx: Transaction,
    input: {
      readonly diagnosticCaseId: string;
      readonly states: readonly ServiceRequestState[];
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /**
   * Requests in the given states whose LATEST decision carries the code: the assigned-technician
   * exception of decision D-9, which the dispatch exception list shows.
   */
  listRequestsWithLatestDecision(
    tx: Transaction,
    input: {
      readonly states: readonly ServiceRequestState[];
      readonly decisionCode: string;
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /** Deletes up to `limit` stored operation keys recorded at or before `cutoff`; returns how many. */
  expireOperations(tx: Transaction, cutoff: Date, limit: number): Promise<number>;
  /** The oldest stored operation key at or before `cutoff` that is still held, or `null`. */
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}

interface RequestStubRow extends QueryRow {
  readonly id: string;
  readonly state: ServiceRequestState;
  readonly state_changed_at: Date;
}
const toStub = (row: RequestStubRow): RequestStub => {
  assertThat(isServiceRequestState(row.state), 'jobRepository', 'state', 'a known state');
  return Object.freeze({
    id: row.id,
    state: row.state,
    stateChangedAt: row.state_changed_at,
  });
};

const assertStates = (states: readonly string[], operation: string): void => {
  assertThat(
    Array.isArray(states) && states.length > 0 && states.every(isServiceRequestState),
    operation,
    'states',
    'a non-empty list of request states',
  );
};

export function createJobRepository(): JobRepository {
  return Object.freeze<JobRepository>({
    async listDueOffers(tx, input) {
      const operation = 'listDueOffers';
      assertTransaction(tx, operation);
      assertThat(isDate(input.asOf), operation, 'asOf', 'a valid Date');
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<
        QueryRow & {
          readonly id: string;
          readonly service_request_id: string;
          readonly technician_id: string;
          readonly expires_at: Date;
        }
      >(
        `SELECT id, service_request_id, technician_id, expires_at FROM fulfillment.job_offers
         WHERE state = $1 AND expires_at <= $2
         ORDER BY expires_at, id LIMIT $3`,
        [input.offered, input.asOf, limit],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            id: row.id,
            serviceRequestId: row.service_request_id,
            technicianId: row.technician_id,
            expiresAt: row.expires_at,
          }),
        ),
      );
    },

    async listRequestsInState(tx, input) {
      const operation = 'listRequestsInState';
      assertTransaction(tx, operation);
      assertStates([input.state], operation);
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT id, state, state_changed_at FROM fulfillment.service_requests
         WHERE state = $1 ORDER BY state_changed_at, id LIMIT $2`,
        [input.state, limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listRequestsStalledSince(tx, input) {
      const operation = 'listRequestsStalledSince';
      assertTransaction(tx, operation);
      assertStates(input.states, operation);
      assertThat(isDate(input.cutoff), operation, 'cutoff', 'a valid Date');
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT id, state, state_changed_at FROM fulfillment.service_requests
         WHERE state = ANY($1::text[]) AND state_changed_at <= $2
         ORDER BY state_changed_at, id LIMIT $3`,
        [[...input.states], input.cutoff, limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listOfferingWithoutLiveOffer(tx, input) {
      const operation = 'listOfferingWithoutLiveOffer';
      assertTransaction(tx, operation);
      assertStates([input.offering], operation);
      assertThat(input.live.length > 0, operation, 'live', 'a non-empty list of offer states');
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at FROM fulfillment.service_requests r
         WHERE r.state = $1 AND NOT EXISTS (
           SELECT 1 FROM fulfillment.job_offers o
           WHERE o.service_request_id = r.id AND o.state = ANY($2::text[]))
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [input.offering, [...input.live], limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listOpenAdmissionsOfTechnician(tx, input) {
      const operation = 'listOpenAdmissionsOfTechnician';
      assertTransaction(tx, operation);
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      assertStates(input.states, operation);
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<
        QueryRow & {
          readonly id: string;
          readonly service_request_id: string;
          readonly state: ServiceRequestState;
        }
      >(
        `SELECT c.id, c.service_request_id, r.state
         FROM fulfillment.match_candidates c
         JOIN fulfillment.service_requests r ON r.id = c.service_request_id
         WHERE c.technician_id = $1 AND c.withdrawn_at IS NULL AND r.state = ANY($2::text[])
         ORDER BY c.service_request_id, c.id LIMIT $3`,
        [input.technicianId, [...input.states], limit],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            candidateId: row.id,
            serviceRequestId: row.service_request_id,
            requestState: row.state,
          }),
        ),
      );
    },

    async listAssignedRequestsOfTechnician(tx, input) {
      const operation = 'listAssignedRequestsOfTechnician';
      assertTransaction(tx, operation);
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      assertStates(input.states, operation);
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at
         FROM fulfillment.assignments a
         JOIN fulfillment.service_requests r ON r.id = a.service_request_id
         WHERE a.technician_id = $1 AND a.ended_at IS NULL AND r.state = ANY($2::text[])
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [input.technicianId, [...input.states], limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listRequestsOfCase(tx, input) {
      const operation = 'listRequestsOfCase';
      assertTransaction(tx, operation);
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertStates(input.states, operation);
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT id, state, state_changed_at FROM fulfillment.service_requests
         WHERE diagnostic_case_id = $1 AND state = ANY($2::text[])
         ORDER BY state_changed_at, id LIMIT $3`,
        [input.diagnosticCaseId, [...input.states], limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listRequestsWithLatestDecision(tx, input) {
      const operation = 'listRequestsWithLatestDecision';
      assertTransaction(tx, operation);
      assertStates(input.states, operation);
      assertThat(isCode(input.decisionCode), operation, 'decisionCode', 'an upper-case code');
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at FROM fulfillment.service_requests r
         WHERE r.state = ANY($1::text[])
           AND (SELECT d.decision_code FROM fulfillment.fulfillment_decisions d
                WHERE d.service_request_id = r.id
                ORDER BY d.evaluated_at DESC, d.created_at DESC, d.id DESC LIMIT 1) = $2
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [[...input.states], input.decisionCode, limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async expireOperations(tx, cutoff, limit) {
      const operation = 'expireOperations';
      assertTransaction(tx, operation);
      assertThat(isDate(cutoff), operation, 'cutoff', 'a valid Date');
      assertThat(
        typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1,
        operation,
        'limit',
        'a positive integer',
      );
      const result = await write(
        tx,
        `DELETE FROM fulfillment.aggregate_operations
         WHERE (aggregate_type, aggregate_id, operation_id) IN (
           SELECT aggregate_type, aggregate_id, operation_id FROM fulfillment.aggregate_operations
           WHERE recorded_at <= $1 ORDER BY recorded_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,
        [cutoff, limit],
      );
      return result.rowCount;
    },

    async oldestOverdueOperation(tx, cutoff) {
      const operation = 'oldestOverdueOperation';
      assertTransaction(tx, operation);
      assertThat(isDate(cutoff), operation, 'cutoff', 'a valid Date');
      const { rows } = await tx.query<QueryRow & { readonly oldest: Date | null }>(
        `SELECT min(recorded_at) AS oldest FROM fulfillment.aggregate_operations
         WHERE recorded_at <= $1`,
        [cutoff],
      );
      return rows[0]?.oldest ?? null;
    },
  });
}

export const jobRepository: JobRepository = createJobRepository();
