import { type Money, money, subtract } from '@fixora/money';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { getContext } from '@fixora/platform-observability';
import {
  type CallOutcome,
  type PaymentCallRequest,
  type PaymentCallResult,
  type PaymentProviderFact,
  callPaymentProvider,
  resolvePaymentCall,
} from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import { COMMERCE_WRITE_CONFLICT } from '../../domain/errors/commerce-errors.js';
import type { FactSource, TransitionRecord } from '../../domain/state-machines/common.js';
import {
  completeRefund,
  confirmAuthorization,
  confirmAuthorizationAdjustment,
  confirmCapture,
  failAuthorization,
} from '../../domain/state-machines/payment-operations.js';
import { type CommerceRuntime, handOver, requireDatabase, requireProviders } from './runtime.js';

/**
 * The advance of a recorded intent (FIX-COM-002 plan D-4, D-5; ADR-0019 PC-3 to PC-5, PC-8): what
 * runs once the ask committed, outside any transaction. It is idempotent and re-runnable by anyone
 * (the route's after-commit step, a staff `READ`, FIX-COM-004's sweep later):
 *
 * 1. the intent is read in a transaction of its own; a resolved one answers its resolution;
 * 2. the call is made through `callPaymentProvider` with the request rebuilt from the intent, which
 *    is identical each time (the record's fingerprint, PC-3), so a repeated advance never sends a
 *    second request: an answered call replays its record (PC-8), an unclear one answers RECONCILE;
 * 3. on RECONCILE, and only when a person asked for it (`read`), the call is settled from a bound
 *    status read (`resolvePaymentCall`, PC-5); a read-settled fact always needs a person (PC-5a B);
 * 4. the outcome is applied in a NEW transaction of Commerce's own: a fact that needs no person runs
 *    the FIX-COM-003 operation with Fixora's clock (`appliedAt`, D-26) and the intent's operation id
 *    as `askedUnder`; everything else opens ONE reconciliation item. Nothing is retried blindly.
 */

/** The closed list of reconciliation kinds Part 1 opens (plan D-5); opaque codes in the table. */
export const RECONCILIATION_KINDS = Object.freeze([
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_NOT_APPLIED',
  'PROVIDER_CALL_MISMATCH',
  'PROVIDER_ANSWER_CONFLICT',
  'PROVIDER_FACT_REFUSED',
  'PROVIDER_DECLINED',
  'CONFIRMATION_REQUIRED',
  'APPLY_CONFLICT',
] as const);
export type ReconciliationKind = (typeof RECONCILIATION_KINDS)[number];

/** What an advance did, for the caller and the tests; never returned to a client as a provider code. */
export type AdvanceOutcome =
  | { readonly kind: 'RESOLVED'; readonly resolution: 'APPLIED' | 'RECONCILIATION' }
  | { readonly kind: 'APPLIED'; readonly transitions: readonly TransitionRecord[] }
  | { readonly kind: 'ALREADY_APPLIED' }
  | { readonly kind: 'WAITING'; readonly reason: 'PENDING' | 'IN_PROGRESS' }
  | {
      readonly kind: 'RECONCILIATION';
      readonly reconciliationKind: ReconciliationKind;
      readonly reconciliationItemId: string;
      /** False when the intent stays open for a person's confirmation or a retry by a person. */
      readonly resolved: boolean;
    };

