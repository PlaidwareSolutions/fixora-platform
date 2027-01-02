import { NEVER_CANCELLED, type ProviderCallContext } from '@fixora/platform-adapters';
import { AFTER_OUTSIDE, type Database, type Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { getContext } from '@fixora/platform-observability';
import {
  type CallOutcome,
  type PayeeOnboardingAnswer,
  type RegisteredPaymentProviders,
  callPaymentProvider,
} from '@fixora/platform-payments';

import type {
  PayeeOnboardingIntent,
  PayeeOnboardingIntentRepository,
} from '../../domain/aggregates/model.js';
import {
  COMMERCE_PAYEE_ALREADY_ONBOARDED,
  COMMERCE_PAYEE_NOT_FOUND,
  COMMERCE_PAYEE_ONBOARDING_HELD,
  COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE,
} from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_WRITE_CONFLICT } from '../../domain/errors/commerce-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import type { PayeeCompanyPort } from '../ports/ports.js';
import {
  type HeldKind,
  conflictWasClosed,
  endSpareAsk,
  heldItemOf,
  openHeldItem,
} from './held-asks.js';
import { reasonText } from './reason-text.js';
import {
  type CommerceRuntime,
  type UserActor,
  handOver,
  notParticipant,
  observed,
  organizationsOf,
  personActor,
  portUnavailable,
  readId,
  requireDatabase,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * `StartPayeeOnboarding` (FIX-COM-002 Part 11, plan P11-D1 to P11-D8; G-COM-002-7; owner decision
 * 2026-12-02: a staff member starts the provider's hosted onboarding for one contractor company).
 * The company's account at the provider is created once, its reference recorded as the payee
 * reference every payment and payout of that company reads, and the provider's hosted onboarding
 * address is answered to the staff member, who passes it to the company. Nothing here runs in a
 * caller's transaction: the command opens short transactions of its own (each writes `commerce` and
 * the `platform` audit only, ADR-0011 T1), and the provider call runs through `callPaymentProvider`
 * outside any transaction (ADR-0019 PC-4), after its ask is committed. The hosted address is never
 * stored, logged or audited (PC-8): a request answered from the record carries none.
 */

/** What the onboarding command needs beyond the payment runtime. */
export interface PayeeOnboardingRuntime extends CommerceRuntime {
  readonly onboardingIntents: PayeeOnboardingIntentRepository;
  /** Marketplace Supply's `contractorExists`; absent: the command fails closed (unavailable). */
  readonly payeeCompanies: PayeeCompanyPort | undefined;
}

export interface StartPayeeOnboardingInput {
  readonly actor: unknown;
  readonly payeeOrganizationId: unknown;
  /** A reason text, recorded in the audit only. */
  readonly reason: unknown;
  /** The request's deadline: a call not yet sent when it passes is not sent (ADR-0019 PC-3). */
  readonly cancellation?: ProviderCallContext['cancellation'];
}

export interface PayeeOnboardingDto {
  readonly payee_organization_id: string;
  readonly provider: string;
  /** The provider's hosted onboarding page, when this request's own call was answered with one. */
  readonly onboarding: { readonly url: string; readonly valid_until: string } | null;
}

const unavailable = (): AppError => new AppError(COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE);
const held = (): AppError => new AppError(COMMERCE_PAYEE_ONBOARDING_HELD);

const NAME = 'StartPayeeOnboarding';

function contextOf(
  operationId: string,
  cancellation: ProviderCallContext['cancellation'] | undefined,
): ProviderCallContext {
  return Object.freeze({
    correlationId: getContext()?.correlation_id ?? operationId,
    cancellation: cancellation ?? NEVER_CANCELLED,
  });
}

/** Whoever asks for the setup; `by` marks a person of the company itself, who acts for it (FIX-CON-013). */
export interface SetupActor extends UserActor {
  readonly by?: 'company';
}

/** Logs a provider outcome by code only: never a reference, an address or an id. */
function warn(runtime: CommerceRuntime, operation: string, message: string, code: string): void {
  try {
    runtime.logger.warn(message, { operation, outcome: code });
  } catch {
    // telemetry never fails the work
  }
}

/** The audit row of one onboarding step: the company, the ask's id, closed codes; no reference. */
export async function auditOnboarding(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: {
    readonly actor: SetupActor;
    readonly action: string;
    readonly intent: PayeeOnboardingIntent;
    readonly reason?: string;
    readonly resolution: string | null;
  },
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'user', id: input.actor.userId },
    action: input.action,
    resource: { type: 'payee', id: input.intent.payeeOrganizationId },
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    after: {
      provider: input.intent.provider,
      operation_id: input.intent.operationId,
      resolution: input.resolution,
      ...(input.actor.by === undefined ? {} : { by: input.actor.by }),
    },
  });
}

