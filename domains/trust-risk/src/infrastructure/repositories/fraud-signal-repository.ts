import type { QueryRow, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type FraudSignal,
  type PaymentFact,
  isFraudSignalKind,
  isPaymentFactKind,
  newPaymentFact,
  PAYMENT_FACT_EVENT_TYPES,
  SIGNAL_SOURCE_FACT_KIND,
} from '../../domain/aggregates/fraud-signal.js';
import type {
  FraudSignalRepository,
  NewFraudSignal,
  RecordedFraudSignal,
  RecordedPaymentFact,
} from '../../domain/aggregates/fraud-signal-repository.js';
import {
  type RiskRepositoryOptions,
  actorColumns,
  assertDate,
  assertTransaction,
  assertUuid,
  rejectedWrite,
  systemActorsOf,
  write,
} from './sql.js';

/**
 * The FraudSignal repository (FIX-RISK-011 decisions D-1, D-3, D-4) over `risk.payment_facts` and
 * `risk.fraud_signals`. See `FraudSignalRepository`. Every statement binds its values and names the
 * table schema-qualified; nothing here updates or deletes a row, logs, or reads another schema.
 */

interface FactRow extends QueryRow {
  readonly kind: string;
  readonly work_order_id: string;
  readonly payment_id: string;
  readonly source_event_id: string;
  readonly occurred_at: Date;
}

interface SignalRow extends QueryRow {
  readonly id: string;
  readonly kind: string;
  readonly work_order_id: string;
  readonly payment_id: string;
  readonly source_event_id: string;
  readonly detected_at: Date;
  readonly created_by_actor_type: string;
  readonly created_by_actor_id: string;
}

const FACT_COLUMNS = 'kind, work_order_id, payment_id, source_event_id, occurred_at';
const SIGNAL_COLUMNS =
  'id, kind, work_order_id, payment_id, source_event_id, detected_at, created_by_actor_type, created_by_actor_id';

/**
 * D-4: the per-work-order transaction advisory lock, released at commit or rollback. The key is a
 * hash of a fixed prefix and the work order id, so it is shared by the three consumers and by no
 * other lock of the platform.
 */
export const LOCK_WORK_ORDER_SQL =
  "SELECT pg_advisory_xact_lock(hashtextextended('risk.fraud-signals:' || $1::text, 0))";
export const INSERT_FACT_SQL = `INSERT INTO risk.payment_facts (kind, work_order_id, payment_id, source_event_id, source_event_type, occurred_at, recorded_by_actor_type, recorded_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (source_event_id) DO NOTHING RETURNING ${FACT_COLUMNS}`;
export const SELECT_FACT_BY_EVENT_SQL = `SELECT ${FACT_COLUMNS} FROM risk.payment_facts WHERE source_event_id = $1`;
export const SELECT_FACTS_BY_WORK_ORDER_SQL = `SELECT ${FACT_COLUMNS} FROM risk.payment_facts WHERE work_order_id = $1 ORDER BY occurred_at, source_event_id`;
export const INSERT_SIGNAL_SQL = `INSERT INTO risk.fraud_signals (kind, work_order_id, payment_id, source_event_id, source_fact_kind, detected_at, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (kind, source_event_id) DO NOTHING RETURNING ${SIGNAL_COLUMNS}`;
export const SELECT_SIGNAL_SQL = `SELECT ${SIGNAL_COLUMNS} FROM risk.fraud_signals WHERE kind = $1 AND source_event_id = $2`;
export const SELECT_SIGNALS_BY_WORK_ORDER_SQL = `SELECT ${SIGNAL_COLUMNS} FROM risk.fraud_signals WHERE work_order_id = $1 ORDER BY detected_at DESC, id DESC LIMIT $2`;

/** The constraint a source event reused for another fact is reported under. */
export const PAYMENT_FACT_SOURCE_EVENT_CONSTRAINT = 'payment_facts_source_event_id_key';

function toFact(row: FactRow): PaymentFact {
  if (!isPaymentFactKind(row.kind)) {
    throw new Error('a risk.payment_facts row holds a kind outside its set');
  }
  return Object.freeze({
    kind: row.kind,
    workOrderId: row.work_order_id,
    paymentId: row.payment_id,
    sourceEventId: row.source_event_id,
    occurredAt: row.occurred_at,
  });
}

function toSignal(row: SignalRow): FraudSignal {
  if (!isFraudSignalKind(row.kind) || row.created_by_actor_type !== 'system') {
    throw new Error('a risk.fraud_signals row holds a kind or actor outside its set');
  }
  return Object.freeze({
    id: row.id,
    kind: row.kind,
    workOrderId: row.work_order_id,
    paymentId: row.payment_id,
    sourceEventId: row.source_event_id,
    detectedAt: row.detected_at,
    createdBy: Object.freeze({ type: 'system' as const, id: row.created_by_actor_id }),
  });
}

