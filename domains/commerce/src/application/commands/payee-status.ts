import { zero } from '@fixora/money';
import {
  NEVER_CANCELLED,
  type ProviderCallContext,
  isProviderFailure,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext } from '@fixora/platform-observability';
import { type RegisteredPaymentProviders, readPayeeStatus } from '@fixora/platform-payments';

import type {
  Payment,
  PayeeProviderReference,
  PayeeStatusWord,
  PayoutRepository,
} from '../../domain/aggregates/model.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { PROVIDER_ANSWER_ACTOR } from './actors.js';
import { prepareHoldRaise } from './hold-raise.js';
import { type CommerceRuntime, type UserActor, handOver, requireDatabase } from './runtime.js';

/**
 * G-COM-002-7 (it replaces P3-D4): a company may be charged for and paid out only while the payment
 * provider's own answer says that its account is `ACTIVE`. The recorded account alone says nothing.
 *
 * - The provider cannot be asked inside a transaction, so whoever is about to decide asks first and the
 *   answer is stored; the decision then reads the stored answer in its own transaction.
 * - The answer asked for last counts, and only for `PAYEE_READING_MAX_AGE_MS`. A question that got no
 *   answer stores nothing. No recent answer means "unknown", which allows nothing.
 * - It is asked for before a first hold and before a new hold in place of an earlier one (ADR-0023 RH-11), before a staff decision about a payout and always again just
 *   before a payout is sent. It is never asked for a refund, a release, a charge or a raise of an existing
 *   hold, a dispute or a status read: nothing that already exists waits for it.
 * - When it stops something, one open `PAYEE_NOT_READY` item per company tells a person. Nobody may set the
 *   answer by hand: only a later `ACTIVE` answer opens the way again.
 */
export const PAYEE_READING_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * How long somebody who waits for a reply is kept waiting for this one answer (an engineering setting). The
 * provider's own limit is 30 seconds, which is longer than a request to the API may take.
 */
export const PAYEE_QUESTION_WAIT_MS = 3_000;

type Cancellation = ProviderCallContext['cancellation'];

/** Whose payment is about to be held (`askBeforeFirstHold`). */
export interface FirstHoldQuestion {
  readonly actor: UserActor;
  readonly paymentId: string;
  /** The payer entered another card for a hold that stands, so a new hold is made and none is raised. */
  readonly otherCard?: boolean;
  readonly cancellation?: Cancellation;
}

/** Which payout staff decide about (`askBeforePayout`). */
export interface PayoutQuestion {
  readonly payoutId: string;
  readonly cancellation?: Cancellation;
}

/** Which account the provider reported as changed (`askAfterReport`). */
export interface ReportedPayee {
  readonly provider: string;
  readonly payeeReference: string;
}

/** The company and the provider of a payment or a payout. */
export interface PayeeAt {
  readonly payeeOrganizationId: string;
  readonly provider: string;
}

const referenceOf = (
  runtime: CommerceRuntime,
  tx: Transaction,
  payee: PayeeAt,
): Promise<PayeeProviderReference | undefined> =>
  runtime.payeeReferences.loadPayeeReference(tx, payee.payeeOrganizationId, payee.provider);

/**
 * Asks the provider and stores its answer. Outside any transaction. A provider failure is thrown
 * unchanged and nothing is stored.
 */
export async function readAndStorePayeeStatus(
  runtime: CommerceRuntime,
  providers: RegisteredPaymentProviders,
  reference: PayeeProviderReference,
  context: ProviderCallContext,
): Promise<PayeeStatusWord> {
  const database = requireDatabase(runtime);
  const askedAt = await database.transaction((tx) => runtime.payeeStatuses.startReading(tx));
  const { status } = await readPayeeStatus(
    providers,
    { payeeReference: reference.providerPayeeReference },
    context,
  );
  await database.transaction((tx) =>
    runtime.payeeStatuses.recordReading(tx, {
      payeeProviderReferenceId: reference.id,
      status,
      askedAt,
    }),
  );
  return status;
}