/** The company is a contractor company (FD-11), read through Supply; any failure is unavailable. */
export async function requireContractor(
  runtime: PayeeOnboardingRuntime,
  payeeOrganizationId: string,
): Promise<void> {
  if (runtime.payeeCompanies === undefined) throw portUnavailable();
  let exists: boolean;
  try {
    exists = await runtime.payeeCompanies.contractorExists(payeeOrganizationId);
  } catch {
    throw portUnavailable();
  }
  if (!exists) throw new AppError(COMMERCE_PAYEE_NOT_FOUND);
}

/**
 * A contractor company, and a staff member who does not belong to it: whoever has the setup address
 * enters the bank account, so the rule is the one of a payout.
 */
export async function requireOutsider(
  runtime: PayeeOnboardingRuntime,
  actor: UserActor,
  payeeOrganizationId: string,
): Promise<void> {
  await requireContractor(runtime, payeeOrganizationId);
  if ((await organizationsOf(runtime, actor.userId)).includes(payeeOrganizationId)) {
    throw notParticipant();
  }
}

/**
 * OD-COM-002-06, the other order: whoever released or repeated a payout of this company asks for no address of its
 * account. Another staff member does. The lock is the one of a release (`requireNotSetUpBy`).
 */
export async function requireNoPayoutSentBy(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  { userId }: UserActor,
  {
    payeeOrganizationId,
    provider,
  }: Pick<PayeeOnboardingIntent, 'payeeOrganizationId' | 'provider'>,
): Promise<void> {
  await runtime.payeeReferences.lockPayeePeople(tx, { payeeOrganizationId, provider });
  if (
    await runtime.payeeReferences.hasSentPayoutTo(tx, { payeeOrganizationId, provider, userId })
  ) {
    throw precondition('PAYOUT_SENT_BY_YOU');
  }
}

/**
 * OD-COM-002-06: written before the provider is asked, because this person may read the setup address from the
 * answer. They never release a payout of this company from then on, and one who did already is refused.
 *
 * FIX-CON-013 Part 3: every such request is announced here, in the same transaction, whoever asks, so that the
 * company's administrators hear of it. It is announced also when the provider then answers with no address.
 */
export async function recordSetupPerson(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  actor: UserActor,
  {
    payeeOrganizationId,
    provider,
  }: Pick<PayeeOnboardingIntent, 'payeeOrganizationId' | 'provider'>,
): Promise<void> {
  await requireNoPayoutSentBy(runtime, tx, actor, { payeeOrganizationId, provider });
  const at = runtime.clock();
  await runtime.payeeReferences.recordPayeeSetupPerson(tx, {
    payeeOrganizationId,
    provider,
    userId: actor.userId,
    at,
  });
  await handOver(runtime, tx, 'RecordPayeeSetupPerson', [], personActor(actor), [
    { kind: 'PAYEE_SETUP_REQUESTED', payeeOrganizationId, requestedAt: at },
  ]);
}

const alreadyOnboarded = (): AppError => new AppError(COMMERCE_PAYEE_ALREADY_ONBOARDED);

interface Asked {
  readonly intent: PayeeOnboardingIntent;
  /** The company has its account already, and this older ask is still open: it is ended, never sent. */
  readonly spare: boolean;
}

