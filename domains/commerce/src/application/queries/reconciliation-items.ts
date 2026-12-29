import { type MoneyWire, toWire } from '@fixora/money';

import type { ReconciliationItemStatus } from '../../domain/value-objects/vocabulary.js';
import { type CommerceRuntime, requestInvalid, requireDatabase } from '../commands/runtime.js';
import { UNREADABLE_EVENT_KIND } from '../commands/unreadable-events.js';

/**
 * `GetReconciliationStatus` (Commerce section 8; FIX-OPSW-008 S-1): the open reconciliation items,
 * oldest first, so a person can find what waits. An item names a payment, a payout, both or neither
 * (G-COM-004-9). Never the provider's reference nor who resolved an item; the provider's event ids only
 * where the item is about events nobody could read, because a person must look them up (G-COM-006-3). The route
 * authorised `payment.staff-read`.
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
  /** The events of an `UNREADABLE_PROVIDER_EVENT` item, oldest first; empty for any other (G-COM-006-3). */
  readonly unreadable_events: readonly {
    readonly event_id: string;
    readonly event_type: string;
    readonly provider_account: string;
  }[];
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
    const listed = rows.slice(0, RECONCILIATION_LIST_LIMIT);
    const events = await runtime.unreadableEvents.listUnreadableEvents(
      tx,
      listed.flatMap(({ item }) => (item.kind === UNREADABLE_EVENT_KIND ? [item.id] : [])),
    );
    return Object.freeze({
      items: Object.freeze(
        listed.map(({ item, payeeOrganizationId }) =>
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
            unreadable_events: Object.freeze(
              events
                .filter((event) => event.reconciliationItemId === item.id)
                .map((event) =>
                  Object.freeze({
                    event_id: event.eventId,
                    event_type: event.eventType,
                    provider_account: event.accountReference,
                  }),
                ),
            ),
          }),
        ),
      ),
      truncated: rows.length > RECONCILIATION_LIST_LIMIT,
    });
  });
}