/** The intent's request, rebuilt identically from its fixed rows. */
async function requestOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  payment: Payment,
): Promise<PaymentCallRequest> {
  const operationId = intent.operationId;
  const amount = intent.amount;
  switch (intent.providerOperation) {
    case 'authorize': {
      const profile = await runtime.profiles.loadProfileReference(
        tx,
        payment.payerUserId,
        payment.provider,
      );
      if (profile === undefined || intent.paymentMethodReference === null) {
        throw new Error(
          'advance: an authorization intent without its customer or method reference',
        );
      }
      return {
        operation: 'authorize',
        input: {
          operationId,
          customerReference: profile.providerCustomerReference,
          paymentMethodReference: intent.paymentMethodReference,
          amount,
        },
      };
    }
    case 'adjustAuthorization':
    case 'capture': {
      const hold = (await runtime.payments.listAuthorizations(tx, payment.id)).find(
        (a) => a.id === intent.paymentAuthorizationId,
      );
      if (hold?.providerReference === null || hold === undefined) {
        throw new Error('advance: the hold the intent names has no provider reference');
      }
      return intent.providerOperation === 'capture'
        ? {
            operation: 'capture',
            input: { operationId, authorizationReference: hold.providerReference, amount },
          }
        : {
            operation: 'adjustAuthorization',
            input: { operationId, authorizationReference: hold.providerReference, amount },
          };
    }
    case 'refund': {
      const capture = (await runtime.payments.listCaptures(tx, payment.id))[0];
      if (capture?.providerReference === null || capture === undefined) {
        throw new Error('advance: the payment has no captured provider reference to refund');
      }
      return {
        operation: 'refund',
        input: { operationId, captureReference: capture.providerReference, amount },
      };
    }
  }
}

const CONFLICT_CODES: ReadonlySet<string> = new Set([
  VERSION_CONFLICT.code,
  COMMERCE_WRITE_CONFLICT.code,
]);
const isWriteConflict = (error: unknown): error is AppError =>
  isAppError(error) && CONFLICT_CODES.has(error.code);
const asksReconciliation = (error: unknown): error is AppError =>
  isAppError(error) && error.details?.reconciliation_required === true;

/** The provider's amount minus the asked amount, when the provider reported one; zero otherwise. */
function differenceOf(intent: ProviderCallIntent, fact: PaymentProviderFact | null): Money {
  const reported = fact?.amount ?? null;
  if (reported?.currency !== intent.amount.currency) return money(0n, intent.amount.currency);
  return subtract(reported, intent.amount);
}

/**
 * Opens the intent's reconciliation item once (plan D-5): an intent already holding one keeps it.
 * `resolve` closes the intent as handed to a person; otherwise it stays open (an unclear call a read
 * may settle, or a fact waiting for a person's confirmation).
 */
export async function openReconciliation(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  kind: ReconciliationKind,
  options: { readonly resolve: boolean; readonly fact?: PaymentProviderFact | null },
): Promise<AdvanceOutcome> {
  let itemId = intent.reconciliationItemId;
  if (itemId === null) {
    const item = await runtime.reconciliation.createReconciliationItem(tx, {
      id: runtime.newId(),
      kind,
      paymentId: intent.paymentId,
      difference: differenceOf(intent, options.fact ?? null),
      detectedAt: runtime.clock(),
    });
    const { intent: linked } = await runtime.intents.linkReconciliationItem(
      tx,
      intent.operationId,
      item.id,
    );
    itemId = linked.reconciliationItemId ?? item.id;
  }
  if (options.resolve) {
    await runtime.intents.resolveIntent(tx, intent.operationId, {
      resolution: 'RECONCILIATION',
      resolvedAt: runtime.clock(),
    });
  }
  return Object.freeze({
    kind: 'RECONCILIATION',
    reconciliationKind: kind,
    reconciliationItemId: itemId,
    resolved: options.resolve,
  });
}

/** Resolves an open reconciliation item by the person whose action settled it (OD-W6-25 A). */
export async function closeItem(
  runtime: CommerceRuntime,
  tx: Transaction,
  itemId: string,
  userId: string,
): Promise<void> {
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item?.status !== 'OPEN') return;
  await runtime.reconciliation.resolveReconciliationItem(tx, {
    id: item.id,
    version: item.version,
    resolvedByUserId: userId,
    resolvedAt: runtime.clock(),
  });
}

/** How the fact reached Commerce, and who confirmed it when it settled a lost answer. */
export interface Application {
  readonly source: FactSource;
  /** ADR-0019 PC-5a option B: the staff member confirming a fact that settles a lost answer. */
  readonly confirmer?: { readonly kind: 'PERSON'; readonly userId: string };
}

