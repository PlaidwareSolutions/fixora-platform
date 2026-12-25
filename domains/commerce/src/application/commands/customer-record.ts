import { NEVER_CANCELLED, type ProviderCallContext } from '@fixora/platform-adapters';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { getContext } from '@fixora/platform-observability';
import {
  type PaymentCallResult,
  type RecordCallRequest,
  callPaymentProvider,
  confirmCreatedRecord,
  findCreatedRecord,
  isPaymentCallInRepeatWindow,
} from '@fixora/platform-payments';

import type { CustomerReferenceIntent, Payment } from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import { closeItem } from './advance.js';
import {
  ReferenceAlreadyStored,
  type ReferenceStanding,
  hasOpenConflict,
  openHeldItem,
  requireTimeOrAnswer,
  standingOf,
} from './held-asks.js';
import type { PaymentEntryRuntime } from './payment-entry.js';
import { reasonText } from './reason-text.js';
import {
  type UserActor,
  auditPayment,
  loadPayment,
  notParticipant,
  observed,
  organizationsOf,
  readId,
  requestInvalid,
  requireDatabase,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * `RecoverCustomerRecord` (G-COM-002-9; ADR-0019, amendment 2026-12-24, part B; test money only): the
 * provider's answer about a homeowner's customer record was lost, so that homeowner cannot enter a
 * card. A staff member looks for the record (`LOOK`), confirms the one that was found (`CONFIRM`), or
 * sends the same request again (`REPEAT`) while the provider still remembers it. It moves no money.
 *
 * Like `PreparePaymentEntry` it runs in short transactions of its own, and calls the provider outside
 * any (ADR-0019 PC-4). Nobody sees or types a provider reference.
 */
export const CUSTOMER_RECORD_ACTIONS = Object.freeze(['LOOK', 'CONFIRM', 'REPEAT'] as const);
export type CustomerRecordAction = (typeof CUSTOMER_RECORD_ACTIONS)[number];

export const CUSTOMER_RECORD_RESULTS = Object.freeze([
  /** One record carries the request's id; `provider_created_at` says when it was made. */
  'FOUND',
  /** None was found, which is no proof that none was made. */
  'NONE',
  /** More than one was found: nothing here settles that. */
  'SEVERAL',
  /**
   * One was found, but Fixora holds it for someone else, or another one for this homeowner. After
   * `REPEAT`: Fixora holds one for this homeowner, so nothing was sent.
   */
  'TAKEN',
  /** The provider's list could not be read to its end. */
  'UNREADABLE',
  /** The provider has answered meanwhile; `CONFIRM` or `REPEAT` records that answer and sends nothing. */
  'ANSWERED',
  /**
   * The request was not taken, so nothing was made. It may be repeated within the window; after it,
   * or at once when the provider refused, the item may be closed (`ResolveReconciliationItem`), and
   * the homeowner's next try asks anew.
   */
  'NOT_TAKEN',
  /** A request is on its way. */
  'IN_PROGRESS',
  /** The repeat's answer was lost too: it may be looked for, or repeated, again. */
  'STILL_UNCLEAR',
  /** The repeat was not taken; the first request is as unclear as before. It may be repeated again. */
  'REPEAT_NOT_TAKEN',
  /** The provider refused the repeat; the first request is as unclear as before. */
  'REPEAT_REFUSED',
  /** Two records were answered, or one that another request holds: a new item replaces this one. */
  'CONFLICT',
  /** The record is stored and the item closed: the homeowner can enter a card. */
  'RECORDED',
] as const);
export type CustomerRecordResult = (typeof CUSTOMER_RECORD_RESULTS)[number];

export interface RecoverCustomerRecordInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  readonly reconciliationItemId: unknown;
  readonly action: unknown;
  readonly reason: unknown;
  /** The item's version; required. The API reads it from the body, and the command compares it. */
  readonly expectedVersion: unknown;
  /** `CONFIRM` only: the time `LOOK` showed; none once the request has its answer (`ANSWERED`). */
  readonly providerCreatedAt?: unknown;
  /** The request's deadline: a call not yet sent when it passes is not sent. */
  readonly cancellation?: ProviderCallContext['cancellation'];
}

export interface CustomerRecordDto {
  readonly payment_id: string;
  readonly reconciliation_item_id: string;
  readonly result: CustomerRecordResult;
  readonly provider_created_at: string | null;
}

const NAME = 'RecoverCustomerRecord';
const KIND = 'PROVIDER_OUTCOME_UNKNOWN';

const notApplicable = (reason: string): AppError =>
  new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, { details: { reason } });

interface Recovery {
  readonly payment: Payment;
  readonly intent: CustomerReferenceIntent;
  readonly itemId: string;
  readonly call: RecordCallRequest;
}

