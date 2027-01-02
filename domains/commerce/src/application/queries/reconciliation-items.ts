import { type MoneyWire, toWire } from '@fixora/money';
import { AppError } from '@fixora/platform-errors';
import { UNREADABLE_EVENT_ID_PATTERN } from '@fixora/platform-payments';

import type { ItemUnreadableEvent, LaterReports } from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import type { ReconciliationItemStatus } from '../../domain/value-objects/vocabulary.js';
import {
  type CommerceRuntime,
  readId,
  requestInvalid,
  requireDatabase,
} from '../commands/runtime.js';
import { type OutsideSettlementDto, outsideOfUnmatched } from './alert-view.js';
import { UNREADABLE_EVENT_KIND } from '../commands/unreadable-events.js';

/**
 * `GetReconciliationStatus` (Commerce section 8; FIX-OPSW-008 S-1): the open reconciliation items,
 * oldest first, a page at a time, so a person can find what waits. An item names a payment, a payout, both or neither
 * (G-COM-004-9). An item that a report of the provider opened names the provider's record and the
 * reported amount, so a person can find it there (G-COM-002-5). The provider's event ids are named only
 * where the item is about events nobody could read, because a person must look them up (G-COM-006-3). These
 * staff lists are the only answers that name a record or an event at the provider; the card entry names the
 * company's account. Never who resolved an item. The route authorised `payment.staff-read`.
 */

/** An engineering bound on one answer; `next_after` names where the next one starts. */
export const RECONCILIATION_LIST_LIMIT = 50;
/** What the list shows at once of the events nobody could read; `listUnreadableProviderEvents` has them all. */
export const UNREADABLE_EVENTS_SHOWN = Object.freeze({ perType: 10, perItem: 50 });
export const UNREADABLE_EVENTS_PAGE = 50;

/** An event of the provider nobody could read, for the person who looks it up there (G-COM-006-3). */
export interface UnreadableProviderEventDto {
  readonly event_id: string;
  readonly event_type: string;
  readonly provider_account: string;
  /** The company Fixora holds that account for; null when it holds none. */
  readonly payee_organization_id: string | null;
}

const toEvent = (event: ItemUnreadableEvent): UnreadableProviderEventDto =>
  Object.freeze({
    event_id: event.eventId,
    event_type: event.eventType,
    provider_account: event.accountReference,
    payee_organization_id: event.payeeOrganizationId,
  });

export interface ListedReconciliationItemDto {
  readonly id: string;
  readonly kind: string;
  readonly status: ReconciliationItemStatus;
  readonly difference: MoneyWire;
  readonly detected_at: string;
  readonly version: number;
  readonly payment_id: string | null;
  readonly payout_id: string | null;
  /**
   * The company an item without a payment is about: of an onboarding request whose answer was lost
   * (G-COM-002-11 (b)), of an account that is not active (G-COM-002-7), or whose account sent a payout
   * report that matches nothing (G-COM-002-20, part 3).
   */
  readonly payee_organization_id: string | null;
  /** Present when two people end the item here: a charge, refund or payout that no payment has. */
  readonly outside?: OutsideSettlementDto;
  /** Present when one person stated how the alert ended and another one is still to confirm it. */
  readonly waits_for_second_person?: true;
  /** That company has its account already, so nothing waits for the request. */
  readonly record_held: boolean;
  /**
   * Events of an `UNREADABLE_PROVIDER_EVENT` item, oldest first, at most `UNREADABLE_EVENTS_SHOWN`; empty
   * for any other (G-COM-006-3).
   */
  readonly unreadable_events: readonly UnreadableProviderEventDto[];
  /** How many such events the item holds. */
  readonly unreadable_events_total: number;
  /** The provider's record its report is about; null when no report opened the item (G-COM-004-9). */
  readonly provider_record: {
    readonly reference: string | null;
    readonly amount: MoneyWire | null;
    readonly occurred_at: string;
    /** Present when more reports of the same kind about the same record came: what the newest one says. */
    readonly later?: {
      readonly count: number;
      readonly outcome: 'CONFIRMED' | 'DECLINED' | 'UNKNOWN';
      readonly amount: MoneyWire | null;
      readonly occurred_at: string;
    };
  } | null;
}

export interface ReconciliationItemsDto {
  readonly items: readonly ListedReconciliationItemDto[];
  /** True when more open items exist than the answer lists. */
  readonly truncated: boolean;
  /** The `after` of the next page; null at the end. */
  readonly next_after: string | null;
}

const toLater = ({ count, outcome, amount, occurredAt }: LaterReports) =>
  Object.freeze({
    count,
    outcome,
    amount: amount === null ? null : toWire(amount),
    occurred_at: occurredAt.toISOString(),
  });