/**
 * Applies a provider fact to the intent's payment through the FIX-COM-003 operation of its command,
 * in the caller's transaction: the root, then its children; the minted change saved first, then each
 * child under the version the save returned (D-22). Returns the transition records, or
 * `ALREADY_APPLIED` (nothing written). A rule refusal propagates (the caller maps it).
 */
export async function applyFact(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  fact: PaymentProviderFact,
  how: Application,
): Promise<'ALREADY_APPLIED' | readonly TransitionRecord[]> {
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('applyFact: the intent names no payment');
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  const appliedAt = runtime.clock();
  const evidence = { evidence: fact, source: how.source };
  const confirmation = {
    askedUnder: intent.operationId,
    ...(how.confirmer === undefined ? {} : { confirmer: how.confirmer }),
  };
  const approvedPrice =
    intent.scopeVersionId === null
      ? undefined
      : { scopeVersionId: intent.scopeVersionId, amount: intent.amount };
  switch (intent.providerOperation) {
    case 'authorize': {
      if (approvedPrice === undefined) throw new Error('applyFact: no scope version on the intent');
      if (fact.outcome === 'DECLINED') {
        const declined = failAuthorization(payment, { fact: evidence, ...confirmation });
        if (declined.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
        await runtime.payments.savePayment(tx, declined.change);
        return declined.transitions;
      }
      const held = confirmAuthorization(payment, {
        approvedPrice,
        authorizations,
        fact: evidence,
        appliedAt,
        ...confirmation,
      });
      if (held.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      const saved = await runtime.payments.savePayment(tx, held.change);
      await runtime.payments.appendAuthorization(tx, payment.id, saved.version, held.authorization);
      return held.transitions;
    }
    case 'adjustAuthorization': {
      if (approvedPrice === undefined) throw new Error('applyFact: no scope version on the intent');
      // FIX-COM-003 D-7: a declined raise writes nothing and the earlier hold stands
      if (fact.outcome === 'DECLINED') return [];
      const raised = confirmAuthorizationAdjustment(payment, {
        authorizations,
        approvedPrice,
        fact: evidence,
        appliedAt,
        ...confirmation,
      });
      if (raised.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      const saved = await runtime.payments.savePayment(tx, raised.change);
      await runtime.payments.appendAuthorization(
        tx,
        payment.id,
        saved.version,
        raised.authorization,
      );
      return raised.transitions;
    }
    case 'capture': {
      const fee = intent.feePolicy;
      if (fee === null) throw new Error('applyFact: a capture intent without its fee policy');
      const captures = await runtime.payments.listCaptures(tx, payment.id);
      const captured = confirmCapture(payment, {
        authorizations,
        captures,
        fact: evidence,
        appliedAt,
        ...confirmation,
      });
      if (captured.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      const saved = await runtime.payments.savePayment(tx, captured.change);
      const recorded = await runtime.payments.recordCapture(
        tx,
        payment.id,
        saved.version,
        captured.capture,
      );
      // Commerce section 14 (OD-W6-05): the split from exactly the policy version the ask took
      await runtime.payments.recordFeeSplit(tx, payment.id, recorded.rootVersion, {
        paymentCaptureId: recorded.capture.id,
        paymentAuthorizationId: captured.hold.paymentAuthorizationId,
        scopeVersionId: captured.hold.scopeVersionId,
        basis: captured.hold.amount,
        rate: fee.rate,
        policyName: fee.policyName,
        policyVersion: fee.policyVersion,
        computedAt: appliedAt,
      });
      return captured.transitions;
    }
    case 'refund': {
      if (intent.refundId === null)
        throw new Error('applyFact: a refund intent without its refund');
      const captures = await runtime.payments.listCaptures(tx, payment.id);
      const refunds = await runtime.payments.listRefunds(tx, payment.id);
      const completed = completeRefund(payment, {
        captures,
        refunds,
        refundId: intent.refundId,
        fact: evidence,
        appliedAt,
        ...confirmation,
      });
      if (completed.outcome === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
      const saved = await runtime.payments.savePayment(tx, completed.change);
      await runtime.payments.completeRefund(tx, payment.id, saved.version, completed.completion);
      return completed.transitions;
    }
  }
}

/**
 * Applies what the call answered (plan D-4), in the caller's transaction. A write conflict
 * propagates, so the caller re-reads and runs this again (once), then opens an item.
 */
async function applyOutcome(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
  outcome: CallOutcome,
  resolverUserId: string | undefined,
): Promise<AdvanceOutcome> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined) throw new Error('advance: the intent vanished');
  if (intent.resolution !== null) {
    return Object.freeze({ kind: 'RESOLVED', resolution: intent.resolution });
  }
  if (outcome.kind === 'MISMATCH') {
    return openReconciliation(runtime, tx, intent, 'PROVIDER_CALL_MISMATCH', { resolve: true });
  }
  if (outcome.kind === 'IN_PROGRESS')
    return Object.freeze({ kind: 'WAITING', reason: 'IN_PROGRESS' });
  if (outcome.kind === 'RECONCILE') {
    return openReconciliation(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', {
      resolve: false,
      fact: unknownFact(outcome.result),
    });
  }
  if (outcome.conflict) {
    // ADR-0019 PC-9 fallback: the answer disagrees with a settlement the record received meanwhile
    return openReconciliation(runtime, tx, intent, 'PROVIDER_ANSWER_CONFLICT', { resolve: true });
  }
  return applyResult(runtime, tx, intent, outcome.result, undefined, resolverUserId);
}

function unknownFact(result: PaymentCallResult): PaymentProviderFact | null {
  return result.status === 'UNKNOWN' ? result.fact : null;
}

/**
 * The recorded result of the intent's call, applied (plan D-4, D-6). `how` is absent for a fact that
 * must need no person (the advance); a confirmation passes the reconciliation source and the staff
 * confirmer.
 */
export async function applyResult(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  result: PaymentCallResult,
  how: Application | undefined,
  resolverUserId?: string,
): Promise<AdvanceOutcome> {
  switch (result.status) {
    case 'PENDING':
      return Object.freeze({ kind: 'WAITING', reason: 'PENDING' });
    case 'NOT_APPLIED':
      // PROVIDER_UNAVAILABLE was not sent: a person may advance it again (the next attempt, PC-3);
      // PROVIDER_REJECTED was refused by the provider: a person decides what follows
      return openReconciliation(runtime, tx, intent, 'PROVIDER_NOT_APPLIED', {
        resolve: !result.retryable,
      });
    case 'UNKNOWN':
      return openReconciliation(runtime, tx, intent, 'PROVIDER_OUTCOME_UNKNOWN', {
        resolve: false,
        fact: result.fact,
      });
    case 'SUCCEEDED':
    case 'DECLINED':
      break;
  }
  const fact = result.fact;
  if (fact === null) throw new Error('advance: a money call answered without a fact');
  if (how === undefined && fact.needsConfirmation) {
    // ADR-0019 PC-5a option B: a fact that settles a lost answer waits for a named staff member
    return openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
      resolve: false,
      fact,
    });
  }
  if (
    fact.outcome === 'DECLINED' &&
    (intent.providerOperation === 'capture' || intent.providerOperation === 'refund')
  ) {
    // OD-COM-003-03: a declined capture or refund has no state; it reaches a person
    return openReconciliation(runtime, tx, intent, 'PROVIDER_DECLINED', { resolve: true, fact });
  }
  const origin = fact.origin;
  const application: Application = how ?? {
    source:
      origin.kind === 'PROVIDER_RESPONSE'
        ? { kind: 'PROVIDER_RESPONSE', operationId: origin.operationId }
        : // never reached: a fact from an event or a read always needs a person here
          { kind: 'PROVIDER_RESPONSE', operationId: intent.operationId },
  };
  let applied;
  try {
    applied = await applyFact(runtime, tx, intent, fact, application);
  } catch (error) {
    if (isWriteConflict(error)) throw error;
    if (asksReconciliation(error)) {
      // FIX-COM-003 hand-off: a refusal on a provider path records the fact for a person
      return openReconciliation(runtime, tx, intent, 'PROVIDER_FACT_REFUSED', {
        resolve: true,
        fact,
      });
    }
    throw error;
  }
  await runtime.intents.resolveIntent(tx, intent.operationId, {
    resolution: 'APPLIED',
    resolvedAt: runtime.clock(),
  });
  // the person who asked for this application (a READ or a CONFIRM) closes the item it settles
  const resolver = how?.confirmer?.userId ?? resolverUserId;
  if (intent.reconciliationItemId !== null && resolver !== undefined) {
    await closeItem(runtime, tx, intent.reconciliationItemId, resolver);
  }
  if (applied === 'ALREADY_APPLIED') return Object.freeze({ kind: 'ALREADY_APPLIED' });
  await handOver(runtime, tx, intent.command, applied);
  return Object.freeze({ kind: 'APPLIED', transitions: applied });
}

