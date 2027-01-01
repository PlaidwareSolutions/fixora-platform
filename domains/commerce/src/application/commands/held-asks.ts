import { zero } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import {
  hasUncomparedRecord,
  isPaymentCallInRepeatWindow,
  markRecordsCompared,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  CustomerReferenceIntent,
  CustomerReferenceIntentRepository,
  Payment,
} from '../../domain/aggregates/model.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { PROVIDER_ANSWER_ACTOR } from './actors.js';
import { type ReconciliationKind, closeItem } from './advance.js';
import {
  type CommerceRuntime,
  type UserActor,
  auditPayment,
  handOver,
  requestInvalid,
} from './runtime.js';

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
 * Whether the ask has two different answers: a person has them, or the second one is saved and nobody
 * was told yet, because a server stopped (G-COM-002-28). No reference is stored for it then.
 */
export const hasDifferentAnswers = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> =>
  (await hasOpenConflict(runtime, tx, operationId)) || (await hasUncomparedRecord(tx, operationId));

/** Whether a person was told of every different answer and closed the item: nothing is opened again. */
export const conflictWasClosed = async (
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> =>
  !(await hasDifferentAnswers(runtime, tx, operationId)) &&
  runtime.reconciliation.hasItemOfOperation(tx, operationId, 'PROVIDER_ANSWER_CONFLICT');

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
  actor: CommerceEventActor = PROVIDER_ANSWER_ACTOR,
): Promise<void> {
  // whoever tells a person deals with every different answer saved until now, in the same transaction
  if (kind === 'PROVIDER_ANSWER_CONFLICT') await markRecordsCompared(tx, ask.operationId);
  // two different answers get their own item beside an open one about the lost answer: whoever is
  // storing a confirmed record at this moment closes that one (G-COM-002-9)
  const known =
    kind === 'PROVIDER_ANSWER_CONFLICT'
      ? await hasOpenConflict(runtime, tx, ask.operationId)
      : (await heldItemOf(runtime, tx, ask.operationId)) !== undefined;
  if (known) return;
  await openItemOfAsk(runtime, tx, ask, kind, operation, actor);
}

async function openItemOfAsk(
  runtime: CommerceRuntime,
  tx: Transaction,
  ask: { readonly operationId: string; readonly paymentId: string | null },
  kind: HeldKind | typeof SPARE_KIND,
  operation: string,
  actor: CommerceEventActor,
): Promise<void> {
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    ...(ask.paymentId === null ? {} : { paymentId: ask.paymentId }),
    // no money: the mismatch is not an amount
    difference: zero('USD'),
    detectedAt: runtime.clock(),
  });
  await runtime.reconciliation.recordItemOperation(tx, item.id, ask.operationId);
  await handOver(runtime, tx, operation, [], actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
}

/**
 * A spare customer record or account may stand at the provider. Not one of `HELD_KINDS`: the party has its
 * reference, so nothing waits for this item, neither a card nor a new setup address.
 */
const SPARE_KIND = 'CONFIRMATION_REQUIRED' satisfies ReconciliationKind;

/**
 * Ends an ask of a party whose reference is recorded already under another ask, as an older version of the
 * server can leave it: the recorded one stays the party's, and this ask is never sent again. When the provider
 * made a second one, or nobody knows, a person hears of it once. A call that may still be answered is left
 * alone (`false`): its own request comes here with the answer. Under the ask's lock, which a send takes too. `end`
 * writes the resolution and its audit row.
 */
export async function endSpareAsk(
  runtime: CommerceRuntime,
  tx: Transaction,
  ask: {
    readonly operationId: string;
    readonly paymentId: string | null;
    readonly resolution: string | null;
  },
  recorded: string,
  operation: string,
  end: (resolution: 'RECORDED' | 'NOT_APPLIED') => Promise<void>,
): Promise<boolean> {
  const { operationId } = ask;
  if ((await readPaymentCallStanding(tx, operationId))?.answerExpected === true) return false;
  const call = await readPaymentCall(tx, operationId);
  const untaken = call === undefined || call.status === 'NOT_APPLIED';
  if (ask.resolution === null) await end(untaken ? 'NOT_APPLIED' : 'RECORDED');
  if (untaken || (call.status === 'SUCCEEDED' && call.providerReference === recorded)) return true;
  // the saved-answers sweep tells a person of two answers to one ask (G-COM-002-28)
  if (await hasUncomparedRecord(tx, operationId)) return true;
  for (const kind of [SPARE_KIND, ...HELD_KINDS]) {
    if (await runtime.reconciliation.hasItemOfOperation(tx, operationId, kind)) return true;
  }
  await openItemOfAsk(runtime, tx, ask, SPARE_KIND, operation, PROVIDER_ANSWER_ACTOR);
  return true;
}

