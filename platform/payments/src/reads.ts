import {
  PROVIDER_OUTCOME_UNKNOWN,
  type ProviderCallContext,
  isProviderFailure,
  providerFailure,
} from '@fixora/platform-adapters';
import type { Database, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  InvalidAnswer,
  invalidResponse,
  isProviderReference,
  readPayeeStatusAnswer,
  readStatusAnswer,
} from './answers.js';
import { type PaymentFactAsk, type PaymentProviderFact, mintPaymentFact } from './facts.js';
import {
  FIXORA_INITIATED_SUBJECT_OPERATION,
  type PayeeStatusAnswer,
  type PaymentFactSubject,
  type StatusAnswer,
  type StatusQuery,
  isFixoraInitiatedSubject,
} from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { type CallRow, amountsOf } from './record.js';
import { JOIN_BY_REFERENCE_SQL, LOCK_CALL_SQL } from './sql.js';

/**
 * Provider status reads (ADR-0019 PC-5, PC-7): the reconciliation's view of the provider's own record.
 * A read changes nothing at the provider, so it carries no operation id and makes no call record. It
 * takes only registered providers (review C2), so an object shaped like a provider can never yield a
 * fact. A provider failure is thrown unchanged; an unusable answer is `PROVIDER_INVALID_RESPONSE`; any
 * other thrown value is `PROVIDER_OUTCOME_UNKNOWN`.
 */
const PAYOUT_SUBJECTS: readonly PaymentFactSubject[] = Object.freeze([
  'PAYOUT_RELEASE',
  'PAYOUT_PAID',
]);

async function guarded<T>(
  provider: string,
  operation: string,
  run: () => Promise<unknown>,
  read: (value: unknown) => T,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await run();
  } catch (error) {
    if (isProviderFailure(error)) throw error;
    throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, { provider, operation, cause: error });
  }
  try {
    return read(raw);
  } catch (error) {
    if (error instanceof InvalidAnswer) throw invalidResponse(provider, operation);
    throw error;
  }
}

function checkQuery(query: unknown, where: string): StatusQuery {
  if (
    !isRecord(query) ||
    !(
      isProviderReference(query.providerReference) ||
      (typeof query.operationId === 'string' && query.operationId !== '')
    )
  ) {
    throw new TypeError(`${where}: a read is bound to an operation id or a provider reference`);
  }
  return query as unknown as StatusQuery;
}

/**
 * Internal: a status read of one subject, bound to an operation id or a provider reference (review
 * C3). The query is kept in the read: the answer must be about that subject.
 */
export function readBoundStatus(
  providers: RegisteredPaymentProviders,
  subject: PaymentFactSubject,
  query: StatusQuery,
  context: ProviderCallContext,
): Promise<StatusAnswer> {
  assertRegistered(providers, 'readBoundStatus');
  const bound = checkQuery(query, 'readBoundStatus');
  if (PAYOUT_SUBJECTS.includes(subject)) {
    return guarded(
      providers.provider,
      'getPayoutStatus',
      () => providers.payouts.getPayoutStatus(bound, context),
      (value) => readStatusAnswer(value, PAYOUT_SUBJECTS),
    );
  }
  return guarded(
    providers.provider,
    'getPaymentStatus',
    () =>
      providers.gateway.getPaymentStatus(
        { ...bound, subject: subject as 'AUTHORIZATION' },
        context,
      ),
    (value) => readStatusAnswer(value, [subject]),
  );
}

/** Reads a payee's onboarding status (`getPayeeStatus`); not a money fact. */
export async function readPayeeStatus(
  providers: RegisteredPaymentProviders,
  input: { readonly payeeReference: string },
  context: ProviderCallContext,
): Promise<PayeeStatusAnswer> {
  assertRegistered(providers, 'readPayeeStatus');
  return await guarded(
    providers.provider,
    'getPayeeStatus',
    () => providers.payouts.getPayeeStatus(input, context),
    readPayeeStatusAnswer,
  );
}

/**
 * The ask a fact about `subject` joins to (review A1): for an object Fixora asked for, the one
 * provider-call record of that object's creating operation, found by the operation id when the fact
 * names it (the provider echoing Fixora's idempotency key), else by the provider reference the record
 * holds (the reference index). A record of another provider or operation, a record holding another
 * reference, none, or more than one is `UNJOINED`. A dispute has no ask. Runs in the caller's
 * transaction and locks the joined row, which the webhook path may settle.
 */
export async function joinAsk(
  tx: Transaction,
  provider: string,
  subject: PaymentFactSubject,
  providerReference: string | null,
  operationId: string | null = null,
): Promise<{ readonly ask: PaymentFactAsk; readonly row: CallRow | null }> {
  if (!isFixoraInitiatedSubject(subject)) return { ask: { kind: 'NONE' }, row: null };
  const operation = FIXORA_INITIATED_SUBJECT_OPERATION[subject];
  let row: CallRow | null = null;
  if (operationId !== null) {
    const found = (await tx.query<CallRow>(LOCK_CALL_SQL, [operationId])).rows[0];
    row =
      found?.provider === provider &&
      found.operation === operation &&
      (found.provider_reference === null ||
        providerReference === null ||
        found.provider_reference === providerReference)
        ? found
        : null;
  } else if (providerReference !== null) {
    const rows = (
      await tx.query<CallRow>(JOIN_BY_REFERENCE_SQL, [provider, providerReference, [operation]])
    ).rows;
    row = rows.length === 1 ? (rows[0] ?? null) : null;
  }
  if (row === null) return { ask: { kind: 'UNJOINED' }, row: null };
  const asked = (await amountsOf(tx, row.operation_id)).asked;
  if (asked === null) return { ask: { kind: 'UNJOINED' }, row: null };
  return { ask: { kind: 'RECORDED', operationId: row.operation_id, amount: asked }, row };
}

/**
 * A reconciliation read of one object by its provider reference (ADR-0019 PC-5, PC-7): the fact the
 * provider's own record establishes, joined to the ask of the call that created the object, or
 * `null` when the read found nothing or a pending object. Origin `PROVIDER_READ`: the owning domain
 * applies it only after a person confirms it (ADR-0019 A4 placeholder). Changes no call record; an
 * unknown call is settled by `resolvePaymentCall`.
 */
export async function observeProviderFact(
  database: Database,
  providers: RegisteredPaymentProviders,
  query: { readonly subject: PaymentFactSubject; readonly providerReference: string },
  context: ProviderCallContext,
): Promise<PaymentProviderFact | null> {
  assertRegistered(providers, 'observeProviderFact');
  if (!isRecord(query) || !isProviderReference(query.providerReference)) {
    throw new TypeError('observeProviderFact: query needs a subject and a provider reference');
  }
  const answer = await readBoundStatus(
    providers,
    query.subject,
    { providerReference: query.providerReference },
    context,
  );
  if (
    !answer.found ||
    answer.status === 'PENDING' ||
    answer.providerReference !== query.providerReference
  ) {
    return null;
  }
  const { ask } = await database.transaction((tx) =>
    joinAsk(tx, providers.provider, answer.subject, answer.providerReference),
  );
  return mintPaymentFact({
    subject: answer.subject,
    outcome: answer.status === 'SUCCEEDED' ? 'CONFIRMED' : 'DECLINED',
    providerReference: answer.providerReference,
    amount: answer.amount,
    ask,
    occurredAt: answer.occurredAt,
    origin: {
      kind: 'PROVIDER_READ',
      operationId: ask.kind === 'RECORDED' ? ask.operationId : null,
    },
  });
}