/** The intent as a call to make, or its resolution when it is resolved already. */
async function prepare(
  runtime: CommerceRuntime,
  tx: Transaction,
  operationId: string,
): Promise<
  | { readonly kind: 'RESOLVED'; readonly resolution: 'APPLIED' | 'RECONCILIATION' }
  | { readonly kind: 'CALL'; readonly request: PaymentCallRequest; readonly provider: string }
> {
  const intent = await runtime.intents.loadIntent(tx, operationId);
  if (intent === undefined) throw new TypeError('advancePaymentIntent: no intent under this id');
  if (intent.resolution !== null) return { kind: 'RESOLVED', resolution: intent.resolution };
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment === undefined) throw new Error('advancePaymentIntent: the intent names no payment');
  return {
    kind: 'CALL',
    request: await requestOf(runtime, tx, intent, payment),
    provider: payment.provider,
  };
}

/**
 * The advance (plan D-4). `read`: a person's `ReconcilePayment READ` (plan D-6) may settle an open
 * call from a bound read. Must run outside any transaction (`callPaymentProvider` refuses inside one).
 */
export async function advancePaymentIntent(
  runtime: CommerceRuntime,
  operationId: string,
  options: {
    readonly read?: boolean;
    /** The staff member whose `READ` runs this advance: resolves the item if the call is applied now. */
    readonly resolverUserId?: string;
  } = {},
): Promise<AdvanceOutcome> {
  const database = requireDatabase(runtime);
  const providers = requireProviders(runtime);
  const prepared = await database.transaction((tx) => prepare(runtime, tx, operationId));
  if (prepared.kind === 'RESOLVED') return Object.freeze(prepared);
  if (prepared.provider !== providers.provider) {
    throw new TypeError('advancePaymentIntent: the composed provider is not the payment provider');
  }
  const context = {
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: NEVER_CANCELLED,
  };
  let outcome = await callPaymentProvider(database, providers, prepared.request, context);
  if (outcome.kind === 'RECONCILE' && options.read === true) {
    const resolved = await resolvePaymentCall(database, providers, operationId, context);
    if (resolved.kind === 'RESOLVED' || resolved.kind === 'NOT_OPEN') {
      outcome = Object.freeze({
        kind: 'RESULT',
        result: resolved.result,
        replayed: true,
        conflict: false,
      });
    }
  }
  const settled = outcome;
  try {
    return await database.transaction((tx) =>
      applyOutcome(runtime, tx, operationId, settled, options.resolverUserId),
    );
  } catch (error) {
    if (!isWriteConflict(error)) throw error;
  }
  // the FIX-COM-003 hand-off: re-read and re-run the rule once, then hand the fact to a person
  try {
    return await database.transaction((tx) =>
      applyOutcome(runtime, tx, operationId, settled, options.resolverUserId),
    );
  } catch (error) {
    if (!isWriteConflict(error)) throw error;
  }
  return database.transaction(async (tx) => {
    const intent = await runtime.intents.loadIntent(tx, operationId);
    if (intent === undefined) throw new Error('advance: the intent vanished');
    if (intent.resolution !== null) {
      return Object.freeze({ kind: 'RESOLVED' as const, resolution: intent.resolution });
    }
    return openReconciliation(runtime, tx, intent, 'APPLY_CONFLICT', { resolve: false });
  });
}
