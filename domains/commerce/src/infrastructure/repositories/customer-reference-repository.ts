import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  CUSTOMER_REFERENCE_RESOLUTIONS,
  type CustomerReferenceIntent,
  type CustomerReferenceIntentRepository,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isProvider,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, insertOne, write } from './sql.js';

/**
 * G-COM-002-1 (plan D-3; migration 0134): the asks of a payer's customer reference at the provider,
 * recorded before the call under the operation id the provider receives (ADR-0019 PC-1, PC-4). What
 * was asked is fixed and the resolution is written once (the schema's guard); at most one ask per
 * payer, provider and payee is open (a partial unique index). No provider reference is kept here:
 * the reference itself is the profile row, written with the resolution.
 */

const COLUMNS = `operation_id, payer_user_id, provider, payee_organization_id,
  payee_provider_reference_id, payment_id, asked_at, resolution, resolved_at`;

interface IntentRow extends QueryRow {
  readonly operation_id: string;
  readonly payer_user_id: string;
  readonly provider: string;
  readonly payee_organization_id: string;
  readonly payee_provider_reference_id: string;
  readonly payment_id: string;
  readonly asked_at: Date;
  readonly resolution: CustomerReferenceIntent['resolution'];
  readonly resolved_at: Date | null;
}

const toIntent = (row: IntentRow): CustomerReferenceIntent =>
  Object.freeze({
    operationId: row.operation_id,
    payerUserId: row.payer_user_id,
    provider: row.provider,
    payeeOrganizationId: row.payee_organization_id,
    payeeProviderReferenceId: row.payee_provider_reference_id,
    paymentId: row.payment_id,
    askedAt: row.asked_at,
    resolution: row.resolution,
    resolvedAt: row.resolved_at,
  });

export function createCustomerReferenceIntentRepository(): CustomerReferenceIntentRepository {
  return Object.freeze<CustomerReferenceIntentRepository>({
    async recordIntent(tx: Transaction, input) {
      const operation = 'recordCustomerReferenceIntent';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      for (const field of [
        'operationId',
        'payerUserId',
        'payeeOrganizationId',
        'payeeProviderReferenceId',
        'paymentId',
      ] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isDate(input.askedAt), operation, 'askedAt', 'a valid date');
      const row = await insertOne<IntentRow>(
        tx,
        operation,
        `INSERT INTO commerce.customer_reference_intents
           (operation_id, payer_user_id, provider, payee_organization_id,
            payee_provider_reference_id, payment_id, asked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [
          input.operationId,
          input.payerUserId,
          input.provider,
          input.payeeOrganizationId,
          input.payeeProviderReferenceId,
          input.paymentId,
          input.askedAt,
        ],
      );
      return toIntent(row);
    },

    async lockAsks(tx: Transaction, payerUserId, provider, payeeOrganizationId) {
      const operation = 'lockCustomerReferenceAsks';
      assertTransaction(tx, operation);
      assertThat(isUuid(payerUserId), operation, 'payerUserId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      // no row exists to lock before the first ask; released when the transaction ends
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `commerce.customer-reference-ask:${provider}:${payeeOrganizationId}:${payerUserId}`,
      ]);
    },

    async loadOpenIntent(tx: Transaction, payerUserId, provider, payeeOrganizationId) {
      const operation = 'loadOpenCustomerReferenceIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(payerUserId), operation, 'payerUserId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      const row = (
        await tx.query<IntentRow>(
          `SELECT ${COLUMNS} FROM commerce.customer_reference_intents
           WHERE payer_user_id = $1 AND provider = $2 AND payee_organization_id = $3
             AND resolution IS NULL`,
          [payerUserId, provider, payeeOrganizationId],
        )
      ).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async loadLastIntent(tx: Transaction, payerUserId, provider, payeeOrganizationId) {
      const operation = 'loadLastCustomerReferenceIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(payerUserId), operation, 'payerUserId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      const row = (
        await tx.query<IntentRow>(
          `SELECT ${COLUMNS} FROM commerce.customer_reference_intents
           WHERE payer_user_id = $1 AND provider = $2 AND payee_organization_id = $3
           ORDER BY asked_at DESC, created_at DESC, operation_id DESC LIMIT 1`,
          [payerUserId, provider, payeeOrganizationId],
        )
      ).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async lockIntent(tx: Transaction, operationId) {
      const operation = 'lockCustomerReferenceIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const row = (
        await tx.query<IntentRow>(
          `SELECT ${COLUMNS} FROM commerce.customer_reference_intents
           WHERE operation_id = $1 FOR UPDATE`,
          [operationId],
        )
      ).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async resolveIntent(tx: Transaction, operationId, resolution, resolvedAt) {
      const operation = 'resolveCustomerReferenceIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        (CUSTOMER_REFERENCE_RESOLUTIONS as readonly string[]).includes(resolution),
        operation,
        'resolution',
        'RECORDED or NOT_APPLIED',
      );
      assertThat(isDate(resolvedAt), operation, 'resolvedAt', 'a valid date');
      const row = (
        await write<IntentRow>(
          tx,
          `UPDATE commerce.customer_reference_intents
              SET resolution = $2, resolved_at = $3, updated_at = now()
            WHERE operation_id = $1 RETURNING ${COLUMNS}`,
          [operationId, resolution, resolvedAt],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: no ask is recorded under this id`);
      return toIntent(row);
    },
  });
}

export const customerReferenceIntentRepository: CustomerReferenceIntentRepository =
  createCustomerReferenceIntentRepository();
