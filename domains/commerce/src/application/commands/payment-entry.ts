import { NEVER_CANCELLED, type ProviderCallContext } from '@fixora/platform-adapters';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { getContext } from '@fixora/platform-observability';
import {
  type CallOutcome,
  type PaymentEntry,
  type RegisteredPaymentProviders,
  callPaymentProvider,
} from '@fixora/platform-payments';

import type {
  CustomerReferenceIntent,
  CustomerReferenceIntentRepository,
  Payment,
  PayeeReferenceRepository,
} from '../../domain/aggregates/model.js';
import {
  COMMERCE_PARTIES_UNAVAILABLE,
  COMMERCE_PAYEE_NOT_READY,
  COMMERCE_PAYMENT_ENTRY_HELD,
  COMMERCE_PAYMENT_ENTRY_UNAVAILABLE,
  COMMERCE_PAYMENT_METHOD_NOT_READY,
} from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_WRITE_CONFLICT } from '../../domain/errors/commerce-errors.js';
import { requireState } from '../../domain/state-machines/common.js';
import { needsActivePayee, prepareHoldRaise } from './hold-raise.js';
import { isPayeeReadyForHold } from './payee-status.js';
import {
  type HeldKind,
  conflictWasClosed,
  endSpareAsk,
  heldItemOf,
  openHeldItem,
} from './held-asks.js';
import {
  type CommerceRuntime,
  type UserActor,
  approvedPriceOf,
  auditPayment,
  loadPayment,
  notParticipant,
  observed,
  readId,
  requireDatabase,
  requireProviders,
  userActor,
} from './runtime.js';
import { untakenHoldsNeedReview } from './untaken-holds.js';

/**
 * `PreparePaymentEntry` (G-COM-002-1; `docs/implementation/G-COM-002-1-plan.md`, D-1 to D-10): the
 * payer of a `CREATED` payment, or of one that needs a new hold, asks for the provider's card entry. The payer's customer reference
 * is reused, or created once on the payee's provider account (ADR-0021 SC-2 option A, direct
 * charges; SC-3 item 1), and a fresh payment entry is made for it. Nothing here runs in a caller's
 * transaction: the command opens short transactions of its own (each writes `commerce` and the
 * `platform` audit only, ADR-0011 T1), and each provider call runs through `callPaymentProvider`
 * outside any transaction (ADR-0019 PC-4), after its ask is committed. The answer carries what card
 * entry needs and nothing else: never the customer reference, the entry reference or a secret key.
 * The provider's public browser key (FIX-HO-013 Part 2, P2-1) is answered for hosted fields only; it
 * is a composition value, never stored, logged or audited here.
 */

/** What the entry command needs beyond the payment runtime. */
export interface PaymentEntryRuntime extends CommerceRuntime {
  readonly customerReferences: CustomerReferenceIntentRepository;
  readonly payeeReferences: PayeeReferenceRepository;
  /**
   * The provider's public browser key the hosted fields are opened with (FIX-HO-013 P2-1), from the
   * deployable's composition; absent with the scripted provider. Never a secret key.
   */
  readonly entryClientKey?: string | undefined;
}

export interface PreparePaymentEntryInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  /** The request's deadline: a call not yet sent when it passes is not sent (ADR-0019 PC-3). */
  readonly cancellation?: ProviderCallContext['cancellation'];
}

/**
 * The card entry as the client receives it (plan D-5): one shape for both kinds, the fields of the
 * other kind null (the contract's response check has no `oneOf`).
 */
export interface PaymentEntryView {
  readonly kind: PaymentEntry['kind'];
  /** Hosted fields: the provider's short-lived client handle; never a secret key. Else null. */
  readonly handle: string | null;
  /** Hosted fields: the provider account the entry belongs to (direct charges), or null. */
  readonly provider_account: string | null;
  /** Hosted fields: the provider's public browser key (never a secret key), or null. Else null. */
  readonly client_key: string | null;
  /** Hosted page: the provider's https address. Else null. */
  readonly url: string | null;
  readonly valid_until: string;
}

