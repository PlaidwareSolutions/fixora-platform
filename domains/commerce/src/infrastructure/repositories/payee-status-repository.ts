import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { PayeeStatusRepository, PayeeStatusWord } from '../../domain/aggregates/model.js';
import { assertThat, isDate, isProvider, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, insertOne } from './sql.js';

/**
 * G-COM-002-7 (migration `0179`): the provider's answers about a company's account, and the item a
 * person has about one. Both tables are append only. Nothing here is logged.
 */

const STATUSES: readonly string[] = Object.freeze([
  'PENDING',
  'ACTIVE',
  'RESTRICTED',
  'AUTOMATIC_PAYOUTS',
] satisfies PayeeStatusWord[]);

export const payeeStatusRepository: PayeeStatusRepository = Object.freeze<PayeeStatusRepository>({
  async startReading(tx: Transaction) {
    assertTransaction(tx, 'startReading');
    const row = (await tx.query<{ readonly at: Date } & QueryRow>('SELECT clock_timestamp() AS at'))
      .rows[0];
    if (row === undefined) throw new Error('startReading: the database gave no time');
    return row.at;
  },

  async recordReading(tx: Transaction, input) {
    const operation = 'recordReading';
    assertTransaction(tx, operation);
    assertThat(
      isUuid(input.payeeProviderReferenceId),
      operation,
      'payeeProviderReferenceId',
      'a lowercase uuid',
    );
    assertThat(STATUSES.includes(input.status), operation, 'status', 'a payee status');
    assertThat(isDate(input.askedAt), operation, 'askedAt', 'a valid Date');
    await insertOne(
      tx,
      operation,
      `INSERT INTO commerce.payee_status_readings
         (id, payee_provider_reference_id, status, asked_at)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [randomUUID(), input.payeeProviderReferenceId, input.status, input.askedAt],
    );
  },

  async latestStatus(tx: Transaction, payeeProviderReferenceId, maxAgeMs) {
    const operation = 'latestStatus';
    assertTransaction(tx, operation);
    assertThat(isUuid(payeeProviderReferenceId), operation, 'payeeProviderReferenceId', 'a uuid');
    assertThat(
      Number.isSafeInteger(maxAgeMs) && maxAgeMs > 0,
      operation,
      'maxAgeMs',
      'a positive whole number of milliseconds',
    );
    // of two answers asked for at the same instant the one that allows nothing counts
    const row = (
      await tx.query<{ readonly status: PayeeStatusWord; readonly recent: boolean } & QueryRow>(
        `SELECT status, asked_at > clock_timestamp() - $2 * interval '1 millisecond' AS recent
           FROM commerce.payee_status_readings
          WHERE payee_provider_reference_id = $1
          ORDER BY asked_at DESC, (status = 'ACTIVE'), id LIMIT 1`,
        [payeeProviderReferenceId, maxAgeMs],
      )
    ).rows[0];
    return row?.recent === true ? row.status : undefined;
  },

  async newestReading(tx: Transaction, payeeProviderReferenceId) {
    const operation = 'newestReading';
    assertTransaction(tx, operation);
    assertThat(isUuid(payeeProviderReferenceId), operation, 'payeeProviderReferenceId', 'a uuid');
    // the same order as `latestStatus`
    const row = (
      await tx.query<{ readonly status: PayeeStatusWord; readonly asked_at: Date } & QueryRow>(
        `SELECT status, asked_at FROM commerce.payee_status_readings
          WHERE payee_provider_reference_id = $1
          ORDER BY asked_at DESC, (status = 'ACTIVE'), id LIMIT 1`,
        [payeeProviderReferenceId],
      )
    ).rows[0];
    return row === undefined ? undefined : { status: row.status, askedAt: row.asked_at };
  },

  async lockPayeeItems(tx: Transaction, payeeOrganizationId, provider) {
    const operation = 'lockPayeeItems';
    assertTransaction(tx, operation);
    assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a uuid');
    assertThat(isProvider(provider), operation, 'provider', 'a provider key');
    // no row exists to lock before the first item
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `commerce.payee-status-item:${provider}:${payeeOrganizationId}`,
    ]);
  },

  async findOpenPayeeItem(tx: Transaction, payeeOrganizationId, provider) {
    const operation = 'findOpenPayeeItem';
    assertTransaction(tx, operation);
    assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a uuid');
    assertThat(isProvider(provider), operation, 'provider', 'a provider key');
    const row = (
      await tx.query<{ readonly id: string } & QueryRow>(
        `SELECT i.id FROM commerce.payee_status_items s
           JOIN commerce.reconciliation_items i ON i.id = s.reconciliation_item_id
          WHERE s.payee_organization_id = $1 AND s.provider = $2 AND i.status = 'OPEN'
          ORDER BY i.detected_at, i.id LIMIT 1`,
        [payeeOrganizationId, provider],
      )
    ).rows[0];
    return row?.id;
  },

  async linkPayeeItem(tx: Transaction, input) {
    const operation = 'linkPayeeItem';
    assertTransaction(tx, operation);
    assertThat(isUuid(input.reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
    assertThat(isUuid(input.payeeOrganizationId), operation, 'payeeOrganizationId', 'a uuid');
    assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
    await insertOne(
      tx,
      operation,
      `INSERT INTO commerce.payee_status_items
         (reconciliation_item_id, payee_organization_id, provider)
       VALUES ($1, $2, $3) RETURNING reconciliation_item_id`,
      [input.reconciliationItemId, input.payeeOrganizationId, input.provider],
    );
  },

  async payeeOfItem(tx: Transaction, reconciliationItemId) {
    const operation = 'payeeOfItem';
    assertTransaction(tx, operation);
    assertThat(isUuid(reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
    const row = (
      await tx.query<{ readonly payee_organization_id: string } & QueryRow>(
        `SELECT payee_organization_id FROM commerce.payee_status_items
          WHERE reconciliation_item_id = $1`,
        [reconciliationItemId],
      )
    ).rows[0];
    return row?.payee_organization_id;
  },
});