/**
 * The open ask of the company at this provider, recorded now if none is open, committed before any
 * call (ADR-0019 PC-4). A company whose reference is recorded is refused before anything is written.
 */
async function openAsk(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  actor: SetupActor,
  provider: string,
  payeeOrganizationId: string,
  reason: string | undefined,
): Promise<Asked> {
  // One request for this company at a time, before anything is read. One that waited later, with its reads done,
  // could go on after another request had created the account and resolved its ask: the unique key of open asks
  // does not stop that, and a second account would be created at the provider.
  await runtime.payeeReferences.lockPayeePeople(tx, { payeeOrganizationId, provider });
  // The open ask is read BEFORE the recorded reference (as `PreparePaymentEntry`): each statement
  // reads its own snapshot, and a concurrent request records the reference and resolves the ask in
  // one commit. Read the other way round, a request could miss both and create a second account.
  const open = await runtime.onboardingIntents.loadOpenOnboardingIntent(
    tx,
    payeeOrganizationId,
    provider,
  );
  const recorded = await runtime.payeeReferences.loadPayeeReference(
    tx,
    payeeOrganizationId,
    provider,
  );
  if (recorded !== undefined) {
    if (open === undefined) throw alreadyOnboarded();
    return { intent: open, spare: true };
  }
  if (open !== undefined) {
    // a person already has this ask (P15-D2): nothing is sent; only the call's own late answer is
    // recorded meanwhile
    if ((await heldItemOf(runtime, tx, open.operationId)) !== undefined) throw held();
    await recordSetupPerson(runtime, tx, actor, open);
    return { intent: open, spare: false };
  }
  // the last ask's own late rejection closed it while a person has its item: no new ask until then
  const last = await runtime.onboardingIntents.loadLastOnboardingIntent(
    tx,
    payeeOrganizationId,
    provider,
  );
  if (last !== undefined && (await heldItemOf(runtime, tx, last.operationId)) !== undefined) {
    throw held();
  }
  await recordSetupPerson(runtime, tx, actor, { payeeOrganizationId, provider });
  const intent = await runtime.onboardingIntents.recordOnboardingIntent(tx, {
    operationId: runtime.newId(),
    payeeOrganizationId,
    provider,
    askedByUserId: actor.userId,
    askedAt: runtime.clock(),
  });
  await auditOnboarding(runtime, tx, {
    actor,
    action: 'payee.onboarding.ask',
    intent,
    ...(reason === undefined ? {} : { reason }),
    resolution: null,
  });
  return { intent, spare: false };
}

/**
 * Ends the ask when the company has another account than `answered`. `NO`: it has not. `LEFT`: it has, and the ask
 * stays open while its call may still be answered.
 */
export async function endIfSpare(
  runtime: CommerceRuntime & Pick<PayeeOnboardingRuntime, 'onboardingIntents' | 'payeeReferences'>,
  tx: Transaction,
  actor: SetupActor,
  operationId: string,
  answered?: string,
): Promise<'NO' | 'LEFT' | 'ENDED'> {
  const intent = await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
  if (intent === undefined) throw new Error(`${NAME}: the ask is not recorded`);
  const { payeeOrganizationId, provider } = intent;
  const own = await runtime.payeeReferences.loadPayeeReference(tx, payeeOrganizationId, provider);
  if (own === undefined || own.providerPayeeReference === answered) return 'NO';
  const ask = { operationId, paymentId: null, resolution: intent.resolution };
  const recorded = own.providerPayeeReference;
  const ended = await endSpareAsk(runtime, tx, ask, recorded, NAME, async (resolution) => {
    await runtime.onboardingIntents.resolveOnboardingIntent(
      tx,
      operationId,
      resolution,
      runtime.clock(),
    );
    await auditOnboarding(runtime, tx, {
      actor,
      action: 'payee.onboarding.close',
      intent,
      resolution,
    });
  });
  return ended ? 'ENDED' : 'LEFT';
}