export interface PaymentEntryDto {
  readonly payment_id: string;
  readonly provider: string;
  readonly entry: PaymentEntryView;
}

const unavailable = (): AppError => new AppError(COMMERCE_PAYMENT_ENTRY_UNAVAILABLE);
const held = (): AppError => new AppError(COMMERCE_PAYMENT_ENTRY_HELD);

/** Card entry serves a payment that waits for its first hold (plan D-7), or for a new one (`checkedPayment`). */
const ENTRY_STATES: readonly string[] = Object.freeze(['CREATED']);

function contextOf(
  operationId: string,
  cancellation: ProviderCallContext['cancellation'] | undefined,
): ProviderCallContext {
  return Object.freeze({
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: cancellation ?? NEVER_CANCELLED,
  });
}

/** Logs a provider outcome by code only: never a reference, a handle, an address or an id. */
function warn(runtime: CommerceRuntime, message: string, code: string): void {
  try {
    runtime.logger.warn(message, { operation: 'PreparePaymentEntry', outcome: code });
  } catch {
    // telemetry never fails the work
  }
}

/** The payment, checked for this payer, provider and state (plan D-7), in a read-only transaction. */
async function checkedPayment(
  runtime: PaymentEntryRuntime,
  database: Database,
  providers: RegisteredPaymentProviders,
  actor: UserActor,
  paymentId: string,
): Promise<{ readonly payment: Payment; readonly asksCompany: boolean }> {
  const payment = await database.transaction((tx) => loadPayment(runtime, tx, paymentId));
  // the actor first: a caller who is not the payer learns nothing more than an unknown id gives
  if (payment.payerUserId !== actor.userId) throw notParticipant();
  if (payment.provider !== providers.provider) {
    throw new AppError(COMMERCE_PAYMENT_METHOD_NOT_READY);
  }
  if (payment.state === 'AUTHORIZED') {
    // ADR-0023 RH-11: another card, for a new hold. Every refusal of that ask is the answer here as well
    const asked = await database.transaction((tx) =>
      prepareHoldRaise(runtime, tx, { payment, actor, otherCard: true }),
    );
    return { payment, asksCompany: needsActivePayee(asked) };
  }
  requireState(payment.state, ENTRY_STATES, 'preparePaymentEntry');
  // G-COM-002-2: no card is asked for while a hold for it would be refused
  if (await database.transaction((tx) => untakenHoldsNeedReview(runtime, tx, payment))) {
    throw held();
  }
  return { payment, asksCompany: true };
}

type Asked =
  | { readonly kind: 'HELD' }
  | {
      readonly kind: 'RECORDED';
      readonly customerReference: string;
      /** An older ask of this payer that is still open: it is ended, never sent. */
      readonly spare?: string;
    }
  | {
      readonly kind: 'ASK';
      readonly intent: CustomerReferenceIntent;
      readonly payeeReference: string;
    };

/**
 * The payer's recorded customer reference for this payee, or the open ask to create it (recorded
 * now if none is open), committed before any call (ADR-0019 PC-4; plan D-3). A payee with no
 * recorded provider reference cannot be paid at this provider: refused before anything is written.
 */
