import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';

import type { CustomerReferenceIntent } from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { closeItem } from './advance.js';
import {
  ReferenceAlreadyStored,
  type ReferenceStanding,
  hasDifferentAnswers,
  replaceWithConflict,
  standingOf,
} from './held-asks.js';
import type { PaymentEntryRuntime } from './payment-entry.js';
import {
  type RecoverableAsk,
  type RecoveryInput,
  type RecoveryRequest,
  type RecoveryResult,
  notApplicable,
  readRecoveryRequest,
  recoverRecord,
  requireAllowedNow,
  requireRecoverable,
} from './record-recovery.js';
import {
  type UserActor,
  auditPayment,
  loadPayment,
  notParticipant,
  observed,
  organizationsOf,
  readId,
  requireDatabase,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * `RecoverCustomerRecord` (G-COM-002-9; ADR-0019, amendment 2026-12-24, part B; test money only): the
 * provider's answer about a homeowner's customer record was lost, so that homeowner cannot enter a
 * card. A staff member looks for the record, confirms it, or sends the same request again
 * (`record-recovery.ts`). It moves no money.
 *
 * Like `PreparePaymentEntry` it runs in short transactions of its own, and calls the provider outside
 * any (ADR-0019 PC-4). Nobody sees or types a provider reference.
 */
export interface RecoverCustomerRecordInput extends RecoveryInput {
  readonly paymentId: unknown;
}

export interface CustomerRecordDto {
  readonly payment_id: string;
  readonly reconciliation_item_id: string;
  readonly result: RecoveryResult;
  readonly provider_created_at: string | null;
}

const NAME = 'RecoverCustomerRecord';

/** How the reference stands to what is stored, with or without a provider call. */
async function standing(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  { payerUserId, provider, payeeOrganizationId }: CustomerReferenceIntent,
  reference: string,
): Promise<ReferenceStanding> {
  const { profiles } = runtime;
  const own = await profiles.loadProfileReference(tx, payerUserId, provider, payeeOrganizationId);
  const holder = await profiles.loadProfileByReference(tx, provider, reference);
  return standingOf(reference, own?.providerCustomerReference, holder !== undefined);
}

/** Checks everything, records who asks for what and why, and commits before any provider call. */
async function recordAsk(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  actor: UserActor,
  input: RecoverCustomerRecordInput,
  request: RecoveryRequest,
): Promise<RecoverableAsk> {
  const itemId = readId(input.reconciliationItemId, 'reconciliation_item_id');
  const payment = await loadPayment(runtime, tx, readId(input.paymentId, 'payment_id'));
  // never the payer and never a member of the company being paid, before the item is read
  if (actor.userId === payment.payerUserId) throw notParticipant();
  if ((await organizationsOf(runtime, actor.userId)).includes(payment.payeeOrganizationId)) {
    throw notParticipant();
  }
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item?.paymentId !== payment.id) throw new AppError(COMMERCE_RECONCILIATION_ITEM_NOT_FOUND);
  requireExpectedVersion(item.version, input.expectedVersion);
  const operationId = await runtime.reconciliation.operationOfItem(tx, itemId);
  if (operationId === undefined) throw notApplicable('NOT_RECOVERABLE');
  const intent = await runtime.customerReferences.lockIntent(tx, operationId);
  await requireRecoverable(runtime, tx, itemId, intent, request);
  if (intent === undefined) throw notApplicable('NOT_RECOVERABLE');
  await requireAllowedNow(tx, request, operationId);
  const payee = await runtime.payeeReferences.loadPayeeReferenceById(
    tx,
    intent.payeeProviderReferenceId,
  );
  if (payee === undefined) throw new Error(`${NAME}: the ask names no payee reference`);
  const write = async (inner: Transaction, step: string, reason?: string): Promise<void> => {
    await auditPayment(runtime, inner, {
      actor,
      action: `payment.customer-reference.${step}`,
      before: payment,
      after: payment,
      ...(reason === undefined ? {} : { reason }),
      extra: { operation_id: operationId, reconciliation_item_id: itemId },
    });
  };
  await write(tx, request.action.toLowerCase(), request.reason);
  const conflict = async (inner: Transaction): Promise<'CONFLICT'> => {
    await runtime.customerReferences.lockIntent(inner, operationId);
    return replaceWithConflict(runtime, inner, intent, itemId, actor.userId, NAME, () =>
      write(inner, 'conflict'),
    );
  };
  return Object.freeze({
    provider: intent.provider,
    call: {
      operation: 'createCustomerReference' as const,
      input: {
        operationId,
        customerId: intent.payerUserId,
        payeeReference: payee.providerPayeeReference,
      },
    },
    stillSendable: async (inner: Transaction) => {
      const now = await runtime.customerReferences.lockIntent(inner, operationId);
      await requireRecoverable(runtime, inner, itemId, now);
      const own = await runtime.profiles.loadProfileReference(
        inner,
        intent.payerUserId,
        intent.provider,
        intent.payeeOrganizationId,
      );
      if (own !== undefined) throw new ReferenceAlreadyStored();
    },
    isHeld: async (inner: Transaction, reference: string) =>
      (await standing(runtime, inner, intent, reference)) === 'TAKEN',
    store: async (inner: Transaction, reference: string) => {
      const stored = await storeOnce(runtime, inner, operationId, reference);
      if (stored === 'NOT_STORED') return conflict(inner);
      if (stored === 'ENDED') await write(inner, 'record');
      await closeItem(runtime, inner, itemId, actor.userId);
      return 'RECORDED' as const;
    },
    conflict,
    refused: async (inner: Transaction) => {
      const now = await runtime.customerReferences.lockIntent(inner, operationId);
      if (now?.resolution !== null) return;
      await runtime.customerReferences.resolveIntent(
        inner,
        operationId,
        'NOT_APPLIED',
        runtime.clock(),
      );
      await write(inner, 'close');
    },
  });
}

