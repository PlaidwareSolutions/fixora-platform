import type { QueryRow, Transaction } from '@fixora/platform-database';

import { assertThat, isCode, isDate, isUuid } from '../../domain/value-objects/checks.js';
import {
  type AppointmentState,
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

export interface LiveJob {
  readonly requestId: string;
  readonly state: ServiceRequestState;
  readonly stateChangedAt: Date;
  readonly version: number;
  readonly tradeCode: string;
  readonly assignmentId: string;
  readonly technicianId: string;
  readonly visitState: AppointmentState | null;
}

export interface AttemptWithOutcome {
  readonly serviceRequestId: string;
  readonly outcomeCode: string;
  readonly actorUserId: string | null;
  readonly attemptedAt: Date;
}

export interface OpenAdmission {
  readonly candidateId: string;
  readonly serviceRequestId: string;
  readonly requestState: ServiceRequestState;
}

/**
 * What a job's list query needs to leave out the requests that wait out their backoff (FIX-FUL-004
 * review item 2): so a row that fails forever can never fill a page and starve the rows behind it.
 */
export interface BackoffFilter {
  readonly now: Date;
  readonly baseMs: number;
  readonly maxMs: number;
}

export interface JobRepository {
  /** Sent offers whose expiry has passed, soonest expiry first (the partial index `job_offers_open_expiry_idx`). */
  listDueOffers(
    tx: Transaction,
    input: {
      readonly offered: JobOfferState;
      readonly asOf: Date;
      readonly limit: number;
      readonly backoff: BackoffFilter;
    },
  ): Promise<readonly DueOffer[]>;
  /**
   * Requests in one state, oldest state change first (`service_requests_state_changed_idx`), without the
   * ones that carry a decision with the code `without` when one is given.
   */
  listRequestsInState(
    tx: Transaction,
    input: {
      readonly state: ServiceRequestState;
      readonly without?: string;
      readonly limit: number;
      readonly backoff: BackoffFilter;
    },
  ): Promise<readonly RequestStub[]>;
  /** Requests in any of the states that changed state at or before the cutoff, oldest first. */
  listRequestsStalledSince(
    tx: Transaction,
    input: {
      readonly states: readonly ServiceRequestState[];
      readonly cutoff: Date;
      readonly limit: number;
      readonly backoff: BackoffFilter;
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
      readonly backoff: BackoffFilter;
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
   * Requests whose ACTIVE assignment is to a technician for whom a decision with the code was recorded
   * at or after that assignment was made (decision D-9, review item 1): the flag follows the assignment,
   * so only a reassignment clears it and no later decision row hides it.
   */
  listAssignedRequestsFlagged(
    tx: Transaction,
    input: {
      readonly states: readonly ServiceRequestState[];
      readonly decisionCode: string;
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /**
   * The jobs whose times are over: a live assignment, no open visit on it (none outside
   * `closedVisitStates`), and the last of the homeowner's times ended at or before `now`. It starts from
   * the live assignments, so it does not read the requests that are long over, and a request without an
   * assignment is never in it.
   */
  listWithTimesPassed(
    tx: Transaction,
    input: {
      readonly assignedStates: readonly ServiceRequestState[];
      readonly closedVisitStates: readonly AppointmentState[];
      readonly now: Date;
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /**
   * The same of one request, whoever reads it. One in `waitingStates` waits for a person and has no
   * assignment: only its times count. The time rule is one piece of SQL for both (`TIMES_OVER`).
   */
  hasTimesPassed(
    tx: Transaction,
    input: {
      readonly requestId: string;
      readonly assignedStates: readonly ServiceRequestState[];
      readonly waitingStates: readonly ServiceRequestState[];
      readonly closedVisitStates: readonly AppointmentState[];
      readonly now: Date;
    },
  ): Promise<boolean>;
  /**
   * Requests in the given states with a decision carrying the code: the write-once marker of a request a
   * job failed past its limit on and could not send to a person (review item 3).
   */
  listRequestsWithDecision(
    tx: Transaction,
    input: {
      readonly states: readonly ServiceRequestState[];
      readonly decisionCode: string;
      readonly limit: number;
    },
  ): Promise<readonly RequestStub[]>;
  /**
   * G-FUL-002-1: every live assignment of a request in the given states with its open visit (the newest
   * that is in none of `withoutVisitStates`), the oldest request state change first.
   */
  listLiveJobs(
    tx: Transaction,
    input: {
      readonly states: readonly ServiceRequestState[];
      readonly withoutVisitStates: readonly AppointmentState[];
      readonly limit: number;
    },
  ): Promise<readonly LiveJob[]>;
  /** G-FUL-002-1: the attempt rows with one of these outcome codes, newest first. */
  listAttemptsWithOutcome(
    tx: Transaction,
    input: { readonly outcomeCodes: readonly string[]; readonly limit: number },
  ): Promise<readonly AttemptWithOutcome[]>;
  /** Deletes up to `limit` stored operation keys recorded at or before `cutoff`; returns how many. */
  expireOperations(tx: Transaction, cutoff: Date, limit: number): Promise<number>;
  /** The oldest stored operation key at or before `cutoff` that is still held, or `null`. */
  oldestOverdueOperation(tx: Transaction, cutoff: Date): Promise<Date | null>;
}

/**
 * THE time rule, for a request `r` and the instant `$1`: the last of the homeowner's times has ended. A
 * time that has not ended counts, also when no visit fits into what is left of it. Without any time the
 * maximum is null, and the request is not over. The staff list and every read of one request use it.
 */
const TIMES_OVER = `(SELECT max(w.ends_at) FROM fulfillment.request_availability_windows w
                WHERE w.service_request_id = r.id) <= $1`;

/** An assignment `a` that holds now, without an open visit (one in none of the states `$2`). */
const LIVE_WITHOUT_VISIT = `a.ended_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM fulfillment.appointments p
                           WHERE p.assignment_id = a.id AND NOT p.state = ANY($2::text[]))`;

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

/**
 * A request is left out while it waits out its backoff (its latest attempt is a `JOB_ERROR_*` made less
 * than `min(max, base x 2^(consecutive errors - 1))` ago). `$n` is `now`, `$n+1` the base and `$n+2` the
 * cap, in milliseconds. `id` is the request id column of the outer query, always with its table alias:
 * a bare name would be the inner table's own column, and the row with the highest attempt number of the
 * whole table would then answer for every request.
 */
const backoffClause = (id: string, n: number): string => `
  AND NOT EXISTS (
    SELECT 1 FROM fulfillment.dispatch_attempts l
    WHERE l.service_request_id = ${id}
      AND l.attempt_number = (SELECT max(m.attempt_number) FROM fulfillment.dispatch_attempts m
                              WHERE m.service_request_id = ${id})
      AND l.outcome_code LIKE 'JOB\\_ERROR\\_%'
      AND l.attempted_at + (least($${String(n + 2)}::double precision,
            $${String(n + 1)}::double precision * power(2, least(30, greatest(0, (
              SELECT count(*) FROM fulfillment.dispatch_attempts e
              WHERE e.service_request_id = ${id}
                AND e.attempt_number > coalesce((SELECT max(o.attempt_number)
                      FROM fulfillment.dispatch_attempts o
                      WHERE o.service_request_id = ${id}
                        AND o.outcome_code NOT LIKE 'JOB\\_ERROR\\_%'), 0)) - 1))))
          * interval '1 millisecond') > $${String(n)}::timestamptz)`;

const backoffParams = (b: BackoffFilter): [Date, number, number] => [b.now, b.baseMs, b.maxMs];

const assertBackoff = (b: BackoffFilter, operation: string): void => {
  assertThat(isDate(b.now), operation, 'backoff.now', 'a valid Date');
  assertThat(
    Number.isFinite(b.baseMs) && b.baseMs >= 0 && Number.isFinite(b.maxMs) && b.maxMs >= 0,
    operation,
    'backoff',
    'non-negative numbers',
  );
};

export function createJobRepository(): JobRepository {
  return Object.freeze<JobRepository>({
    async listDueOffers(tx, input) {
      const operation = 'listDueOffers';
      assertTransaction(tx, operation);
      assertThat(isDate(input.asOf), operation, 'asOf', 'a valid Date');
      const limit = assertLimit(input.limit, operation);
      assertBackoff(input.backoff, operation);
      const { rows } = await tx.query<
        QueryRow & {
          readonly id: string;
          readonly service_request_id: string;
          readonly technician_id: string;
          readonly expires_at: Date;
        }
      >(
        `SELECT due.id, due.service_request_id, due.technician_id, due.expires_at FROM fulfillment.job_offers due
         WHERE due.state = $1 AND due.expires_at <= $2 ${backoffClause('due.service_request_id', 4)}
         ORDER BY due.expires_at, due.id LIMIT $3`,
        [input.offered, input.asOf, limit, ...backoffParams(input.backoff)],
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
      if (input.without !== undefined) {
        assertThat(isCode(input.without), operation, 'without', 'a decision code');
      }
      const limit = assertLimit(input.limit, operation);
      assertBackoff(input.backoff, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at FROM fulfillment.service_requests r
         WHERE r.state = $1 ${backoffClause('r.id', 3)}
           AND NOT EXISTS (SELECT 1 FROM fulfillment.fulfillment_decisions t
                           WHERE t.service_request_id = r.id AND t.decision_code = $6)
         ORDER BY r.state_changed_at, r.id LIMIT $2`,
        [input.state, limit, ...backoffParams(input.backoff), input.without ?? null],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listRequestsStalledSince(tx, input) {
      const operation = 'listRequestsStalledSince';
      assertTransaction(tx, operation);
      assertStates(input.states, operation);
      assertThat(isDate(input.cutoff), operation, 'cutoff', 'a valid Date');
      const limit = assertLimit(input.limit, operation);
      assertBackoff(input.backoff, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at FROM fulfillment.service_requests r
         WHERE r.state = ANY($1::text[]) AND r.state_changed_at <= $2 ${backoffClause('r.id', 4)}
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [[...input.states], input.cutoff, limit, ...backoffParams(input.backoff)],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listOfferingWithoutLiveOffer(tx, input) {
      const operation = 'listOfferingWithoutLiveOffer';
      assertTransaction(tx, operation);
      assertStates([input.offering], operation);
      assertThat(input.live.length > 0, operation, 'live', 'a non-empty list of offer states');
      const limit = assertLimit(input.limit, operation);
      assertBackoff(input.backoff, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at FROM fulfillment.service_requests r
         WHERE r.state = $1 AND NOT EXISTS (
           SELECT 1 FROM fulfillment.job_offers o
           WHERE o.service_request_id = r.id AND o.state = ANY($2::text[]))
           ${backoffClause('r.id', 4)}
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [input.offering, [...input.live], limit, ...backoffParams(input.backoff)],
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

    async listAssignedRequestsFlagged(tx, input) {
      const operation = 'listAssignedRequestsFlagged';
      assertTransaction(tx, operation);
      assertStates(input.states, operation);
      assertThat(isCode(input.decisionCode), operation, 'decisionCode', 'an upper-case code');
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at
         FROM fulfillment.service_requests r
         JOIN fulfillment.assignments a ON a.service_request_id = r.id AND a.ended_at IS NULL
         WHERE r.state = ANY($1::text[])
           AND EXISTS (SELECT 1 FROM fulfillment.fulfillment_decisions d
                       WHERE d.service_request_id = r.id AND d.decision_code = $2
                         AND d.technician_id = a.technician_id AND d.evaluated_at >= a.assigned_at)
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [[...input.states], input.decisionCode, limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listWithTimesPassed(tx, input) {
      const operation = 'listWithTimesPassed';
      assertTransaction(tx, operation);
      assertStates(input.assignedStates, operation);
      assertThat(isDate(input.now), operation, 'now', 'a valid Date');
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at
         FROM fulfillment.assignments a
         JOIN fulfillment.service_requests r ON r.id = a.service_request_id
         WHERE ${LIVE_WITHOUT_VISIT} AND r.state = ANY($3::text[]) AND ${TIMES_OVER}
         ORDER BY r.state_changed_at, r.id LIMIT $4`,
        [input.now, [...input.closedVisitStates], [...input.assignedStates], limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async hasTimesPassed(tx, input) {
      const operation = 'hasTimesPassed';
      assertTransaction(tx, operation);
      assertStates([...input.assignedStates, ...input.waitingStates], operation);
      assertThat(isDate(input.now), operation, 'now', 'a valid Date');
      assertThat(isUuid(input.requestId), operation, 'requestId', 'a lowercase uuid');
      const { rows } = await tx.query(
        `SELECT 1 FROM fulfillment.service_requests r
         WHERE r.id = $5 AND ${TIMES_OVER}
           AND (r.state = ANY($4::text[])
                OR r.state = ANY($3::text[])
                   AND EXISTS (SELECT 1 FROM fulfillment.assignments a
                               WHERE a.service_request_id = r.id AND ${LIVE_WITHOUT_VISIT}))`,
        [
          input.now,
          [...input.closedVisitStates],
          [...input.assignedStates],
          [...input.waitingStates],
          input.requestId,
        ],
      );
      return rows.length > 0;
    },

    async listRequestsWithDecision(tx, input) {
      const operation = 'listRequestsWithDecision';
      assertTransaction(tx, operation);
      assertStates(input.states, operation);
      assertThat(isCode(input.decisionCode), operation, 'decisionCode', 'an upper-case code');
      const limit = assertLimit(input.limit, operation);
      const { rows } = await tx.query<RequestStubRow>(
        `SELECT r.id, r.state, r.state_changed_at FROM fulfillment.service_requests r
         WHERE r.state = ANY($1::text[])
           AND EXISTS (SELECT 1 FROM fulfillment.fulfillment_decisions d
                       WHERE d.service_request_id = r.id AND d.decision_code = $2)
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [[...input.states], input.decisionCode, limit],
      );
      return Object.freeze(rows.map(toStub));
    },

    async listLiveJobs(tx, input) {
      const operation = 'listLiveJobs';
      assertTransaction(tx, operation);
      assertStates(input.states, operation);
      const { rows } = await tx.query<
        QueryRow & {
          readonly id: string;
          readonly state: ServiceRequestState;
          readonly state_changed_at: Date;
          readonly version: number;
          readonly trade_code: string;
          readonly assignment_id: string;
          readonly technician_id: string;
          readonly visit_state: AppointmentState | null;
        }
      >(
        `SELECT r.id, r.state, r.state_changed_at, r.version, r.trade_code,
                a.id AS assignment_id, a.technician_id, v.state AS visit_state
         FROM fulfillment.service_requests r
         JOIN fulfillment.assignments a ON a.service_request_id = r.id AND a.ended_at IS NULL
         LEFT JOIN LATERAL (
           SELECT p.state FROM fulfillment.appointments p
           WHERE p.assignment_id = a.id AND NOT p.state = ANY($2::text[])
           ORDER BY p.created_at DESC, p.id DESC LIMIT 1) v ON true
         WHERE r.state = ANY($1::text[])
         ORDER BY r.state_changed_at, r.id LIMIT $3`,
        [[...input.states], [...input.withoutVisitStates], assertLimit(input.limit, operation)],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            requestId: row.id,
            state: row.state,
            stateChangedAt: row.state_changed_at,
            version: row.version,
            tradeCode: row.trade_code,
            assignmentId: row.assignment_id,
            technicianId: row.technician_id,
            visitState: row.visit_state,
          }),
        ),
      );
    },

    async listAttemptsWithOutcome(tx, input) {
      const operation = 'listAttemptsWithOutcome';
      assertTransaction(tx, operation);
      assertThat(
        input.outcomeCodes.length > 0 && input.outcomeCodes.every(isCode),
        operation,
        'outcomeCodes',
        'upper-case codes',
      );
      const { rows } = await tx.query<
        QueryRow & {
          readonly service_request_id: string;
          readonly outcome_code: string;
          readonly actor_user_id: string | null;
          readonly attempted_at: Date;
        }
      >(
        `SELECT service_request_id, outcome_code, actor_user_id, attempted_at
         FROM fulfillment.dispatch_attempts WHERE outcome_code = ANY($1::text[])
         ORDER BY attempted_at DESC, id LIMIT $2`,
        [[...input.outcomeCodes], assertLimit(input.limit, operation)],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            serviceRequestId: row.service_request_id,
            outcomeCode: row.outcome_code,
            actorUserId: row.actor_user_id,
            attemptedAt: row.attempted_at,
          }),
        ),
      );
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
