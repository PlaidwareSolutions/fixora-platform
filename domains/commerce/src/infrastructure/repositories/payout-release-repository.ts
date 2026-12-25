import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  IntentResolution,
  NewPayoutReleaseIntent,
  PayeeProviderReference,
  PayeeReferenceRepository,
  PayoutReleaseIntent,
  PayoutReleaseIntentRepository,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isPolicyName,
  isPositiveAmount,
  isProvider,
  isProviderReference,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import type { PayoutState } from '../../domain/value-objects/vocabulary.js';
import { amountOf, assertTransaction, insertOne, write } from './sql.js';

/**
 * FIX-COM-002 Part 3 (plan P3-D4, P3-D7; migration `0117`): the payee's provider reference and the
 * payout release intent. The reference is append only; the intent's ask is fixed once written and its
 * resolution and reconciliation item are each written once (a guard trigger holds both). Amounts are
 * read as text and built with `@fixora/money` (ADR-0018 M-8). Nothing here is logged.
 */

// the payee's provider reference -----------------------------------------------------------------

const REFERENCE_COLUMNS =
  'id, payee_organization_id, provider, provider_payee_reference, recorded_at, created_at';

interface ReferenceRow extends QueryRow {
  readonly id: string;
  readonly payee_organization_id: string;
  readonly provider: string;
  readonly provider_payee_reference: string;
  readonly recorded_at: Date;
  readonly created_at: Date;
}

const toReference = (row: ReferenceRow): PayeeProviderReference =>
  Object.freeze({
    id: row.id,
    payeeOrganizationId: row.payee_organization_id,
    provider: row.provider,
    providerPayeeReference: row.provider_payee_reference,
    recordedAt: row.recorded_at,
    createdAt: row.created_at,
  });

