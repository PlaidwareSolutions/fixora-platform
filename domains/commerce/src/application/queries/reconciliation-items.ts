import { type MoneyWire, toWire } from '@fixora/money';

import type { ReconciliationItemStatus } from '../../domain/value-objects/vocabulary.js';
import { type CommerceRuntime, requestInvalid, requireDatabase } from '../commands/runtime.js';

/**
 * `GetReconciliationStatus` (Commerce section 8; FIX-OPSW-008 S-1): the open reconciliation items,
 * oldest first, so a person can find what waits. An item names a payment, a payout, both or neither
 * (G-COM-004-9). An item that a report of the provider opened names the provider's record and the
 * reported amount, so a person can find it there: this staff list is the only answer that names a record at
 * the provider; the card entry names the company's account. Never the provider's event, nor who resolved an item. The route authorised
 * `payment.staff-read`.
 */

/** An engineering bound on one answer. */
export const RECONCILIATION_LIST_LIMIT = 50;

export interface ListedReconciliationItemDto {
  readonly id: string;
  readonly kind: string;
  readonly status: ReconciliationItemStatus;
  readonly difference: MoneyWire;
  readonly detected_at: string;
  readonly version: number;
  readonly payment_id: string | null;
  readonly payout_id: string | null;
  /** The company of an onboarding request whose answer was lost (G-COM-002-11 (b)). */
  readonly payee_organization_id: string | null;
  /** The provider's record its report is about; null when no report opened the item (G-COM-004-9). */
  readonly provider_record: {
    readonly reference: string | null;
    readonly amount: MoneyWire | null;
    readonly occurred_at: string;
  } | null;
}

export interface ReconciliationItemsDto {
  readonly items: readonly ListedReconciliationItemDto[];
  /** True when more open items exist than the answer lists. */
  readonly truncated: boolean;
}

export async function listReconciliationItems(
  runtime: CommerceRuntime,
  status: unknown,
): Promise<ReconciliationItemsDto> {
  if (status !== 'OPEN') throw requestInvalid(['status']);
  return requireDatabase(runtime).transaction(async (tx) => {
    const rows = await runtime.reconciliation.listOpenReconciliationItems(
      tx,
      RECONCILIATION_LIST_LIMIT + 1,
    );
    return Object.freeze({
      items: Object.freeze(
        rows
          .slice(0, RECONCILIATION_LIST_LIMIT)
          .map(({ item, payeeOrganizationId, providerRecord }) =>
            Object.freeze({
              id: item.id,
              kind: item.kind,
              status: item.status,
              difference: toWire(item.difference),
              detected_at: item.detectedAt.toISOString(),
              version: item.version,
              payment_id: item.paymentId,
              payout_id: item.payoutId,
              payee_organization_id: payeeOrganizationId,
              provider_record:
                providerRecord === null
                  ? null
                  : Object.freeze({
                      reference: providerRecord.reference,
                      amount: providerRecord.amount === null ? null : toWire(providerRecord.amount),
                      occurred_at: providerRecord.occurredAt.toISOString(),
                    }),
            }),
          ),
      ),
      truncated: rows.length > RECONCILIATION_LIST_LIMIT,
    });
  });
}