/** Writes the answered reference once, under the ask's lock, and resolves the ask. */
async function recordReference(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  actor: SetupActor,
  operationId: string,
  payeeReference: string,
): Promise<void> {
  const intent = await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
  if (intent === undefined) throw new Error(`${NAME}: the ask is not recorded`);
  if (intent.resolution === null) {
    await runtime.payeeReferences.recordPayeeReference(tx, {
      payeeOrganizationId: intent.payeeOrganizationId,
      provider: intent.provider,
      providerPayeeReference: payeeReference,
      recordedAt: runtime.clock(),
    });
    await runtime.onboardingIntents.resolveOnboardingIntent(
      tx,
      operationId,
      'RECORDED',
      runtime.clock(),
    );
    await auditOnboarding(runtime, tx, {
      actor,
      action: 'payee.onboarding.record',
      intent,
      resolution: 'RECORDED',
    });
    return;
  }
  // a concurrent request recorded it first under the same ask
  if (intent.resolution !== 'RECORDED') {
    throw new Error(`${NAME}: a succeeded ask is resolved without its reference`);
  }
}

/** Hands the unclear ask to a person (P15-D1) and answers the staff member's refusal. */
async function handToPerson(
  runtime: PayeeOnboardingRuntime,
  database: Database,
  operationId: string,
  kind: HeldKind,
  name: string,
): Promise<AppError> {
  warn(runtime, name, 'commerce: a payee onboarding call waits for a person', kind);
  return database.transaction(async (tx) => {
    const intent = await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
    if (intent === undefined) throw new Error(`${NAME}: the ask is not recorded`);
    // resolved meanwhile by another request: a retry reads how. Two different answers still reach a
    // person: the provider made two accounts (G-COM-002-9)
    if (
      intent.resolution !== null &&
      (kind !== 'PROVIDER_ANSWER_CONFLICT' || (await conflictWasClosed(runtime, tx, operationId)))
    ) {
      return unavailable();
    }
    await openHeldItem(runtime, tx, { operationId, paymentId: null }, kind, NAME);
    return held();
  }, AFTER_OUTSIDE);
}

/** The provider refused and did not act: the ask closes and a later request asks anew. */
async function closeAsk(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  actor: SetupActor,
  operationId: string,
): Promise<void> {
  const intent = await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
  if (intent?.resolution !== null) return;
  await runtime.onboardingIntents.resolveOnboardingIntent(
    tx,
    operationId,
    'NOT_APPLIED',
    runtime.clock(),
  );
  await auditOnboarding(runtime, tx, {
    actor,
    action: 'payee.onboarding.close',
    intent,
    resolution: 'NOT_APPLIED',
  });
}

/** The provider's hosted page of an answer, for the staff member only (PC-8). */
export function hostedOf(answer: PayeeOnboardingAnswer | null): PayeeOnboardingDto['onboarding'] {
  const hosted = answer?.onboarding ?? null;
  return hosted === null
    ? null
    : Object.freeze({ url: hosted.url, valid_until: hosted.expiresAt.toISOString() });
}

function viewOf(
  payeeOrganizationId: string,
  providers: RegisteredPaymentProviders,
  answer: PayeeOnboardingAnswer | null,
): PayeeOnboardingDto {
  return Object.freeze({
    payee_organization_id: payeeOrganizationId,
    provider: providers.provider,
    onboarding: hostedOf(answer),
  });
}

/** `StartPayeeOnboarding`: a staff member starts one contractor company's provider onboarding. */
export async function startPayeeOnboardingCommand(
  runtime: PayeeOnboardingRuntime,
  input: StartPayeeOnboardingInput,
): Promise<PayeeOnboardingDto> {
  const actor = userActor(input.actor, NAME);
  const payeeOrganizationId = readId(input.payeeOrganizationId, 'organization_id');
  const reason = reasonText(input.reason);
  return startSetup(runtime, {
    name: NAME,
    actor,
    payeeOrganizationId,
    reason,
    cancellation: input.cancellation,
    requirePermitted: () => requireOutsider(runtime, actor, payeeOrganizationId),
  });
}