async function recordedOrAsked(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  actor: UserActor,
  payment: Payment,
): Promise<Asked> {
  // One request for this payer and company at a time, before anything is read: the unique key of open asks does
  // not stop one whose reads are older than another request's whole ask, call and record.
  await runtime.customerReferences.lockAsks(
    tx,
    payment.payerUserId,
    payment.provider,
    payment.payeeOrganizationId,
  );
  // The open ask is read BEFORE the recorded reference. Each statement reads its own snapshot, and
  // a concurrent request records the reference and resolves the ask in one commit: read the other
  // way round, a request could miss the reference (not yet committed) and then miss the ask (just
  // resolved), record a second ask and create a second customer at the provider. In this order, an
  // ask that is no longer open means the later read sees its reference.
  let intent = await runtime.customerReferences.loadOpenIntent(
    tx,
    payment.payerUserId,
    payment.provider,
    payment.payeeOrganizationId,
  );
  const profile = await runtime.profiles.loadProfileReference(
    tx,
    payment.payerUserId,
    payment.provider,
    payment.payeeOrganizationId,
  );
  if (profile !== undefined) {
    return {
      kind: 'RECORDED',
      customerReference: profile.providerCustomerReference,
      ...(intent === undefined ? {} : { spare: intent.operationId }),
    };
  }
  if (intent === undefined) {
    // the last ask's own late rejection closed it while a person has its item (P15-D2): no new ask
    // until that person closes the item
    const last = await runtime.customerReferences.loadLastIntent(
      tx,
      payment.payerUserId,
      payment.provider,
      payment.payeeOrganizationId,
    );
    if (last !== undefined && (await heldItemOf(runtime, tx, last.operationId)) !== undefined) {
      return { kind: 'HELD' };
    }
    const payee = await runtime.payeeReferences.loadPayeeReference(
      tx,
      payment.payeeOrganizationId,
      payment.provider,
    );
    if (payee === undefined) throw new AppError(COMMERCE_PARTIES_UNAVAILABLE);
    intent = await runtime.customerReferences.recordIntent(tx, {
      operationId: runtime.newId(),
      payerUserId: payment.payerUserId,
      provider: payment.provider,
      payeeOrganizationId: payment.payeeOrganizationId,
      payeeProviderReferenceId: payee.id,
      paymentId: payment.id,
      askedAt: runtime.clock(),
    });
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.customer-reference.ask',
      before: payment,
      after: payment,
      extra: { operation_id: intent.operationId },
    });
  }
  // a person already has this ask (P15-D2): nothing is sent, and no replay of the call record
  // records a reference behind their back (ADR-0019 PC-9). Only the call's own late answer does.
  if ((await heldItemOf(runtime, tx, intent.operationId)) !== undefined) return { kind: 'HELD' };
  // the request is rebuilt from the ask's fixed row, so a re-claim is the identical request (PC-3)
  const payee = await runtime.payeeReferences.loadPayeeReferenceById(
    tx,
    intent.payeeProviderReferenceId,
  );
  if (payee === undefined) throw new Error('PreparePaymentEntry: the ask names no payee reference');
  return { kind: 'ASK', intent, payeeReference: payee.providerPayeeReference };
}

/** Ends the ask of a payer whose recorded customer reference is another one; see `endSpareAsk`. */
async function endSpare(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  actor: UserActor,
  payment: Payment,
  intent: CustomerReferenceIntent,
  recorded: string,
): Promise<void> {
  await endSpareAsk(runtime, tx, intent, recorded, 'PreparePaymentEntry', async (resolution) => {
    const { operationId } = intent;
    await runtime.customerReferences.resolveIntent(tx, operationId, resolution, runtime.clock());
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.customer-reference.close',
      before: payment,
      after: payment,
      extra: { operation_id: operationId },
    });
  });
}

/** Writes the answered reference once, under the ask's lock, and resolves the ask (plan D-3, D-8). */
async function recordReference(
  runtime: PaymentEntryRuntime,
  tx: Transaction,
  actor: UserActor,
  payment: Payment,
  operationId: string,
  customerReference: string,
): Promise<string> {
  const intent = await runtime.customerReferences.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error('PreparePaymentEntry: the ask is not recorded');
  const profile = await runtime.profiles.loadProfileReference(
    tx,
    intent.payerUserId,
    intent.provider,
    intent.payeeOrganizationId,
  );
  if (profile !== undefined && profile.providerCustomerReference !== customerReference) {
    // an older version of the server recorded another customer meanwhile: that one stays the payer's
    await endSpare(runtime, tx, actor, payment, intent, profile.providerCustomerReference);
    return profile.providerCustomerReference;
  }
  if (intent.resolution === null) {
    await runtime.profiles.recordProfileReference(tx, {
      payerUserId: intent.payerUserId,
      provider: intent.provider,
      payeeOrganizationId: intent.payeeOrganizationId,
      providerCustomerReference: customerReference,
    });
    await runtime.customerReferences.resolveIntent(tx, operationId, 'RECORDED', runtime.clock());
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.customer-reference.record',
      before: payment,
      after: payment,
      extra: { operation_id: operationId },
    });
    return customerReference;
  }
  // a concurrent request recorded it first under the same ask: the record holds the same reference
  if (intent.resolution !== 'RECORDED' || profile === undefined) {
    throw new Error('PreparePaymentEntry: a succeeded ask is resolved without its reference');
  }
  return profile.providerCustomerReference;
}

