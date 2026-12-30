import { zero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { UnreadableEvent } from '../../domain/aggregates/model.js';
import { PROVIDER_WEBHOOK_ACTOR } from './actors.js';
import { type CommerceRuntime, handOver } from './runtime.js';

/**
 * G-COM-006-3 (ADR-0021 SC-6): the payment provider sent an authentic event that the adapter cannot read.
 * A person is told, by its id, type and account; nothing is concluded from it and nothing moves.
 *
 * One open `UNREADABLE_PROVIDER_EVENT` item per provider holds such events. EVERY event is kept with the
 * item, once and ever, and moves the item's version: the provider is answered 2xx and does not send it
 * again, so one that is not kept would reach nobody. Only what the staff list shows at once is bounded
 * (`UNREADABLE_EVENTS_SHOWN`). Once a person closes the item, the next new event opens one.
 */
export const UNREADABLE_EVENT_KIND = 'UNREADABLE_PROVIDER_EVENT';

/** `KNOWN`: the event is already with an item, open or closed. */
export type UnreadableEventOutcome = 'TOLD' | 'ADDED' | 'KNOWN';

/** In the receipt's transaction. The lock is taken only by an event that is new. */
export async function recordUnreadableEvent(
  runtime: CommerceRuntime,
  tx: Transaction,
  event: UnreadableEvent,
): Promise<UnreadableEventOutcome> {
  const { unreadableEvents } = runtime;
  if ((await unreadableEvents.placeOfUnreadableEvent(tx, event)).known) return 'KNOWN';
  await unreadableEvents.lockUnreadableEvents(tx, event.provider);
  // whoever held the lock may have kept this event or opened an item
  const now = await unreadableEvents.placeOfUnreadableEvent(tx, event);
  if (now.known) return 'KNOWN';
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