/** The item is still open for an unclear request, and the request still has no result. */
async function requireOpen(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  itemId: string,
  operationId: string,
): Promise<CustomerReferenceIntent> {
  const intent = await runtime.customerReferences.lockIntent(tx, operationId);
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (intent === undefined) throw notApplicable('NOT_RECOVERABLE');
  if (intent.resolution !== null || item?.status !== 'OPEN') throw notApplicable('RESOLVED');
  // an answer in conflict, or an id used for another request, is not settled by looking again
  if (item.kind !== KIND) throw notApplicable('NOT_RECOVERABLE');
  return intent;
}

/** Checks everything, records who asks for what and why, and commits before any provider call. */
async function recordAsk(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  actor: UserActor,
  input: RecoverCustomerRecordInput,
  action: CustomerRecordAction,
  seenAt: Date | null,
  reason: string,
): Promise<Recovery> {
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
  const intent = await requireOpen(runtime, tx, itemId, operationId);
  if (action === 'REPEAT' && !(await isPaymentCallInRepeatWindow(tx, operationId))) {
    throw precondition('REPEAT_WINDOW_OVER');
  }
  if (action === 'CONFIRM' && seenAt === null) await requireTimeOrAnswer(tx, operationId);
  // the request is rebuilt from the ask's fixed row, so it is the identical one
  const payee = await runtime.payeeReferences.loadPayeeReferenceById(
    tx,
    intent.payeeProviderReferenceId,
  );
  if (payee === undefined) throw new Error(`${NAME}: the ask names no payee reference`);
  await auditPayment(runtime, tx, {
    actor,
    action: `payment.customer-reference.${action.toLowerCase()}`,
    before: payment,
    after: payment,
    reason,
    extra: { operation_id: operationId, reconciliation_item_id: itemId },
  });
  return {
    payment,
    intent,
    itemId,
    call: {
      operation: 'createCustomerReference',
      input: {
        operationId,
        customerId: intent.payerUserId,
        payeeReference: payee.providerPayeeReference,
      },
    },
  };
}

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

/** Stores the record once, ends the ask and closes the item under the person who acted. */
async function store(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  actor: UserActor,
  recovery: Recovery,
  reference: string,
): Promise<CustomerRecordResult> {
  const { payment, itemId } = recovery;
  const intent = await runtime.customerReferences.lockIntent(tx, recovery.intent.operationId);
  if (intent === undefined) throw new Error(`${NAME}: the ask is not recorded`);
  const now = await standing(runtime, tx, intent, reference);
  // a stored reference is never replaced nor stored twice. Or the request's own answer came after the
  // confirmation and named another record
  if (now === 'TAKEN' || (await hasOpenConflict(runtime, tx, intent.operationId))) {
    return conflict(runtime, tx, actor, recovery);
  }
  if (intent.resolution === null) {
    if (now === 'FREE') {
      await runtime.profiles.recordProfileReference(tx, {
        payerUserId: intent.payerUserId,
        provider: intent.provider,
        payeeOrganizationId: intent.payeeOrganizationId,
        providerCustomerReference: reference,
      });
    }
    await runtime.customerReferences.resolveIntent(
      tx,
      intent.operationId,
      'RECORDED',
      runtime.clock(),
    );
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.customer-reference.record',
      before: payment,
      after: payment,
      extra: { operation_id: intent.operationId, reconciliation_item_id: itemId },
    });
  } else if (now === 'FREE') {
    // the ask ended without this record
    return conflict(runtime, tx, actor, recovery);
  }
  await closeItem(runtime, tx, itemId, actor.userId);
  return 'RECORDED';
}

/** Two different answers: the item says so from now on, and this command no longer applies to it. */
async function conflict(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  actor: UserActor,
  { payment, intent, itemId }: Recovery,
): Promise<CustomerRecordResult> {
  // the ask's lock, as every path that opens or closes its items
  await runtime.customerReferences.lockIntent(tx, intent.operationId);
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item?.status === 'OPEN') {
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.customer-reference.conflict',
      before: payment,
      after: payment,
      extra: { operation_id: intent.operationId, reconciliation_item_id: itemId },
    });
  }
  await closeItem(runtime, tx, itemId, actor.userId);
  await openHeldItem(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', NAME);
  return 'CONFLICT';
}

/** What a settled call record says, applied; a call still open there is on its way. */
async function applySettled(
  runtime: PaymentEntryRuntime,
  database: Database,
  actor: UserActor,
  recovery: Recovery,
  result: PaymentCallResult,
): Promise<CustomerRecordResult> {
  if (result.status === 'SUCCEEDED') {
    return database.transaction((tx) =>
      store(runtime, tx, actor, recovery, result.providerReference),
    );
  }
  if (result.status !== 'NOT_APPLIED') return 'IN_PROGRESS';
  if (!result.retryable) {
    // refused at its only attempt: nothing was made, so the ask ends and a person closes the item
    await database.transaction(async (tx) => {
      const { operationId } = recovery.intent;
      const intent = await runtime.customerReferences.lockIntent(tx, operationId);
      if (intent?.resolution !== null) return;
      await runtime.customerReferences.resolveIntent(
        tx,
        operationId,
        'NOT_APPLIED',
        runtime.clock(),
      );
      await auditPayment(runtime, tx, {
        actor,
        action: 'payment.customer-reference.close',
        before: recovery.payment,
        after: recovery.payment,
        extra: { operation_id: operationId, reconciliation_item_id: recovery.itemId },
      });
    });
  }
  return 'NOT_TAKEN';
}