export async function listReconciliationItems(
  runtime: CommerceRuntime,
  status: unknown,
  from?: unknown,
): Promise<ReconciliationItemsDto> {
  if (status !== 'OPEN') throw requestInvalid(['status']);
  const after = from === undefined ? null : readId(from, 'after');
  return requireDatabase(runtime).transaction(async (tx) => {
    // an empty page would read as the end of the list, so an item nobody has is refused
    if (
      after !== null &&
      (await runtime.reconciliation.loadReconciliationItem(tx, after)) === undefined
    ) {
      throw requestInvalid(['after']);
    }
    const rows = await runtime.reconciliation.listOpenReconciliationItems(
      tx,
      RECONCILIATION_LIST_LIMIT + 1,
      after,
    );
    const listed = rows.slice(0, RECONCILIATION_LIST_LIMIT);
    const truncated = rows.length > RECONCILIATION_LIST_LIMIT;
    const events = await runtime.unreadableEvents.listUnreadableEvents(
      tx,
      listed.flatMap(({ item }) => (item.kind === UNREADABLE_EVENT_KIND ? [item.id] : [])),
      UNREADABLE_EVENTS_SHOWN,
    );
    const waiting = await runtime.settlements.waiting(
      tx,
      listed.map(({ item }) => item.id),
    );
    const outside = await outsideOfUnmatched(
      runtime,
      tx,
      listed.map(({ item }) => item),
      waiting,
    );
    const outsideOf = (id: string) => {
      const found = outside.get(id);
      return {
        ...(found === undefined ? {} : { outside: found }),
        ...(waiting.has(id) ? { waits_for_second_person: true as const } : {}),
      };
    };
    return Object.freeze({
      items: Object.freeze(
        listed.map(({ item, payeeOrganizationId, recordHeld, providerRecord }) =>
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
            ...outsideOf(item.id),
            record_held: recordHeld,
            provider_record:
              providerRecord === null
                ? null
                : Object.freeze({
                    reference: providerRecord.reference,
                    amount: providerRecord.amount === null ? null : toWire(providerRecord.amount),
                    occurred_at: providerRecord.occurredAt.toISOString(),
                    ...(providerRecord.later === null
                      ? {}
                      : { later: toLater(providerRecord.later) }),
                  }),
            unreadable_events: Object.freeze(
              events.filter((event) => event.reconciliationItemId === item.id).map(toEvent),
            ),
            unreadable_events_total:
              events.find((event) => event.reconciliationItemId === item.id)?.total ?? 0,
          }),
        ),
      ),
      truncated,
      next_after: truncated ? (listed.at(-1)?.item.id ?? null) : null,
    });
  });
}

export interface UnreadableProviderEventsDto {
  readonly events: readonly UnreadableProviderEventDto[];
  /** How many the item holds. */
  readonly total: number;
  /** The `after` of the next page; null at the end. */
  readonly next_after: string | null;
}

/**
 * `ListUnreadableProviderEvents` (G-COM-006-3): every event of one `UNREADABLE_PROVIDER_EVENT` item, open
 * or closed, oldest first, a page at a time. An item of another kind is not found.
 */
export async function listUnreadableProviderEvents(
  runtime: CommerceRuntime,
  input: { readonly reconciliationItemId: unknown; readonly after: unknown },
): Promise<UnreadableProviderEventsDto> {
  const reconciliationItemId = readId(input.reconciliationItemId, 'reconciliation_item_id');
  const after = input.after ?? null;
  if (after !== null && !(typeof after === 'string' && UNREADABLE_EVENT_ID_PATTERN.test(after))) {
    throw requestInvalid(['after']);
  }
  return requireDatabase(runtime).transaction(async (tx) => {
    const item = await runtime.reconciliation.loadReconciliationItem(tx, reconciliationItemId);
    if (item?.kind !== UNREADABLE_EVENT_KIND) {
      throw new AppError(COMMERCE_RECONCILIATION_ITEM_NOT_FOUND);
    }
    const page = (from: string | null, limit: number) =>
      runtime.unreadableEvents.pageUnreadableEvents(tx, {
        reconciliationItemId,
        after: from,
        limit,
      });
    const events = await page(after, UNREADABLE_EVENTS_PAGE);
    const last = events.at(-1);
    const more = last !== undefined && (await page(last.eventId, 1)).length > 0;
    return Object.freeze({
      events: Object.freeze(events.map(toEvent)),
      // an empty page says nothing of the total by itself
      total: last?.total ?? (await page(null, 1))[0]?.total ?? 0,
      next_after: more ? last.eventId : null,
    });
  });
}
