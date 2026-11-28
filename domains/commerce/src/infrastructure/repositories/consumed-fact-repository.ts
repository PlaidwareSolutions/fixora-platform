import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type ClaimHold,
  type ClaimHoldChange,
  type ClaimHoldInput,
  type ConsumedFactRepository,
  SERVICE_FACT_KINDS,
  type ServiceFact,
  type ServiceFactKind,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * COMMERCE-ONLY. The records of consumed facts (FIX-COM-004 plan D-9, D-10; migration 0081):
 * `commerce.payout_claim_holds` and `commerce.work_order_service_facts`. Every value is bound; only
 * `commerce.*` tables are named; nothing is logged.
 */

interface HoldRow extends QueryRow {
  readonly claim_id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly placed_event_id: string | null;
  readonly placed_at: Date | null;
  readonly released_event_id: string | null;
  readonly released_at: Date | null;
  readonly version: number;
}

interface FactRow extends QueryRow {
  readonly kind: string;
  readonly subject_id: string;
  readonly work_order_id: string;
  readonly event_id: string;
  readonly occurred_at: Date;
}

const HOLD_COLUMNS =
  'claim_id, work_order_id, service_request_id, placed_event_id, placed_at, released_event_id, released_at, version';
const FACT_COLUMNS = 'kind, subject_id, work_order_id, event_id, occurred_at';

const toHold = (row: HoldRow): ClaimHold =>
  Object.freeze({
    claimId: row.claim_id,
    workOrderId: row.work_order_id,
    serviceRequestId: row.service_request_id,
    placedEventId: row.placed_event_id,
    placedAt: row.placed_at,
    releasedEventId: row.released_event_id,
    releasedAt: row.released_at,
    version: row.version,
  });

const toFact = (row: FactRow): ServiceFact =>
  Object.freeze({
    kind: row.kind as ServiceFactKind,
    subjectId: row.subject_id,
    workOrderId: row.work_order_id,
    eventId: row.event_id,
    occurredAt: row.occurred_at,
  });

function assertHoldInput(input: ClaimHoldInput, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.claimId), operation, 'claimId', 'a lowercase uuid');
  assertThat(isUuid(input.workOrderId), operation, 'workOrderId', 'a lowercase uuid');
  assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
  assertThat(isUuid(input.eventId), operation, 'eventId', 'a lowercase uuid');
  assertThat(isDate(input.at), operation, 'at', 'a valid Date');
}

/** The same claim must name the same work order and request; anything else is for an operator. */
function assertSameClaim(row: HoldRow, input: ClaimHoldInput, operation: string): void {
  if (
    row.work_order_id !== input.workOrderId ||
    row.service_request_id !== input.serviceRequestId
  ) {
    throw new TypeError(`${operation}: a conflicting copy of claim hold ${input.claimId}`);
  }
}

const sameInstant = (a: Date | null, b: Date): boolean => a !== null && a.getTime() === b.getTime();