/** Hands the unclear ask to a person (P15-D1) and answers the payer's refusal. */
async function handToPerson(
  runtime: PaymentEntryRuntime,
  database: Database,
  operationId: string,
  kind: HeldKind,
): Promise<AppError> {
  warn(runtime, 'commerce: a customer-reference call waits for a person', kind);
  return database.transaction(async (tx) => {
    const intent = await runtime.customerReferences.lockIntent(tx, operationId);
    if (intent === undefined) throw new Error('PreparePaymentEntry: the ask is not recorded');
    // resolved meanwhile by another request: a retry reads how. Two different answers still reach a
    // person: the provider made two records (G-COM-002-9)
    if (
      intent.resolution !== null &&
      (kind !== 'PROVIDER_ANSWER_CONFLICT' || (await conflictWasClosed(runtime, tx, operationId)))
    ) {
      return unavailable();
    }
    await openHeldItem(runtime, tx, intent, kind, 'PreparePaymentEntry');
    return held();
  });
}

/**
 * The payer's customer reference at the provider for the payment's payee (plan D-3): reused when
 * recorded; otherwise the open ask is sent (or re-claimed) through the provider-call record and its
 * answer recorded. An unavailable call leaves the ask open for the next request's next attempt; a
 * rejected one closes it; an unclear one, or one in flight past its lease, holds the payer until a
 * person acts (PC-5: nothing is sent again).
 */
async function customerReferenceOf(
  runtime: PaymentEntryRuntime,
  database: Database,
  providers: RegisteredPaymentProviders,
  actor: UserActor,
  payment: Payment,
  cancellation: ProviderCallContext['cancellation'] | undefined,
): Promise<string> {
  let asked: Asked;
  try {
    asked = await database.transaction((tx) => recordedOrAsked(runtime, tx, actor, payment));
  } catch (error) {
    // another request recorded the open ask without the lock (an older version): this one takes that ask
    if (!isAppError(error) || error.code !== COMMERCE_WRITE_CONFLICT.code) throw error;
    asked = await database.transaction((tx) => recordedOrAsked(runtime, tx, actor, payment));
  }
  if (asked.kind === 'RECORDED') {
    const { spare, customerReference } = asked;
    if (spare !== undefined) {
      await database.transaction(async (tx) => {
        const intent = await runtime.customerReferences.lockIntent(tx, spare);
        if (intent === undefined) throw new Error('PreparePaymentEntry: the ask is not recorded');
        await endSpare(runtime, tx, actor, payment, intent, customerReference);
      });
    }
    return customerReference;
  }
  if (asked.kind === 'HELD') throw held();
  const { operationId } = asked.intent;
  const outcome: CallOutcome = await callPaymentProvider(
    database,
    providers,
    {
      operation: 'createCustomerReference',
      input: { operationId, customerId: payment.payerUserId, payeeReference: asked.payeeReference },
    },
    contextOf(operationId, cancellation),
    {
      // a person may have ended the ask since it was read (`mayEndUntaken`): nothing goes out then
      beforeSend: async (tx) => {
        const intent = await runtime.customerReferences.lockIntent(tx, operationId);
        if (intent?.resolution !== null) throw unavailable();
      },
    },
  );
  switch (outcome.kind) {
    case 'MISMATCH':
      // the id is claimed with another request: nothing was sent now, but that one may have acted
      throw await handToPerson(runtime, database, operationId, 'PROVIDER_CALL_MISMATCH');
    case 'IN_PROGRESS':
      throw unavailable();
    case 'RECONCILE':
      throw await handToPerson(runtime, database, operationId, 'PROVIDER_OUTCOME_UNKNOWN');
    case 'RESULT':
      break;
  }
  const { result } = outcome;
  if (result.status === 'SUCCEEDED' && !outcome.conflict) {
    return database.transaction((tx) =>
      recordReference(runtime, tx, actor, payment, operationId, result.providerReference),
    );
  }
  if (result.status === 'NOT_APPLIED') {
    if (!result.retryable) {
      // the provider refused and did not act: the ask closes and a later request asks anew
      await database.transaction(async (tx) => {
        const intent = await runtime.customerReferences.lockIntent(tx, operationId);
        if (intent?.resolution === null) {
          await runtime.customerReferences.resolveIntent(
            tx,
            operationId,
            'NOT_APPLIED',
            runtime.clock(),
          );
        }
      });
    }
    warn(runtime, 'commerce: a customer-reference call was not taken', result.code);
    throw unavailable();
  }
  if (result.status === 'SUCCEEDED') {
    // ADR-0019 PC-9: the provider's answer disagrees with the call record's own; a person decides
    throw await handToPerson(runtime, database, operationId, 'PROVIDER_ANSWER_CONFLICT');
  }
  throw await handToPerson(runtime, database, operationId, 'PROVIDER_OUTCOME_UNKNOWN');
}

