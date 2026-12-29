import { zero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { UnreadableEvent } from '../../domain/aggregates/model.js';
import { PROVIDER_WEBHOOK_ACTOR } from './actors.js';
import { type CommerceRuntime, handOver } from './runtime.js';

/**
 * G-COM-006-3 (ADR-0021 SC-6): the payment provider sent an authentic event that the adapter cannot read.
 * A person is told, by its id, type and account; nothing is concluded from it and nothing moves.
 *
 * One open `UNREADABLE_PROVIDER_EVENT` item per provider lists such events, each event id once and ever. It
 * lists at most `UNREADABLE_EVENTS_PER_TYPE` of one type and `UNREADABLE_EVENTS_PER_ITEM` in all, so many
 * of one type cannot hide another and a flood fills neither the queue nor the table. What is not listed is
 * in the provider's own list and in the log. Once a person closes the item, the next new event opens one.
 */
export const UNREADABLE_EVENT_KIND = 'UNREADABLE_PROVIDER_EVENT';
export const UNREADABLE_EVENTS_PER_TYPE = 10;
export const UNREADABLE_EVENTS_PER_ITEM = 50;

/** `KNOWN`: a person was told of this event before. `NOT_LISTED`: the open item lists enough already. */
export type UnreadableEventOutcome = 'TOLD' | 'ADDED' | 'KNOWN' | 'NOT_LISTED';

/** In the receipt's transaction. The lock is taken only by an event that will be listed. */
export async function recordUnreadableEvent(
  runtime: CommerceRuntime,
  tx: Transaction,
  event: UnreadableEvent,
): Promise<UnreadableEventOutcome> {
  const { unreadableEvents } = runtime;
  const look = async () => {
    const place = await unreadableEvents.placeOfUnreadableEvent(tx, event);
    if (place.known) return 'KNOWN';
    return place.listed >= UNREADABLE_EVENTS_PER_ITEM ||
      place.listedOfType >= UNREADABLE_EVENTS_PER_TYPE
      ? 'NOT_LISTED'
      : place;
  };
  const before = await look();
  if (typeof before === 'string') return before;
  await unreadableEvents.lockUnreadableEvents(tx, event.provider);
  // whoever held the lock may have listed this event, filled the item or opened one
  const now = await look();
  if (typeof now === 'string') return now;
  // the item's version moves, so nobody closes it on a list that lacks this event; an item closed a
  // moment ago takes no more events
  if (now.openItemId !== undefined && (await unreadableEvents.touchOpenItem(tx, now.openItemId))) {
    await unreadableEvents.recordUnreadableEvent(tx, {
      ...event,
      reconciliationItemId: now.openItemId,
    });
    return 'ADDED';
  }
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: UNREADABLE_EVENT_KIND,
    // nothing is known of an amount
    difference: zero('USD'),
    detectedAt: runtime.clock(),
  });
  await unreadableEvents.recordUnreadableEvent(tx, { ...event, reconciliationItemId: item.id });
  await handOver(runtime, tx, 'ProcessProviderWebhook', [], PROVIDER_WEBHOOK_ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return 'TOLD';
}
