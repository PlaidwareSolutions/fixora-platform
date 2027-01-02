import { NEVER_CANCELLED, type ProviderCallContext } from '@fixora/platform-adapters';
import { AFTER_OUTSIDE, type Database, type Transaction } from '@fixora/platform-database';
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

import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import { ReferenceAlreadyStored, requireTimeOrAnswer } from './held-asks.js';
import { reasonText } from './reason-text.js';
import { type CommerceRuntime, requestInvalid, requireProviders } from './runtime.js';

/**
 * What a staff member can do about a customer record or a company's account whose answer was lost
 * (ADR-0019, amendment 2026-12-24, part B; `docs/implementation/G-COM-002-9-plan.md`; test money
 * only): look for it (`LOOK`), confirm the one that was found (`CONFIRM`), or send the same request
 * again (`REPEAT`) while the provider still remembers it. None moves money. `RecoverCustomerRecord`
 * and `RecoverPayeeAccount` own who may ask and what is stored; this owns the order of the steps.
 */
export const RECOVERY_ACTIONS = Object.freeze(['LOOK', 'CONFIRM', 'REPEAT'] as const);
export type RecoveryAction = (typeof RECOVERY_ACTIONS)[number];

export const RECOVERY_RESULTS = Object.freeze([
  /** One record carries the request's id; `provider_created_at` says when it was made. */
  'FOUND',
  /** None was found, which is no proof that none was made. */
  'NONE',
  /** More than one was found: nothing here settles that. */
  'SEVERAL',
  /**
   * One was found, but Fixora holds it for someone else, or another one for this party. After `REPEAT`:
   * Fixora holds one for this party, so nothing was sent.
   */
  'TAKEN',
  /** The provider's list could not be read to its end. */
  'UNREADABLE',
  /** The provider has answered meanwhile; `CONFIRM` or `REPEAT` records that answer and sends nothing. */
  'ANSWERED',
  /**
   * The request was not taken, so nothing was made. It may be repeated within the window; after it, or
   * at once when the provider refused, a person closes the item, which ends the request, and the next
   * ordinary one asks anew. Until then the ordinary request is held.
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
  /** The record is stored and the item closed. */
  'RECORDED',
] as const);
export type RecoveryResult = (typeof RECOVERY_RESULTS)[number];

export interface RecoveryInput {
  readonly actor: unknown;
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

export const notApplicable = (reason: string): AppError =>
  new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, { details: { reason } });

export interface RecoveryRequest {
  readonly action: RecoveryAction;
  readonly seenAt: Date | null;
  readonly reason: string;
}

/** The closed parts of a request, checked before anything is read. */
export function readRecoveryRequest(input: RecoveryInput): RecoveryRequest {
  const action = RECOVERY_ACTIONS.find((known) => known === input.action);
  if (action === undefined) throw requestInvalid(['action']);
  let seenAt: Date | null = null;
  if (action === 'CONFIRM' && input.providerCreatedAt !== undefined) {
    const { providerCreatedAt: value } = input;
    seenAt = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
    if (!Number.isFinite(seenAt.getTime())) throw requestInvalid(['provider_created_at']);
  }
  const reason = reasonText(input.reason);
  if (input.expectedVersion === undefined) throw requestInvalid(['expected_version']);
  return Object.freeze({ action, seenAt, reason });
}

/**
 * The item is still open for an unclear request, and that request still has no result. A confirmation of
 * a record that was seen also goes on when the request was answered and stored since: what the person
 * saw may be a second record (G-COM-002-28). It then stores nothing and sends nothing.
 */
export async function requireRecoverable(
  runtime: CommerceRuntime,
  tx: Transaction,
  itemId: string,
  ask: { readonly resolution: string | null } | undefined,
  request?: RecoveryRequest,
): Promise<void> {
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (ask === undefined) throw notApplicable('NOT_RECOVERABLE');
  const comparesOnly =
    ask.resolution === 'RECORDED' && request?.action === 'CONFIRM' && request.seenAt !== null;
  if ((ask.resolution !== null && !comparesOnly) || item?.status !== 'OPEN') {
    throw notApplicable('RESOLVED');
  }
  // an answer in conflict, or an id used for another request, is not settled by looking again
  if (item.kind !== 'PROVIDER_OUTCOME_UNKNOWN') throw notApplicable('NOT_RECOVERABLE');
}

async function requireRepeatWindow(tx: Transaction, operationId: string): Promise<void> {
  if (!(await isPaymentCallInRepeatWindow(tx, operationId))) {
    throw precondition('REPEAT_WINDOW_OVER');
  }
}

/** What a repeat, and a confirmation that names no time, need before they are audited. */
export async function requireAllowedNow(
  tx: Transaction,
  { action, seenAt }: RecoveryRequest,
  operationId: string,
): Promise<void> {
  if (action === 'REPEAT') await requireRepeatWindow(tx, operationId);
  if (action === 'CONFIRM' && seenAt === null) await requireTimeOrAnswer(tx, operationId);
}

