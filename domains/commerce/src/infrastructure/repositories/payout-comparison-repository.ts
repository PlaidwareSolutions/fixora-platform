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
 * migration `0199`). The times only say when a look is due; which payouts are known never depends on them.
 */
// $1: the provider, $2: how long after a request a whole look has to begin to cover it
const NOT_COVERED = `commerce.payee_provider_references p
    CROSS JOIN LATERAL (
      SELECT coalesce(max(c.started_at) FILTER (WHERE c.whole), '-infinity') AS last_whole,
             coalesce(max(c.started_at), '-infinity') AS last_tried
        FROM commerce.payout_list_checks c WHERE c.payee_provider_reference_id = p.id) l
    JOIN commerce.payout_release_intents r ON r.payee_provider_reference_id = p.id
     AND r.asked_at > l.last_whole - $2 * interval '1 millisecond'
   WHERE p.provider = $1`;

const isMs = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0;

export const payoutComparisonRepository: PayoutComparisonRepository =
  Object.freeze<PayoutComparisonRepository>({
    async listAccountsToCompare(tx: Transaction, input) {
      const operation = 'listAccountsToCompare';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      for (const field of ['coverMs', 'settlesAfterMs'] as const) {
        assertThat(isMs(input[field]), operation, field, 'whole milliseconds');
      }
      for (const field of ['earliest', 'wholeBefore', 'triedBefore'] as const) {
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
          readonly read_from: Date;
        } & QueryRow
      >(
        // no whole look yet: from the first request on
        `SELECT p.id, p.provider_payee_reference,
                greatest($4::timestamptz, least(min(r.asked_at),
                  CASE WHEN isfinite(l.last_whole)
                       THEN l.last_whole - $3 * interval '1 millisecond' END)) AS read_from
           FROM ${NOT_COVERED} AND l.last_whole < $5 AND l.last_tried < $6
          GROUP BY p.id, l.last_whole, l.last_tried
          ORDER BY l.last_tried, p.id LIMIT $7`,
        [
          input.provider,
          input.coverMs,
          input.settlesAfterMs,
          input.earliest,
          input.wholeBefore,
          input.triedBefore,
          input.limit,
        ],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            payeeProviderReferenceId: row.id,
            providerPayeeReference: row.provider_payee_reference,
            readFrom: row.read_from,
          }),
        ),
      );
    },

    async listNotCompared(tx: Transaction, input) {
      const operation = 'listNotCompared';
      assertTransaction(tx, operation);
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(isMs(input.coverMs), operation, 'coverMs', 'whole milliseconds');
      assertThat(isDate(input.wholeBefore), operation, 'wholeBefore', 'a valid date');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 100,
        operation,
        'limit',
        'an integer from 1 to 100',
      );
      const { rows } = await tx.query<
        { readonly record_id: string; readonly total: number } & QueryRow
      >(
        // `p.id` is Fixora's own id of a row, a random uuid. Never the provider's reference in its place: who knows
        // that one could work out the id of the record, and from it the company
        `SELECT md5('payouts-not-compared:' || p.id)::uuid AS record_id,
                count(*) OVER ()::int AS total
           FROM ${NOT_COVERED}
            AND r.asked_at < $3 AND l.last_whole < $3
          GROUP BY p.id, l.last_whole
          ORDER BY CASE WHEN isfinite(l.last_whole) THEN l.last_whole ELSE min(r.asked_at) END, p.id
          LIMIT $4`,
        [input.provider, input.coverMs, input.wholeBefore, input.limit],
      );
      return Object.freeze({
        recordIds: Object.freeze(rows.map((row) => row.record_id)),
        total: rows[0]?.total ?? 0,
      });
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