/** What asking came to. `UNANSWERED`: the provider did not answer, or none is composed. */
export type AskedPayee = PayeeStatusWord | 'NO_ACCOUNT' | 'UNANSWERED';

/** The same for a company that may have no account, and without a throw for a provider's failure. */
export async function askPayeeStatus(
  runtime: CommerceRuntime,
  payee: PayeeAt,
  cancellation: Cancellation = NEVER_CANCELLED,
): Promise<AskedPayee> {
  const reference = await requireDatabase(runtime).transaction((tx) =>
    referenceOf(runtime, tx, payee),
  );
  if (reference === undefined) return 'NO_ACCOUNT';
  const { providers } = runtime;
  if (providers?.provider !== payee.provider) return 'UNANSWERED';
  try {
    return await readAndStorePayeeStatus(runtime, providers, reference, {
      correlationId: getContext()?.correlation_id ?? runtime.newId(),
      cancellation,
    });
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    try {
      // the code only: never the company or its account
      runtime.logger.warn('commerce: a company account status was not answered', {
        operation: 'ReadPayeeStatus',
        outcome: error.code,
      });
    } catch {
      // telemetry never fails the work
    }
    return 'UNANSWERED';
  }
}

/**
 * The same where somebody waits: after `PAYEE_QUESTION_WAIT_MS` it counts as not answered. An answer that
 * comes later is still stored, with the time it was asked for, and serves the next decision.
 */