/** One ask, its request rebuilt from its fixed row, and what its own command does with a result. */
export interface RecoverableAsk {
  readonly provider: string;
  readonly call: RecordCallRequest;
  /**
   * Under the ask's lock, just before a send: `requireRecoverable` again, and `ReferenceAlreadyStored`
   * when Commerce holds a reference for this party, however it was stored.
   */
  readonly stillSendable: (tx: Transaction) => Promise<void>;
  /** Whether Commerce holds this reference for someone else, or another one for this party. */
  readonly isHeld: (tx: Transaction, reference: string) => Promise<boolean>;
  /** Stores the reference once and closes the item, or hands two different answers to a person. */
  readonly store: (tx: Transaction, reference: string) => Promise<'RECORDED' | 'CONFLICT'>;
  readonly conflict: (tx: Transaction) => Promise<'CONFLICT'>;
  /** The provider refused the only attempt: the ask ends, and a person closes the item. */
  readonly refused: (tx: Transaction) => Promise<void>;
}

export interface RecoveryOutcome {
  readonly result: RecoveryResult;
  readonly providerCreatedAt: Date | null;
  /** The provider's own answer to this request's repeat, when it was stored. */
  readonly answered: PaymentCallResult | null;
}

/** After the ask was checked, audited and committed: outside any transaction (ADR-0019 PC-4). */
export async function recoverRecord(
  runtime: CommerceRuntime,
  database: Database,
  ask: RecoverableAsk,
  { action, seenAt }: RecoveryRequest,
  cancellation: ProviderCallContext['cancellation'] | undefined,
): Promise<RecoveryOutcome> {
  const providers = requireProviders(runtime);
  if (ask.provider !== providers.provider) throw notApplicable('NOT_RECOVERABLE');
  const { operationId } = ask.call.input;
  const context: ProviderCallContext = Object.freeze({
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: cancellation ?? NEVER_CANCELLED,
  });
  const outcome = (
    result: RecoveryResult,
    providerCreatedAt: Date | null = null,
    answered: PaymentCallResult | null = null,
  ): RecoveryOutcome => Object.freeze({ result, providerCreatedAt, answered });

  /** What a settled call record says, applied; a call still open there is on its way. */
  const applySettled = async (result: PaymentCallResult): Promise<RecoveryOutcome> => {
    if (result.status === 'SUCCEEDED') {
      const stored = await database.transaction(
        (tx) => ask.store(tx, result.providerReference),
        AFTER_OUTSIDE,
      );
      return outcome(stored, null, stored === 'RECORDED' ? result : null);
    }
    if (result.status !== 'NOT_APPLIED') return outcome('IN_PROGRESS');
    if (!result.retryable) await database.transaction((tx) => ask.refused(tx), AFTER_OUTSIDE);
    return outcome('NOT_TAKEN');
  };

  if (action === 'REPEAT') {
    let sent;
    try {
      sent = await callPaymentProvider(database, providers, ask.call, context, {
        repeatUnclear: true,
        // the last moment before the send, under the ask's lock
        beforeSend: async (tx) => {
          await ask.stillSendable(tx);
          await requireRepeatWindow(tx, operationId);
        },
      });
    } catch (error) {
      if (error instanceof ReferenceAlreadyStored) return outcome('TAKEN');
      throw error;
    }
    switch (sent.kind) {
      case 'MISMATCH':
        throw notApplicable('NOT_RECOVERABLE');
      case 'IN_PROGRESS':
        return outcome('IN_PROGRESS');
      case 'RECONCILE':
        throw precondition('REPEAT_WINDOW_OVER');
      case 'RESULT':
        break;
    }
    if (sent.conflict)
      return outcome(await database.transaction((tx) => ask.conflict(tx), AFTER_OUTSIDE));
    if (sent.result.status !== 'UNKNOWN') return applySettled(sent.result);
    return outcome(sent.repeat === undefined ? 'STILL_UNCLEAR' : `REPEAT_${sent.repeat}`);
  }

  let search;
  if (seenAt === null) {
    search = await findCreatedRecord(database, providers, ask.call, context, ask);
  } else {
    const confirmed = await confirmCreatedRecord(
      database,
      providers,
      ask.call,
      seenAt,
      context,
      ask,
    );
    if (confirmed.kind === 'RECORDED') return applySettled(confirmed.result);
    search = confirmed.search;
  }
  switch (search.kind) {
    case 'MISMATCH':
      throw notApplicable('NOT_RECOVERABLE');
    case 'FOUND':
      return outcome('FOUND', search.occurredAt);
    case 'NOT_OPEN':
      // looking changes nothing, whatever it finds
      if (action === 'LOOK') {
        if (search.result.status === 'SUCCEEDED') return outcome('ANSWERED');
        return outcome(search.result.status === 'NOT_APPLIED' ? 'NOT_TAKEN' : 'IN_PROGRESS');
      }
      if (search.conflict)
        return outcome(await database.transaction((tx) => ask.conflict(tx), AFTER_OUTSIDE));
      return applySettled(search.result);
    default:
      return outcome(search.kind);
  }
}