export function createConsumedFactRepository(): ConsumedFactRepository {
  const lockHold = async (tx: Transaction, claimId: string): Promise<HoldRow | undefined> =>
    (
      await tx.query<HoldRow>(
        `SELECT ${HOLD_COLUMNS} FROM commerce.payout_claim_holds WHERE claim_id = $1 FOR UPDATE`,
        [claimId],
      )
    ).rows[0];

  return Object.freeze<ConsumedFactRepository>({
    async placeClaimHold(tx: Transaction, input): Promise<ClaimHoldChange> {
      const operation = 'placeClaimHold';
      assertTransaction(tx, operation);
      assertHoldInput(input, operation);
      const inserted = await write(
        tx,
        `INSERT INTO commerce.payout_claim_holds
           (claim_id, work_order_id, service_request_id, placed_event_id, placed_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (claim_id) DO NOTHING`,
        [input.claimId, input.workOrderId, input.serviceRequestId, input.eventId, input.at],
      );
      if (inserted.rowCount === 1) return 'PLACED';
      const row = await lockHold(tx, input.claimId);
      if (row === undefined) throw new Error(`${operation}: the claim hold cannot be read`);
      assertSameClaim(row, input, operation);
      if (row.placed_event_id !== null) {
        // the same claim placed again (a redelivery past its marker): equal is nothing to do
        if (!sameInstant(row.placed_at, input.at)) {
          throw new TypeError(`${operation}: a conflicting copy of claim hold ${input.claimId}`);
        }
        return 'ALREADY';
      }
      // the close came first: record the placement; nothing is held (released already)
      await write(
        tx,
        `UPDATE commerce.payout_claim_holds
           SET placed_event_id = $2, placed_at = $3, version = version + 1, updated_at = now()
           WHERE claim_id = $1 AND placed_event_id IS NULL`,
        [input.claimId, input.eventId, input.at],
      );
      return 'PLACED_AFTER_RELEASE';
    },

    async releaseClaimHold(tx: Transaction, input): Promise<ClaimHoldChange> {
      const operation = 'releaseClaimHold';
      assertTransaction(tx, operation);
      assertHoldInput(input, operation);
      const inserted = await write(
        tx,
        `INSERT INTO commerce.payout_claim_holds
           (claim_id, work_order_id, service_request_id, released_event_id, released_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (claim_id) DO NOTHING`,
        [input.claimId, input.workOrderId, input.serviceRequestId, input.eventId, input.at],
      );
      if (inserted.rowCount === 1) return 'RELEASED_UNSEEN';
      const row = await lockHold(tx, input.claimId);
      if (row === undefined) throw new Error(`${operation}: the claim hold cannot be read`);
      assertSameClaim(row, input, operation);
      if (row.released_event_id !== null) {
        if (!sameInstant(row.released_at, input.at)) {
          throw new TypeError(`${operation}: a conflicting copy of claim hold ${input.claimId}`);
        }
        return 'ALREADY';
      }
      // exactly this claim's row, never another claim of the same work order
      await write(
        tx,
        `UPDATE commerce.payout_claim_holds
           SET released_event_id = $2, released_at = $3, version = version + 1, updated_at = now()
           WHERE claim_id = $1 AND released_event_id IS NULL`,
        [input.claimId, input.eventId, input.at],
      );
      return 'RELEASED';
    },

    async openClaimHoldsOf(tx: Transaction, workOrderId) {
      const operation = 'openClaimHoldsOf';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<HoldRow>(
        `SELECT ${HOLD_COLUMNS} FROM commerce.payout_claim_holds
           WHERE work_order_id = $1 AND placed_event_id IS NOT NULL AND released_event_id IS NULL
           ORDER BY placed_at, claim_id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toHold));
    },

    async loadClaimHold(tx: Transaction, claimId) {
      const operation = 'loadClaimHold';
      assertTransaction(tx, operation);
      assertThat(isUuid(claimId), operation, 'claimId', 'a lowercase uuid');
      const row = (
        await tx.query<HoldRow>(
          `SELECT ${HOLD_COLUMNS} FROM commerce.payout_claim_holds WHERE claim_id = $1`,
          [claimId],
        )
      ).rows[0];
      return row === undefined ? undefined : toHold(row);
    },

    async recordServiceFact(tx: Transaction, input) {
      const operation = 'recordServiceFact';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        (SERVICE_FACT_KINDS as readonly unknown[]).includes(input.kind),
        operation,
        'kind',
        'WORK_COMPLETED or CUSTOMER_SIGNED_OFF',
      );
      assertThat(isUuid(input.subjectId), operation, 'subjectId', 'a lowercase uuid');
      assertThat(isUuid(input.workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      assertThat(isUuid(input.eventId), operation, 'eventId', 'a lowercase uuid');
      assertThat(isDate(input.occurredAt), operation, 'occurredAt', 'a valid Date');
      const inserted = await write(
        tx,
        `INSERT INTO commerce.work_order_service_facts
           (kind, subject_id, work_order_id, event_id, occurred_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [input.kind, input.subjectId, input.workOrderId, input.eventId, input.occurredAt],
      );
      if (inserted.rowCount === 1) return 'RECORDED';
      const row = (
        await tx.query<FactRow>(
          `SELECT ${FACT_COLUMNS} FROM commerce.work_order_service_facts
             WHERE (kind = $1 AND subject_id = $2) OR event_id = $3`,
          [input.kind, input.subjectId, input.eventId],
        )
      ).rows;
      const same =
        row.length === 1 &&
        row[0]?.kind === input.kind &&
        row[0].subject_id === input.subjectId &&
        row[0].work_order_id === input.workOrderId &&
        row[0].occurred_at.getTime() === input.occurredAt.getTime();
      if (!same) {
        throw new TypeError(`${operation}: a conflicting copy of ${input.kind} ${input.subjectId}`);
      }
      return 'ALREADY';
    },

    async serviceFactsOf(tx: Transaction, workOrderId) {
      const operation = 'serviceFactsOf';
      assertTransaction(tx, operation);
      assertThat(isUuid(workOrderId), operation, 'workOrderId', 'a lowercase uuid');
      const { rows } = await tx.query<FactRow>(
        `SELECT ${FACT_COLUMNS} FROM commerce.work_order_service_facts
           WHERE work_order_id = $1 ORDER BY occurred_at, kind, subject_id`,
        [workOrderId],
      );
      return Object.freeze(rows.map(toFact));
    },
  });
}

export const consumedFactRepository: ConsumedFactRepository = createConsumedFactRepository();