/** The time `LOOK` showed, as `CONFIRM` sends it back; `null` when it names none. */
function readTime(value: unknown): Date | null {
  if (value === undefined) return null;
  const time = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (!Number.isFinite(time.getTime())) throw requestInvalid(['provider_created_at']);
  return time;
}

export async function recoverCustomerRecordCommand(
  runtime: PaymentEntryRuntime,
  input: RecoverCustomerRecordInput,
): Promise<CustomerRecordDto> {
  const actor = userActor(input.actor, NAME);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, NAME, paymentId, async () => {
    const action = CUSTOMER_RECORD_ACTIONS.find((known) => known === input.action);
    if (action === undefined) throw requestInvalid(['action']);
    const seenAt = action === 'CONFIRM' ? readTime(input.providerCreatedAt) : null;
    const reason = reasonText(input.reason);
    if (input.expectedVersion === undefined) throw requestInvalid(['expected_version']);
    const providers = requireProviders(runtime);
    const database = requireDatabase(runtime);
    const recovery = await database.transaction((tx) =>
      recordAsk(runtime, tx, actor, input, action, seenAt, reason),
    );
    const { call, itemId, intent } = recovery;
    const { operationId } = intent;
    if (intent.provider !== providers.provider) throw notApplicable('NOT_RECOVERABLE');
    const context: ProviderCallContext = Object.freeze({
      correlationId: getContext()?.correlation_id ?? operationId,
      cancellation: input.cancellation ?? NEVER_CANCELLED,
    });
    const answered = (
      result: CustomerRecordResult,
      createdAt: Date | null = null,
    ): CustomerRecordDto =>
      Object.freeze({
        payment_id: paymentId,
        reconciliation_item_id: itemId,
        result,
        provider_created_at: createdAt?.toISOString() ?? null,
      });

    if (action === 'REPEAT') {
      let outcome;
      try {
        outcome = await callPaymentProvider(database, providers, call, context, {
          repeatUnclear: true,
          // the last moment before the send, under the ask's lock
          beforeSend: async (tx) => {
            await requireOpen(runtime, tx, itemId, operationId);
            if (!(await isPaymentCallInRepeatWindow(tx, operationId))) {
              throw precondition('REPEAT_WINDOW_OVER');
            }
            const own = await runtime.profiles.loadProfileReference(
              tx,
              intent.payerUserId,
              intent.provider,
              intent.payeeOrganizationId,
            );
            if (own !== undefined) throw new ReferenceAlreadyStored();
          },
        });
      } catch (error) {
        if (error instanceof ReferenceAlreadyStored) return answered('TAKEN');
        throw error;
      }
      switch (outcome.kind) {
        case 'MISMATCH':
          throw notApplicable('NOT_RECOVERABLE');
        case 'IN_PROGRESS':
          return answered('IN_PROGRESS');
        case 'RECONCILE':
          throw precondition('REPEAT_WINDOW_OVER');
        case 'RESULT':
          break;
      }
      if (outcome.conflict) {
        return answered(await database.transaction((tx) => conflict(runtime, tx, actor, recovery)));
      }
      if (outcome.result.status === 'UNKNOWN') {
        return answered(
          outcome.repeat === undefined ? 'STILL_UNCLEAR' : `REPEAT_${outcome.repeat}`,
        );
      }
      return answered(await applySettled(runtime, database, actor, recovery, outcome.result));
    }

    const options = {
      isHeld: async (tx: Transaction, reference: string) =>
        (await standing(runtime, tx, intent, reference)) === 'TAKEN',
    };
    if (seenAt !== null) {
      const confirmed = await confirmCreatedRecord(
        database,
        providers,
        call,
        seenAt,
        context,
        options,
      );
      if (confirmed.kind === 'RECORDED') {
        return answered(await applySettled(runtime, database, actor, recovery, confirmed.result));
      }
      return seen(confirmed.search, true);
    }
    return seen(
      await findCreatedRecord(database, providers, call, context, options),
      action === 'CONFIRM',
    );

    async function seen(
      search: Awaited<ReturnType<typeof findCreatedRecord>>,
      apply: boolean,
    ): Promise<CustomerRecordDto> {
      switch (search.kind) {
        case 'MISMATCH':
          throw notApplicable('NOT_RECOVERABLE');
        case 'FOUND':
          return answered('FOUND', search.occurredAt);
        case 'NOT_OPEN':
          if (search.result.status === 'SUCCEEDED' && !apply) return answered('ANSWERED');
          if (search.result.status === 'NOT_APPLIED' && !apply) return answered('NOT_TAKEN');
          if (search.conflict) {
            return answered(
              await database.transaction((tx) => conflict(runtime, tx, actor, recovery)),
            );
          }
          return answered(await applySettled(runtime, database, actor, recovery, search.result));
        default:
          return answered(search.kind);
      }
    }
  });
}