/** One request for a company's setup: what it is, and the check of who may ask it. */
export interface SetupRequest {
  /** The operation, for the metrics only. */
  readonly name: string;
  readonly actor: SetupActor;
  readonly payeeOrganizationId: string;
  /** Staff give one, recorded in the audit only; a company acts for itself. */
  readonly reason?: string;
  readonly cancellation: ProviderCallContext['cancellation'] | undefined;
  /** Refuses whoever may not ask. It runs before anything is written or sent. */
  readonly requirePermitted: () => Promise<void>;
}

/** The start itself, whoever asks: one recorded request and one account for a company. */
export async function startSetup(
  runtime: PayeeOnboardingRuntime,
  request: SetupRequest,
): Promise<PayeeOnboardingDto> {
  const { actor, payeeOrganizationId, reason } = request;
  return observed(runtime, request.name, undefined, async () => {
    const providers = requireProviders(runtime);
    const database: Database = requireDatabase(runtime);
    await request.requirePermitted();
    const ask = (): Promise<Asked> =>
      database.transaction((tx) =>
        openAsk(runtime, tx, actor, providers.provider, payeeOrganizationId, reason),
      );
    let asked: Asked;
    try {
      asked = await ask();
    } catch (error) {
      // another request recorded the open ask without the lock (an older version): this one takes that ask
      if (!isAppError(error) || error.code !== COMMERCE_WRITE_CONFLICT.code) throw error;
      asked = await ask();
    }
    const { operationId } = asked.intent;
    if (asked.spare) {
      await database.transaction((tx) => endIfSpare(runtime, tx, actor, operationId));
      throw alreadyOnboarded();
    }
    const outcome: CallOutcome = await callPaymentProvider(
      database,
      providers,
      { operation: 'onboardPayee', input: { operationId, payeeOrganizationId } },
      contextOf(operationId, request.cancellation),
      {
        // a person may have ended the ask since it was read (`mayEndUntaken`): nothing goes out then
        beforeSend: async (tx) => {
          const now = await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
          if (now?.resolution !== null) throw unavailable();
        },
      },
    );
    switch (outcome.kind) {
      case 'MISMATCH':
        // the id is claimed with another request: nothing was sent now, but that one may have acted
        throw await handToPerson(
          runtime,
          database,
          operationId,
          'PROVIDER_CALL_MISMATCH',
          request.name,
        );
      case 'IN_PROGRESS':
        throw unavailable();
      case 'RECONCILE':
        throw await handToPerson(
          runtime,
          database,
          operationId,
          'PROVIDER_OUTCOME_UNKNOWN',
          request.name,
        );
      case 'RESULT':
        break;
    }
    const { result } = outcome;
    if (result.status === 'SUCCEEDED' && !outcome.conflict) {
      const { providerReference } = result;
      // an older version of the server may have recorded another account meanwhile: nobody gets the setup
      // address of this one
      const spare = await database.transaction(async (tx) => {
        const other = await endIfSpare(runtime, tx, actor, operationId, providerReference);
        if (other !== 'NO') return true;
        await recordReference(runtime, tx, actor, operationId, providerReference);
        return false;
      }, AFTER_OUTSIDE);
      if (spare) throw alreadyOnboarded();
      const answer =
        result.operation === 'onboardPayee'
          ? (result.answer as PayeeOnboardingAnswer | null)
          : null;
      return viewOf(payeeOrganizationId, providers, answer);
    }
    if (result.status === 'NOT_APPLIED') {
      if (!result.retryable) {
        await database.transaction(
          (tx) => closeAsk(runtime, tx, actor, operationId),
          AFTER_OUTSIDE,
        );
      }
      warn(runtime, request.name, 'commerce: a payee onboarding call was not taken', result.code);
      throw unavailable();
    }
    if (result.status === 'SUCCEEDED') {
      // ADR-0019 PC-9: the provider's answer disagrees with the call record's own; a person decides
      throw await handToPerson(
        runtime,
        database,
        operationId,
        'PROVIDER_ANSWER_CONFLICT',
        request.name,
      );
    }
    throw await handToPerson(
      runtime,
      database,
      operationId,
      'PROVIDER_OUTCOME_UNKNOWN',
      request.name,
    );
  });
}
