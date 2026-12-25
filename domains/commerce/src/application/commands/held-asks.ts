import { zero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type { CustomerReferenceIntentRepository } from '../../domain/aggregates/model.js';
import { PROVIDER_ANSWER_ACTOR } from './actors.js';
import { type ReconciliationKind, closeItem } from './advance.js';
import { type CommerceRuntime, handOver } from './runtime.js';

/**
 * A provider call that moves no money and whose outcome is not clear (FIX-COM-002 Part 15, plan
 * P15-D1 to P15-D4; G-COM-002-9, G-COM-002-11 (b); ADR-0019 PC-5): creating a payer's customer
 * reference, or a payee company's account. A read never settles one and nothing sends it again, so
 * its ask stays open and a person gets one reconciliation item.
 */

/** The kinds an unclear ask can be handed over as; one item per ask, whichever came first. */
const HELD_KINDS = Object.freeze([
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_ANSWER_CONFLICT',
  'PROVIDER_CALL_MISMATCH',
] as const satisfies readonly ReconciliationKind[]);
export type HeldKind = (typeof HELD_KINDS)[number];

/** The open item a person has for the ask, if any. */
export async function heldItemOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<string | undefined> {
  for (const kind of HELD_KINDS) {
    const id = await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, kind);
    if (id !== undefined) return id;
  }
  return undefined;
}

/** Whether a person already has the ask's two different answers. */
export const hasOpenConflict = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> =>
  (await runtime.reconciliation.findOpenItemOfOperation(
    tx,
    operationId,
    'PROVIDER_ANSWER_CONFLICT',
  )) !== undefined;

/**
 * Hands an unclear ask to a person, under the ask's lock the caller holds: one open item naming the
 * call's operation, announced in the item's transaction. An onboarding's item names no payment, which
 * version 2 of `RECONCILIATION_EXCEPTION_CREATED` carries (P15-D3; G-COM-004-9, G-COM-002-11 (b)).
 */
export async function openHeldItem(
  runtime: CommerceRuntime,
  tx: Transaction,
  ask: { readonly operationId: string; readonly paymentId: string | null },
  kind: HeldKind,
  operation: string,
): Promise<void> {
  // two different answers get their own item beside an open one about the lost answer: whoever is
  // storing a confirmed record at this moment closes that one (G-COM-002-9)
  const known =
    kind === 'PROVIDER_ANSWER_CONFLICT'
      ? await hasOpenConflict(runtime, tx, ask.operationId)
      : (await heldItemOf(runtime, tx, ask.operationId)) !== undefined;
  if (known) return;
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    ...(ask.paymentId === null ? {} : { paymentId: ask.paymentId }),
    // no money: the mismatch is not an amount
    difference: zero('USD'),
    detectedAt: runtime.clock(),
  });
  await runtime.reconciliation.recordItemOperation(tx, item.id, ask.operationId);
  await handOver(runtime, tx, operation, [], PROVIDER_ANSWER_ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
}

/**
 * The provider answered an ask with two different records (G-COM-002-9): the item a person worked on
 * closes under them, and a `PROVIDER_ANSWER_CONFLICT` item says so from now on. Under the ask's lock.
 */
export async function replaceWithConflict(
  runtime: CommerceRuntime,
  tx: Transaction,
  ask: { readonly operationId: string; readonly paymentId: string | null },
  itemId: string,
  resolvedByUserId: string,
  operation: string,
): Promise<'CONFLICT'> {
  await closeItem(runtime, tx, itemId, resolvedByUserId);
  await openHeldItem(runtime, tx, ask, 'PROVIDER_ANSWER_CONFLICT', operation);
  return 'CONFLICT';
}

export interface CustomerReferenceRuntime extends CommerceRuntime {
  readonly customerReferences: CustomerReferenceIntentRepository;
}
