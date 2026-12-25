import type { QueryRow, Transaction } from '@fixora/platform-database';

import {
  PAYEE_ONBOARDING_RESOLUTIONS,
  type PayeeOnboardingIntent,
  type PayeeOnboardingIntentRepository,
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
 * FIX-COM-002 Part 11 (plan P11-D3; migration 0146): the asks of a payee company's provider
 * account, recorded before the call under the operation id the provider receives (ADR-0019 PC-1,
 * PC-4). What was asked is fixed and the resolution is written once (the schema's guard); at most
 * one ask per payee and provider is open (a partial unique index). No provider reference is kept
 * here: the reference is the payee reference row, written with the resolution.
 */

const COLUMNS = `operation_id, payee_organization_id, provider, asked_by_user_id, asked_at,
  resolution, resolved_at`;

interface IntentRow extends QueryRow {
  readonly operation_id: string;
  readonly payee_organization_id: string;
  readonly provider: string;
  readonly asked_by_user_id: string;
  readonly asked_at: Date;
  readonly resolution: PayeeOnboardingIntent['resolution'];
  readonly resolved_at: Date | null;
}

const toIntent = (row: IntentRow): PayeeOnboardingIntent =>
  Object.freeze({
    operationId: row.operation_id,
    payeeOrganizationId: row.payee_organization_id,
    provider: row.provider,
    askedByUserId: row.asked_by_user_id,
    askedAt: row.asked_at,
    resolution: row.resolution,
    resolvedAt: row.resolved_at,
  });

export function createPayeeOnboardingIntentRepository(): PayeeOnboardingIntentRepository {
  return Object.freeze<PayeeOnboardingIntentRepository>({
    async recordOnboardingIntent(tx: Transaction, input) {
      const operation = 'recordOnboardingIntent';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      for (const field of ['operationId', 'payeeOrganizationId', 'askedByUserId'] as const) {
        assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
      }
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isDate(input.askedAt), operation, 'askedAt', 'a valid date');
      const row = await insertOne<IntentRow>(
        tx,
        operation,
        `INSERT INTO commerce.payee_onboarding_intents
           (operation_id, payee_organization_id, provider, asked_by_user_id, asked_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
        [
          input.operationId,
          input.payeeOrganizationId,
          input.provider,
          input.askedByUserId,
          input.askedAt,
        ],
      );
      return toIntent(row);
    },

    async loadOpenOnboardingIntent(tx: Transaction, payeeOrganizationId, provider) {
      const operation = 'loadOpenOnboardingIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      const row = (
        await tx.query<IntentRow>(
          `SELECT ${COLUMNS} FROM commerce.payee_onboarding_intents
           WHERE payee_organization_id = $1 AND provider = $2 AND resolution IS NULL`,
          [payeeOrganizationId, provider],
        )
      ).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async loadLastOnboardingIntent(tx: Transaction, payeeOrganizationId, provider) {
      const operation = 'loadLastOnboardingIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      const row = (
        await tx.query<IntentRow>(
          `SELECT ${COLUMNS} FROM commerce.payee_onboarding_intents
           WHERE payee_organization_id = $1 AND provider = $2
           ORDER BY asked_at DESC, created_at DESC, operation_id DESC LIMIT 1`,
          [payeeOrganizationId, provider],
        )
      ).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async lockOnboardingIntent(tx: Transaction, operationId) {
      const operation = 'lockOnboardingIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      const row = (
        await tx.query<IntentRow>(
          `SELECT ${COLUMNS} FROM commerce.payee_onboarding_intents
           WHERE operation_id = $1 FOR UPDATE`,
          [operationId],
        )
      ).rows[0];
      return row === undefined ? undefined : toIntent(row);
    },

    async resolveOnboardingIntent(tx: Transaction, operationId, resolution, resolvedAt) {
      const operation = 'resolveOnboardingIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(
        (PAYEE_ONBOARDING_RESOLUTIONS as readonly string[]).includes(resolution),
        operation,
        'resolution',
        'RECORDED or NOT_APPLIED',
      );
      assertThat(isDate(resolvedAt), operation, 'resolvedAt', 'a valid date');
      const row = (
        await write<IntentRow>(
          tx,
          `UPDATE commerce.payee_onboarding_intents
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

export const payeeOnboardingIntentRepository: PayeeOnboardingIntentRepository =
  createPayeeOnboardingIntentRepository();