/**
 * Stores the reference and ends the ask, or says that another was answered or stored already: a
 * stored reference is never replaced nor stored twice.
 */
async function storeOnce(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  operationId: string,
  reference: string,
): Promise<'ENDED' | 'ENDED_BEFORE' | 'NOT_STORED'> {
  const intent = await runtime.customerReferences.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error(`${NAME}: the ask is not recorded`);
  const now = await standing(runtime, tx, intent, reference);
  // or the request's own answer came after the confirmation and named another record
  if (now === 'TAKEN' || (await hasDifferentAnswers(runtime, tx, operationId))) return 'NOT_STORED';
  if (intent.resolution !== null) return now === 'STORED' ? 'ENDED_BEFORE' : 'NOT_STORED';
  if (now === 'FREE') {
    await runtime.profiles.recordProfileReference(tx, {
      payerUserId: intent.payerUserId,
      provider: intent.provider,
      payeeOrganizationId: intent.payeeOrganizationId,
      providerCustomerReference: reference,
    });
  }
  await runtime.customerReferences.resolveIntent(tx, operationId, 'RECORDED', runtime.clock());
  return 'ENDED';
}

export async function recoverCustomerRecordCommand(
  runtime: PaymentEntryRuntime,
  input: RecoverCustomerRecordInput,
): Promise<CustomerRecordDto> {
  const actor = userActor(input.actor, NAME);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, NAME, paymentId, async () => {
    const request = readRecoveryRequest(input);
    requireProviders(runtime);
    const database = requireDatabase(runtime);
    const ask = await database.transaction((tx) => recordAsk(runtime, tx, actor, input, request));
    const outcome = await recoverRecord(runtime, database, ask, request, input.cancellation);
    return Object.freeze({
      payment_id: paymentId,
      reconciliation_item_id: readId(input.reconciliationItemId, 'reconciliation_item_id'),
      result: outcome.result,
      provider_created_at: outcome.providerCreatedAt?.toISOString() ?? null,
    });
  });
}