function viewOf(entry: PaymentEntry, clientKey: string | undefined): PaymentEntryView {
  if (entry.kind === 'PROVIDER_HOSTED_FIELDS') {
    return Object.freeze({
      kind: entry.kind,
      handle: entry.clientToken,
      provider_account: entry.accountReference,
      client_key: clientKey ?? null,
      url: null,
      valid_until: entry.expiresAt.toISOString(),
    });
  }
  return Object.freeze({
    kind: entry.kind,
    handle: null,
    provider_account: null,
    client_key: null,
    url: entry.url,
    valid_until: entry.expiresAt.toISOString(),
  });
}

/** `PreparePaymentEntry`: the payer's card entry for one payment (plan D-1). */
export async function preparePaymentEntryCommand(
  runtime: PaymentEntryRuntime,
  input: PreparePaymentEntryInput,
): Promise<PaymentEntryDto> {
  const name = 'PreparePaymentEntry';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const providers = requireProviders(runtime);
    const database = requireDatabase(runtime);
    const { payment, asksCompany } = await checkedPayment(
      runtime,
      database,
      providers,
      actor,
      paymentId,
    );
    // FIX-SVC-006 hand-off: no customer for a work order that can no longer be charged
    await approvedPriceOf(runtime, payment.workOrderId, payment.currency);
    // G-COM-002-7: no card is asked for while the company could not be paid; a person is told first
    if (asksCompany && !(await isPayeeReadyForHold(runtime, payment, name, input.cancellation))) {
      throw new AppError(COMMERCE_PAYEE_NOT_READY);
    }
    const customerReference = await customerReferenceOf(
      runtime,
      database,
      providers,
      actor,
      payment,
      input.cancellation,
    );
    // PC-1, PC-8: one new entry per request; its handle is never stored, so never replayed
    const operationId = runtime.newId();
    const outcome = await callPaymentProvider(
      database,
      providers,
      {
        operation: 'createPaymentEntry',
        input: { operationId, customerReference, currency: payment.currency },
      },
      contextOf(operationId, input.cancellation),
    );
    if (
      outcome.kind === 'RESULT' &&
      outcome.result.status === 'SUCCEEDED' &&
      outcome.result.operation === 'createPaymentEntry' &&
      outcome.result.answer !== null
    ) {
      return Object.freeze({
        payment_id: payment.id,
        provider: providers.provider,
        entry: viewOf(outcome.result.answer as PaymentEntry, runtime.entryClientKey),
      });
    }
    warn(
      runtime,
      'commerce: a payment entry was not made',
      outcome.kind === 'RESULT' ? outcome.result.status : outcome.kind,
    );
    throw unavailable();
  });
}