export async function askPayeeStatusInTime(
  runtime: CommerceRuntime,
  payee: PayeeAt,
  cancellation: Cancellation = NEVER_CANCELLED,
): Promise<AskedPayee> {
  let late = false;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<'UNANSWERED'>((resolve) => {
    timer = setTimeout(() => {
      late = true;
      resolve('UNANSWERED');
    }, PAYEE_QUESTION_WAIT_MS);
  });
  const asking = askPayeeStatus(runtime, payee, {
    // a question that has not left yet when the time is over is not sent any more
    get aborted() {
      return late || cancellation.aborted;
    },
  });
  try {
    // the race also takes a failure that comes after the limit, so it is never unhandled
    return await Promise.race([asking, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the company may be charged for and paid out now, from the stored answers: `null` when no
 * recent answer says. Reads only, in the caller's transaction.
 */
export async function isPayeeActive(
  runtime: CommerceRuntime,
  tx: Transaction,
  payee: PayeeAt,
): Promise<boolean | null> {
  const reference = await referenceOf(runtime, tx, payee);
  if (reference === undefined) return false;
  const status = await runtime.payeeStatuses.latestStatus(
    tx,
    reference.id,
    PAYEE_READING_MAX_AGE_MS,
  );
  return status === undefined ? null : status === 'ACTIVE';
}

/** Asks, then says what the stored answers allow: a recent one bridges a short outage or a slow provider. */
export async function askWhetherActive(
  runtime: CommerceRuntime,
  payee: PayeeAt,
  cancellation?: Cancellation,
): Promise<boolean | null> {
  await askPayeeStatusInTime(runtime, payee, cancellation);
  return requireDatabase(runtime).transaction((tx) => isPayeeActive(runtime, tx, payee));
}

/**
 * Tells a person that a company's account stopped a payment or a payout: one open item per company.
 * Its lock is taken last, after any lock of a request, a payment or a payout.
 */
export async function tellOfPayee(
  runtime: CommerceRuntime,
  tx: Transaction,
  payee: PayeeAt,
  operation: string,
  actor: CommerceEventActor = PROVIDER_ANSWER_ACTOR,
): Promise<'TOLD' | 'KNOWN'> {
  const { payeeOrganizationId, provider } = payee;
  await runtime.payeeStatuses.lockPayeeItems(tx, payeeOrganizationId, provider);
  const open = await runtime.payeeStatuses.findOpenPayeeItem(tx, payeeOrganizationId, provider);
  if (open !== undefined) return 'KNOWN';
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: 'PAYEE_NOT_READY',
    // nothing is compared: the item is about an account, not an amount
    difference: zero('USD'),
    detectedAt: runtime.clock(),
  });
  await runtime.payeeStatuses.linkPayeeItem(tx, {
    reconciliationItemId: item.id,
    payeeOrganizationId,
    provider,
  });
  await handOver(runtime, tx, operation, [], actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return 'TOLD';
}

/**
 * Asks whether a first hold for this payment may be taken. When it may not, a person has an item before
 * this returns `false`, so the payer is never the only one who knows.
 */
export async function isPayeeReadyForHold(
  runtime: CommerceRuntime,
  payee: PayeeAt,
  operation: string,
  cancellation?: Cancellation,
): Promise<boolean> {
  if ((await askWhetherActive(runtime, payee, cancellation)) === true) return true;
  await requireDatabase(runtime).transaction((tx) => tellOfPayee(runtime, tx, payee, operation));
  return false;
}

/**
 * The step before the transaction of `AuthorizePayment` or `AdjustAuthorization`: asks the provider about the
 * company, for this payer's own payment that still waits for its first hold, or that is due a new hold in place of
 * the one it has (ADR-0023 RH-11). A hold that is only raised asks nothing. It decides nothing: the command reads the stored
 * answer and refuses. For anything else it asks nothing, and the command says why it refuses.
 */
export async function askBeforeFirstHold(
  runtime: CommerceRuntime,
  input: FirstHoldQuestion,
): Promise<void> {
  if (!isUuid(input.paymentId)) return;
  const payment = await requireDatabase(runtime).transaction((tx) =>
    runtime.payments.loadPayment(tx, input.paymentId),
  );
  if (payment?.payerUserId !== input.actor.userId) return;
  if (payment.provider !== runtime.providers?.provider) return;
  if (payment.state === 'AUTHORIZED') {
    if (!(await isNewHoldDue(runtime, payment, input))) return;
    await isPayeeReadyForHold(runtime, payment, 'AdjustAuthorization', input.cancellation);
    return;
  }
  if (payment.state !== 'CREATED') return;
  await isPayeeReadyForHold(runtime, payment, 'AuthorizePayment', input.cancellation);
}

/** Whether `AdjustAuthorization` would make a new hold now. Every refusal of it is the command's own to say. */
async function isNewHoldDue(
  runtime: CommerceRuntime,
  payment: Payment,
  { actor, otherCard = false }: FirstHoldQuestion,
): Promise<boolean> {
  try {
    const asked = await requireDatabase(runtime).transaction((tx) =>
      prepareHoldRaise(runtime, tx, { payment, actor, otherCard }),
    );
    return asked.replacement !== undefined;
  } catch (error) {
    if (isAppError(error)) return false;
    throw error;
  }
}

/** The step before a staff decision about a payout. An unknown payout asks nothing; its command says so. */
export async function askBeforePayout(
  runtime: CommerceRuntime & { readonly payoutRecords: PayoutRepository },
  input: PayoutQuestion,
): Promise<void> {
  if (!isUuid(input.payoutId)) return;
  const payout = await requireDatabase(runtime).transaction((tx) =>
    runtime.payoutRecords.loadPayout(tx, input.payoutId),
  );
  if (payout !== undefined) await askPayeeStatusInTime(runtime, payout, input.cancellation);
}

/**
 * The provider reported that something about an account changed. Its report is only a reason to ask: what
 * it says is never read. An account Fixora does not hold is nobody's.
 */
export async function askAfterReport(
  runtime: CommerceRuntime,
  input: ReportedPayee,
): Promise<AskedPayee> {
  const reference = await requireDatabase(runtime).transaction((tx) =>
    runtime.payeeReferences.loadPayeeByReference(tx, input.provider, input.payeeReference),
  );
  return reference === undefined ? 'NO_ACCOUNT' : askPayeeStatus(runtime, reference);
}