function sameFact(a: PaymentFact, b: PaymentFact): boolean {
  return (
    a.kind === b.kind &&
    a.workOrderId === b.workOrderId &&
    a.paymentId === b.paymentId &&
    a.sourceEventId === b.sourceEventId
  );
}

export function createFraudSignalRepository(
  options?: RiskRepositoryOptions,
): FraudSignalRepository {
  const registry = systemActorsOf(options);
  const repository: FraudSignalRepository = {
    async lockWorkOrder(tx: Transaction, workOrderId: string): Promise<void> {
      const operation = 'lockWorkOrder';
      assertTransaction(tx, operation);
      await tx.query(LOCK_WORK_ORDER_SQL, [assertUuid(workOrderId, operation, 'workOrderId')]);
    },

    async recordFact(tx, input): Promise<RecordedPaymentFact> {
      const operation = 'recordFact';
      assertTransaction(tx, operation);
      // the same checks as the factory, at the write boundary
      const checked = newPaymentFact(isRecord(input) ? input : {});
      const [actorType, actorId] = actorColumns(
        checked.recordedBy,
        operation,
        'recordedBy',
        registry,
      );
      const inserted = (
        await write<FactRow>(tx, INSERT_FACT_SQL, [
          checked.kind,
          checked.workOrderId,
          checked.paymentId,
          checked.sourceEventId,
          PAYMENT_FACT_EVENT_TYPES[checked.kind],
          checked.occurredAt,
          actorType,
          actorId,
        ])
      ).rows[0];
      if (inserted !== undefined) return Object.freeze({ fact: toFact(inserted), recorded: true });
      const stored = (await tx.query<FactRow>(SELECT_FACT_BY_EVENT_SQL, [checked.sourceEventId]))
        .rows[0];
      if (stored === undefined) {
        throw new Error(`${operation}: the fact conflicted with a key that no read finds`);
      }
      const fact = toFact(stored);
      // an event id names one fact: the same id with another content is refused, never merged
      if (!sameFact(fact, checked)) throw rejectedWrite(PAYMENT_FACT_SOURCE_EVENT_CONSTRAINT);
      return Object.freeze({ fact, recorded: false });
    },

    async factsOfWorkOrder(tx, workOrderId): Promise<readonly PaymentFact[]> {
      const operation = 'factsOfWorkOrder';
      assertTransaction(tx, operation);
      const rows = (
        await tx.query<FactRow>(SELECT_FACTS_BY_WORK_ORDER_SQL, [
          assertUuid(workOrderId, operation, 'workOrderId'),
        ])
      ).rows;
      return Object.freeze(rows.map(toFact));
    },

    async recordSignal(tx, input: NewFraudSignal): Promise<RecordedFraudSignal> {
      const operation = 'recordSignal';
      assertTransaction(tx, operation);
      if (!isRecord(input) || !isFraudSignalKind(input.kind) || !isRecord(input.source)) {
        throw new TypeError(`${operation}: input must name a signal kind and its source fact`);
      }
      const source = input.source as unknown as PaymentFact;
      const detectedAt = assertDate(input.detectedAt, operation, 'detectedAt');
      const [actorType, actorId] = actorColumns(input.createdBy, operation, 'createdBy', registry);
      if (actorType !== 'system')
        throw new TypeError(`${operation}: createdBy must be a system actor`);
      const sourceEventId = assertUuid(source.sourceEventId, operation, 'source.sourceEventId');
      const inserted = (
        await write<SignalRow>(tx, INSERT_SIGNAL_SQL, [
          input.kind,
          assertUuid(source.workOrderId, operation, 'source.workOrderId'),
          assertUuid(source.paymentId, operation, 'source.paymentId'),
          sourceEventId,
          // the CHECK and the composite foreign key hold the pairing; a wrong source is refused there
          isPaymentFactKind(source.kind) ? source.kind : SIGNAL_SOURCE_FACT_KIND[input.kind],
          detectedAt,
          actorType,
          actorId,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ signal: toSignal(inserted), recorded: true });
      }
      const stored = (await tx.query<SignalRow>(SELECT_SIGNAL_SQL, [input.kind, sourceEventId]))
        .rows[0];
      if (stored === undefined) {
        throw new Error(`${operation}: the signal conflicted with a key that no read finds`);
      }
      return Object.freeze({ signal: toSignal(stored), recorded: false });
    },

    async listByWorkOrder(tx, workOrderId, limit): Promise<readonly FraudSignal[]> {
      const operation = 'listByWorkOrder';
      assertTransaction(tx, operation);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new TypeError(`${operation}: limit must be a positive integer`);
      }
      const rows = (
        await tx.query<SignalRow>(SELECT_SIGNALS_BY_WORK_ORDER_SQL, [
          assertUuid(workOrderId, operation, 'workOrderId'),
          limit,
        ])
      ).rows;
      return Object.freeze(rows.map(toSignal));
    },
  };
  return Object.freeze(repository);
}

/** The production repository, over `SYSTEM_ACTORS`. */
export const fraudSignalRepository: FraudSignalRepository = createFraudSignalRepository();