/**
 * The provider answered an ask with two different records (G-COM-002-9): the item a person worked on
 * closes under them, and a `PROVIDER_ANSWER_CONFLICT` item says so from now on. Under the ask's lock.
 * `audit` says so once, by whoever closed the item.
 */
export async function replaceWithConflict(
  runtime: CommerceRuntime,
  tx: Transaction,
  ask: { readonly operationId: string; readonly paymentId: string | null },
  itemId: string,
  resolvedByUserId: string,
  operation: string,
  audit: () => Promise<void>,
): Promise<'CONFLICT'> {
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item?.status === 'OPEN') await audit();
  await closeItem(runtime, tx, itemId, resolvedByUserId);
  await openHeldItem(runtime, tx, ask, 'PROVIDER_ANSWER_CONFLICT', operation);
  return 'CONFLICT';
}

/**
 * Whether an ask with an open item about its lost answer may end by closing that item: the call record
 * says since then that the provider took none of its attempts (a repeat of an unclear one never says
 * that), so nothing was made and the next request may ask anew. While the provider still remembers the
 * id, sending the same request again is the safer way, so a request that may be sent again does not
 * end yet; one that the provider refused is never sent again, and ends at once. Under the ask's lock,
 * which a send takes too, just before it goes out.
 */
export async function mayEndUntaken(
  runtime: CommerceRuntime,
  tx: Transaction,
  itemId: string,
  operationId: string,
): Promise<boolean> {
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item?.kind !== 'PROVIDER_OUTCOME_UNKNOWN') return false;
  const call = await readPaymentCall(tx, operationId);
  if (call?.status !== 'NOT_APPLIED') return false;
  return !call.retryable || !(await isPaymentCallInRepeatWindow(tx, operationId));
}

/**
 * Thrown just before a repeat goes out: a reference is stored for this party already, without a
 * provider call. The repeat could only make another one, so nothing is sent.
 */
export class ReferenceAlreadyStored extends Error {
  override readonly name = 'ReferenceAlreadyStored';
}

/**
 * A confirmation names the time a person was shown. Without one there is nothing to compare, so it is
 * taken only when the request has its answer meanwhile: nothing is looked for then, and the call's own
 * record says what is stored or ended. This has no time limit, unlike a repeat.
 */
export async function requireTimeOrAnswer(tx: Transaction, operationId: string): Promise<void> {
  const status = (await readPaymentCall(tx, operationId))?.status;
  if (status !== 'SUCCEEDED' && status !== 'NOT_APPLIED') {
    throw requestInvalid(['provider_created_at']);
  }
}

/**
 * How an answered reference stands to what Commerce holds, however that was recorded: nothing
 * (`FREE`), the same reference for the same party (`STORED`), or something it must not touch: another
 * reference of that party, or this one for another party (`TAKEN`).
 */
export type ReferenceStanding = 'FREE' | 'STORED' | 'TAKEN';
export function standingOf(
  reference: string,
  own: string | undefined,
  heldByAnyone: boolean,
): ReferenceStanding {
  if (own !== undefined) return own === reference ? 'STORED' : 'TAKEN';
  return heldByAnyone ? 'TAKEN' : 'FREE';
}

export interface CustomerReferenceRuntime extends CommerceRuntime {
  readonly customerReferences: CustomerReferenceIntentRepository;
}

/** `endSpareAsk` of a payer whose recorded customer reference is `recorded`; `payment` is the one audited. */
export const endSpareCustomerAsk = async (
  runtime: CustomerReferenceRuntime,
  tx: Transaction,
  actor: UserActor,
  payment: Payment,
  ask: CustomerReferenceIntent,
  recorded: string,
  operation: string,
): Promise<boolean> =>
  endSpareAsk(runtime, tx, ask, recorded, operation, async (resolution) => {
    const { operationId } = ask;
    await runtime.customerReferences.resolveIntent(tx, operationId, resolution, runtime.clock());
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.customer-reference.close',
      before: payment,
      after: payment,
      extra: { operation_id: operationId },
    });
  });