export function createPayeeReferenceRepository(): PayeeReferenceRepository {
  return Object.freeze<PayeeReferenceRepository>({
    async recordPayeeReference(tx: Transaction, input) {
      const operation = 'recordPayeeReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.payeeOrganizationId),
        operation,
        'payeeOrganizationId',
        'a lowercase uuid',
      );
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(input.providerPayeeReference),
        operation,
        'providerPayeeReference',
        'a provider reference',
      );
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
      const row = await insertOne<ReferenceRow>(
        tx,
        operation,
        `INSERT INTO commerce.payee_provider_references
           (id, payee_organization_id, provider, provider_payee_reference, recorded_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${REFERENCE_COLUMNS}`,
        [
          id,
          input.payeeOrganizationId,
          input.provider,
          input.providerPayeeReference,
          input.recordedAt,
        ],
      );
      return toReference(row);
    },

    async loadPayeeReference(tx: Transaction, payeeOrganizationId, provider) {
      const operation = 'loadPayeeReference';
      assertTransaction(tx, operation);
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      const row = (
        await tx.query<ReferenceRow>(
          `SELECT ${REFERENCE_COLUMNS} FROM commerce.payee_provider_references
           WHERE payee_organization_id = $1 AND provider = $2`,
          [payeeOrganizationId, provider],
        )
      ).rows[0];
      return row === undefined ? undefined : toReference(row);
    },

    async loadPayeeReferenceById(tx: Transaction, id) {
      const operation = 'loadPayeeReferenceById';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ReferenceRow>(
          `SELECT ${REFERENCE_COLUMNS} FROM commerce.payee_provider_references WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toReference(row);
    },
  });
}

// the release intent ------------------------------------------------------------------------------

const INTENT_COLUMNS = `operation_id, payout_id, currency, amount_minor::text AS amount_minor,
  payee_organization_id, provider, payee_provider_reference_id, rule_policy_name,
  rule_policy_version, asked_by_user_id, asked_at, resolution, resolved_at, reconciliation_item_id,
  created_at, updated_at`;

interface IntentRow extends QueryRow {
  readonly operation_id: string;
  readonly payout_id: string;
  readonly currency: string;
  readonly amount_minor: string;
  readonly payee_organization_id: string;
  readonly provider: string;
  readonly payee_provider_reference_id: string;
  readonly rule_policy_name: string;
  readonly rule_policy_version: number;
  readonly asked_by_user_id: string;
  readonly asked_at: Date;
  readonly resolution: IntentResolution | null;
  readonly resolved_at: Date | null;
  readonly reconciliation_item_id: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toIntent = (row: IntentRow): PayoutReleaseIntent =>
  Object.freeze({
    operationId: row.operation_id,
    payoutId: row.payout_id,
    amount: amountOf(row.amount_minor, row.currency),
    payeeOrganizationId: row.payee_organization_id,
    provider: row.provider,
    payeeProviderReferenceId: row.payee_provider_reference_id,
    rule: Object.freeze({
      policyName: row.rule_policy_name,
      policyVersion: row.rule_policy_version,
    }),
    askedByUserId: row.asked_by_user_id,
    askedAt: row.asked_at,
    resolution: row.resolution,
    resolvedAt: row.resolved_at,
    reconciliationItemId: row.reconciliation_item_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${INTENT_COLUMNS} FROM commerce.payout_release_intents WHERE operation_id = $1`;

function assertNewIntent(input: NewPayoutReleaseIntent, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
  assertThat(isUuid(input.payoutId), operation, 'payoutId', 'a lowercase uuid');
  assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
  assertThat(isUuid(input.payeeOrganizationId), operation, 'payeeOrganizationId', 'a uuid');
  assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
  assertThat(
    isUuid(input.payeeProviderReferenceId),
    operation,
    'payeeProviderReferenceId',
    'a uuid',
  );
  assertThat(isRecord(input.rule), operation, 'rule', 'an object');
  assertThat(isPolicyName(input.rule.policyName), operation, 'rule.policyName', 'a policy name');
  assertThat(
    isVersionNumber(input.rule.policyVersion),
    operation,
    'rule.policyVersion',
    'a positive integer',
  );
  assertThat(isUuid(input.askedByUserId), operation, 'askedByUserId', 'a lowercase uuid');
  assertThat(isDate(input.askedAt), operation, 'askedAt', 'a valid Date');
}

const RELEASED: PayoutState = 'RELEASED';
const RELEASE_PENDING: PayoutState = 'RELEASE_PENDING';

export function createPayoutReleaseIntentRepository(): PayoutReleaseIntentRepository {
  const load = async (tx: Transaction, id: string): Promise<PayoutReleaseIntent | undefined> => {
    const row = (await tx.query<IntentRow>(SELECT_SQL, [id])).rows[0];
    return row === undefined ? undefined : toIntent(row);
  };
  const reload = async (tx: Transaction, id: string, operation: string) => {
    const found = await load(tx, id);
    if (found === undefined) throw new Error(`${operation}: the release intent cannot be read`);
    return found;
  };

  return Object.freeze<PayoutReleaseIntentRepository>({
    async recordReleaseIntent(tx: Transaction, input) {
      const operation = 'recordReleaseIntent';
      assertTransaction(tx, operation);
      assertNewIntent(input, operation);
      const row = await insertOne<IntentRow>(
        tx,
        operation,
        `INSERT INTO commerce.payout_release_intents
           (operation_id, payout_id, currency, amount_minor, payee_organization_id, provider,
            payee_provider_reference_id, rule_policy_name, rule_policy_version, asked_by_user_id,
            asked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING ${INTENT_COLUMNS}`,
        [
          input.operationId,
          input.payoutId,
          input.amount.currency,
          input.amount.amountMinor,
          input.payeeOrganizationId,
          input.provider,
          input.payeeProviderReferenceId,
          input.rule.policyName,
          input.rule.policyVersion,
          input.askedByUserId,
          input.askedAt,
        ],
      );
      return toIntent(row);
    },

    async loadReleaseIntent(tx: Transaction, operationId) {
      assertTransaction(tx, 'loadReleaseIntent');
      assertThat(isUuid(operationId), 'loadReleaseIntent', 'operationId', 'a lowercase uuid');
      return load(tx, operationId);
    },

    async lockReleaseIntent(tx: Transaction, operationId) {
      assertTransaction(tx, 'lockReleaseIntent');
      assertThat(isUuid(operationId), 'lockReleaseIntent', 'operationId', 'a lowercase uuid');
      const row = (await tx.query<IntentRow>(`${SELECT_SQL} FOR UPDATE`, [operationId])).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async listReleaseIntents(tx: Transaction, payoutId) {
      const operation = 'listReleaseIntents';
      assertTransaction(tx, operation);
      assertThat(isUuid(payoutId), operation, 'payoutId', 'a lowercase uuid');
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM commerce.payout_release_intents WHERE payout_id = $1
           ORDER BY asked_at, created_at, operation_id`,
        [payoutId],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listReleaseSweepCandidates(tx: Transaction, input) {
      const operation = 'listReleaseSweepCandidates';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.askedBefore), operation, 'askedBefore', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      // unresolved, no item yet, asked before the margin; oldest first (open_idx)
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM commerce.payout_release_intents
           WHERE resolution IS NULL AND reconciliation_item_id IS NULL AND asked_at < $1
           ORDER BY asked_at, operation_id
           LIMIT $2`,
        [input.askedBefore, input.limit],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listSilentReleases(tx: Transaction, input) {
      const operation = 'listSilentReleases';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.releasedBefore), operation, 'releasedBefore', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const columns = INTENT_COLUMNS.split(',')
        .map((column) => `r.${column.trim()}`)
        .join(', ');
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${columns} FROM commerce.payout_release_intents r
           JOIN commerce.payouts p ON p.id = r.payout_id
          WHERE p.state = $3 AND r.resolution = 'APPLIED' AND r.resolved_at < $1
            AND NOT EXISTS (
              SELECT 1 FROM commerce.payout_release_intents later
               WHERE later.payout_id = r.payout_id
                 AND (later.asked_at, later.created_at, later.operation_id)
                   > (r.asked_at, r.created_at, r.operation_id))
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
               WHERE o.operation_id = r.operation_id
                 AND (i.status = 'OPEN' OR (i.detected_at >= r.resolved_at
                   AND i.kind IN ('PROVIDER_OUTCOME_UNKNOWN', 'CONFIRMATION_REQUIRED'))))
          ORDER BY r.resolved_at, r.operation_id
          LIMIT $2`,
        [input.releasedBefore, input.limit, RELEASED],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listUnshownStuckReleases(tx: Transaction, input) {
      const operation = 'listUnshownStuckReleases';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const columns = INTENT_COLUMNS.split(',')
        .map((column) => `r.${column.trim()}`)
        .join(', ');
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${columns} FROM commerce.payout_release_intents r
           JOIN commerce.payouts p ON p.id = r.payout_id
          WHERE p.state = $2 AND r.resolution = 'RECONCILIATION'
            AND NOT EXISTS (
              SELECT 1 FROM commerce.payout_release_intents later
               WHERE later.payout_id = r.payout_id
                 AND (later.asked_at, later.created_at, later.operation_id)
                   > (r.asked_at, r.created_at, r.operation_id))
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
               WHERE o.operation_id = r.operation_id AND i.status = 'OPEN')
          ORDER BY r.resolved_at, r.operation_id
          LIMIT $1`,
        [input.limit, RELEASE_PENDING],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async linkReleaseItem(tx: Transaction, operationId, reconciliationItemId) {
      const operation = 'linkReleaseItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isUuid(reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
      const updated = await write(
        tx,
        `UPDATE commerce.payout_release_intents
           SET reconciliation_item_id = $2, updated_at = now()
           WHERE operation_id = $1 AND reconciliation_item_id IS NULL AND resolution IS NULL`,
        [operationId, reconciliationItemId],
      );
      return Object.freeze({
        linked: updated.rowCount === 1,
        intent: await reload(tx, operationId, operation),
      });
    },

    async resolveReleaseIntent(tx: Transaction, operationId, input) {
      const operation = 'resolveReleaseIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        (['APPLIED', 'RECONCILIATION'] as readonly unknown[]).includes(input.resolution),
        operation,
        'resolution',
        'APPLIED or RECONCILIATION',
      );
      assertThat(isDate(input.resolvedAt), operation, 'resolvedAt', 'a valid Date');
      const updated = await write(
        tx,
        `UPDATE commerce.payout_release_intents
           SET resolution = $2, resolved_at = $3, updated_at = now()
           WHERE operation_id = $1 AND resolution IS NULL`,
        [operationId, input.resolution, input.resolvedAt],
      );
      return Object.freeze({
        resolved: updated.rowCount === 1,
        intent: await reload(tx, operationId, operation),
      });
    },
  });
}

export const payeeReferenceRepository: PayeeReferenceRepository = createPayeeReferenceRepository();
export const payoutReleaseIntentRepository: PayoutReleaseIntentRepository =
  createPayoutReleaseIntentRepository();
