import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { PayoutComparisonRepository } from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isProvider,
  isProviderReference,
  isRecord,
  isUuid,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The regular comparison of a company's payouts with the provider's whole list (FIX-COM-005 box 4, row 17;
 * migration `0198`). The times only say when a look is due; which payouts are known never depends on them.
 */
const LAST_WHOLE = `(SELECT max(c.started_at) FROM commerce.payout_list_checks c
    WHERE c.payee_provider_reference_id = p.id AND c.whole)`;
const LAST_TRIED = `(SELECT max(c.started_at) FROM commerce.payout_list_checks c
    WHERE c.payee_provider_reference_id = p.id)`;
const ACCOUNTS = `commerce.payee_provider_references p
    JOIN commerce.payout_release_intents r ON r.payee_provider_reference_id = p.id`;

export const payoutComparisonRepository: PayoutComparisonRepository =
  Object.freeze<PayoutComparisonRepository>({
    async listAccountsToCompare(tx: Transaction, input) {
      const operation = 'listAccountsToCompare';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      for (const field of ['askedSince', 'wholeBefore', 'triedBefore'] as const) {
        assertThat(isDate(input[field]), operation, field, 'a valid date');
      }
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 100,
        operation,
        'limit',
        'an integer from 1 to 100',
      );
      const { rows } = await tx.query<
        {
          readonly id: string;
          readonly provider_payee_reference: string;
          readonly first_asked_at: Date;
        } & QueryRow
      >(
        `SELECT a.id, a.provider_payee_reference, a.first_asked_at FROM (
           SELECT p.id, p.provider_payee_reference, min(r.asked_at) AS first_asked_at,
                  ${LAST_WHOLE} AS last_whole, ${LAST_TRIED} AS last_tried
             FROM ${ACCOUNTS}
            WHERE p.provider = $1 AND r.asked_at >= $2 GROUP BY p.id) a
          WHERE coalesce(a.last_whole, '-infinity') < $3 AND coalesce(a.last_tried, '-infinity') < $4
          ORDER BY a.last_tried NULLS FIRST, a.id LIMIT $5`,
        [input.provider, input.askedSince, input.wholeBefore, input.triedBefore, input.limit],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            payeeProviderReferenceId: row.id,
            providerPayeeReference: row.provider_payee_reference,
            firstAskedAt: row.first_asked_at,
          }),
        ),
      );
    },

    async countNotCompared(tx: Transaction, input) {
      const operation = 'countNotCompared';
      assertTransaction(tx, operation);
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isDate(input.askedSince), operation, 'askedSince', 'a valid date');
      assertThat(isDate(input.wholeBefore), operation, 'wholeBefore', 'a valid date');
      const { rows } = await tx.query<{ readonly waiting: number } & QueryRow>(
        `SELECT count(DISTINCT p.id)::int AS waiting FROM ${ACCOUNTS}
          WHERE p.provider = $1 AND r.asked_at >= $2 AND r.asked_at < $3
            AND coalesce(${LAST_WHOLE}, '-infinity') < $3`,
        [input.provider, input.askedSince, input.wholeBefore],
      );
      return rows[0]?.waiting ?? 0;
    },

    async recordCheck(tx: Transaction, input) {
      const operation = 'recordCheck';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.payeeProviderReferenceId), operation, 'account', 'a lowercase uuid');
      assertThat(typeof input.whole === 'boolean', operation, 'whole', 'a boolean');
      assertThat(isDate(input.startedAt), operation, 'startedAt', 'a valid date');
      await write(
        tx,
        `INSERT INTO commerce.payout_list_checks (payee_provider_reference_id, whole, started_at)
         VALUES ($1, $2, $3)`,
        [input.payeeProviderReferenceId, input.whole, input.startedAt],
      );
    },

    async isPayoutNamed(tx: Transaction, input) {
      const operation = 'isPayoutNamed';
      assertTransaction(tx, operation);
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isProviderReference(input.providerReference), operation, 'reference', 'a ref');
      const { rows } = await tx.query<{ readonly named: boolean } & QueryRow>(
        `SELECT EXISTS (SELECT 1 FROM commerce.payouts
                  WHERE provider = $1 AND provider_payout_reference = $2 AND state <> 'FAILED')
             OR EXISTS (SELECT 1 FROM commerce.provider_events e
                  JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
                 WHERE e.provider = $1 AND e.provider_object_reference = $2
                   AND f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID') AND f.outcome <> 'DECLINED')
             OR EXISTS (SELECT 1 FROM commerce.found_payouts
                  WHERE provider = $1 AND provider_reference = $2) AS named`,
        [input.provider, input.providerReference],
      );
      return rows[0]?.named === true;
    },

    async recordFound(tx: Transaction, found) {
      const operation = 'recordFound';
      assertTransaction(tx, operation);
      assertThat(isRecord(found), operation, 'found', 'an object');
      assertThat(isProvider(found.provider), operation, 'provider', 'a provider key');
      assertThat(isProviderReference(found.providerReference), operation, 'reference', 'a ref');
      assertThat(isUuid(found.payeeProviderReferenceId), operation, 'account', 'a lowercase uuid');
      assertThat(isUuid(found.reconciliationItemId), operation, 'item', 'a lowercase uuid');
      assertThat(
        found.operationId === null || isUuid(found.operationId),
        operation,
        'operationId',
        'a lowercase uuid or null',
      );
      assertThat(isDate(found.occurredAt), operation, 'occurredAt', 'a valid date');
      await write(
        tx,
        `INSERT INTO commerce.found_payouts
           (payee_provider_reference_id, provider, provider_reference, operation_id, shown,
            currency, amount_minor, provider_occurred_at, reconciliation_item_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          found.payeeProviderReferenceId,
          found.provider,
          found.providerReference,
          found.operationId,
          found.shown,
          found.amount.currency,
          found.amount.amountMinor.toString(),
          found.occurredAt,
          found.reconciliationItemId,
        ],
      );
    },
  });
