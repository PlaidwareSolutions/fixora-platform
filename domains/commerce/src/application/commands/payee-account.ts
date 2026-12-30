import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { PayeeOnboardingAnswer } from '@fixora/platform-payments';

import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { closeItem } from './advance.js';
import {
  ReferenceAlreadyStored,
  hasDifferentAnswers,
  replaceWithConflict,
  standingOf,
} from './held-asks.js';
import {
  type PayeeOnboardingRuntime,
  auditOnboarding,
  hostedOf,
  recordSetupPerson,
} from './payee-onboarding.js';
import {
  type RecoverableAsk,
  type RecoveryInput,
  type RecoveryRequest,
  type RecoveryResult,
  readRecoveryRequest,
  recoverRecord,
  requireAllowedNow,
  requireRecoverable,
} from './record-recovery.js';
import {
  type UserActor,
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
 * `RecoverPayeeAccount` (G-COM-002-11 (b); ADR-0019, amendment 2026-12-24, part B; test money only):
 * the provider's answer about a contractor company's account was lost, so that company cannot be
 * paid. A staff member looks for the account, confirms it, or sends the same request again
 * (`record-recovery.ts`), from the item, which names no payment. It moves no money.
 *
 * The hosted onboarding address comes with the answer to a repeat only. It is answered once and never
 * stored, logged or audited (ADR-0019 PC-8).
 */
export type RecoverPayeeAccountInput = RecoveryInput;

export interface PayeeAccountDto {
  readonly payee_organization_id: string;
  readonly reconciliation_item_id: string;
  readonly result: RecoveryResult;
  readonly provider_created_at: string | null;
  readonly onboarding: { readonly url: string; readonly valid_until: string } | null;
}

const NAME = 'RecoverPayeeAccount';

/** Checks everything, records who asks for what and why, and commits before any provider call. */
async function recordAsk(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  actor: UserActor,
  input: RecoverPayeeAccountInput,
  request: RecoveryRequest,
): Promise<{ readonly payeeOrganizationId: string; readonly ask: RecoverableAsk }> {
  const itemId = readId(input.reconciliationItemId, 'reconciliation_item_id');
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  const operationId =
    item === undefined ? undefined : await runtime.reconciliation.operationOfItem(tx, itemId);
  const intent =
    operationId === undefined
      ? undefined
      : await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
  // an item of a payment, a payout or an unmatched report is not found through this command
  if (item === undefined || intent === undefined) {
    throw new AppError(COMMERCE_RECONCILIATION_ITEM_NOT_FOUND);
  }
  const { payeeOrganizationId } = intent;
  if ((await organizationsOf(runtime, actor.userId)).includes(payeeOrganizationId)) {
    throw notParticipant();
  }
  requireExpectedVersion(item.version, input.expectedVersion);
  await requireRecoverable(runtime, tx, itemId, intent, request);
  await requireAllowedNow(tx, request, intent.operationId);
  const write = (inner: Transaction, step: string, resolution: string | null, why?: string) =>
    auditOnboarding(runtime, inner, {
      actor,
      action: `payee.onboarding.${step}`,
      intent,
      resolution,
      ...(why === undefined ? {} : { reason: why }),
    });
  // a repeat may answer the setup address, and a confirmation says which account is the company's
  if (request.action !== 'LOOK') await recordSetupPerson(runtime, tx, actor, intent);
  await write(tx, request.action.toLowerCase(), null, request.reason);

  const locked = (inner: Transaction) =>
    runtime.onboardingIntents.lockOnboardingIntent(inner, intent.operationId);
  const end = async (inner: Transaction, resolution: 'RECORDED' | 'NOT_APPLIED', step: string) => {
    await runtime.onboardingIntents.resolveOnboardingIntent(
      inner,
      intent.operationId,
      resolution,
      runtime.clock(),
    );
    await write(inner, step, resolution);
  };
  const conflict = async (inner: Transaction): Promise<'CONFLICT'> => {
    const now = await locked(inner);
    return replaceWithConflict(
      runtime,
      inner,
      { operationId: intent.operationId, paymentId: null },
      itemId,
      actor.userId,
      NAME,
      () => write(inner, 'conflict', now?.resolution ?? null),
    );
  };
  /** How the account stands to what is stored, with or without a provider call. */
  const standing = async (inner: Transaction, reference: string) => {
    const { payeeReferences } = runtime;
    const own = await payeeReferences.loadPayeeReference(
      inner,
      payeeOrganizationId,
      intent.provider,
    );
    const holder = await payeeReferences.loadPayeeByReference(inner, intent.provider, reference);
    return standingOf(reference, own?.providerPayeeReference, holder !== undefined);
  };
  const ask: RecoverableAsk = Object.freeze({
    provider: intent.provider,
    call: {
      operation: 'onboardPayee' as const,
      input: { operationId: intent.operationId, payeeOrganizationId },
    },
    stillSendable: async (inner: Transaction) => {
      await requireRecoverable(runtime, inner, itemId, await locked(inner));
      const own = await runtime.payeeReferences.loadPayeeReference(
        inner,
        payeeOrganizationId,
        intent.provider,
      );
      if (own !== undefined) throw new ReferenceAlreadyStored();
    },
    isHeld: async (inner: Transaction, reference: string) =>
      (await standing(inner, reference)) === 'TAKEN',
    store: async (inner: Transaction, reference: string) => {
      const current = await locked(inner);
      const now = await standing(inner, reference);
      // a stored account is never replaced nor stored twice. Or the request's own answer came after
      // the confirmation and named another account
      if (now === 'TAKEN' || (await hasDifferentAnswers(runtime, inner, intent.operationId))) {
        return conflict(inner);
      }
      if (current?.resolution === null) {
        if (now === 'FREE') {
          await runtime.payeeReferences.recordPayeeReference(inner, {
            payeeOrganizationId,
            provider: intent.provider,
            providerPayeeReference: reference,
            recordedAt: runtime.clock(),
          });
        }
        await end(inner, 'RECORDED', 'record');
      } else if (now === 'FREE') {
        // the ask ended without this account
        return conflict(inner);
      }
      await closeItem(runtime, inner, itemId, actor.userId);
      return 'RECORDED' as const;
    },
    conflict,
    refused: async (inner: Transaction) => {
      if ((await locked(inner))?.resolution === null) await end(inner, 'NOT_APPLIED', 'close');
    },
  });
  return Object.freeze({ payeeOrganizationId, ask });
}

export async function recoverPayeeAccountCommand(
  runtime: PayeeOnboardingRuntime,
  input: RecoverPayeeAccountInput,
): Promise<PayeeAccountDto> {
  const actor = userActor(input.actor, NAME);
  const itemId = readId(input.reconciliationItemId, 'reconciliation_item_id');
  return observed(runtime, NAME, itemId, async () => {
    const request = readRecoveryRequest(input);
    requireProviders(runtime);
    const database = requireDatabase(runtime);
    const { payeeOrganizationId, ask } = await database.transaction((tx) =>
      recordAsk(runtime, tx, actor, input, request),
    );
    const outcome = await recoverRecord(runtime, database, ask, request, input.cancellation);
    const { answered } = outcome;
    return Object.freeze({
      payee_organization_id: payeeOrganizationId,
      reconciliation_item_id: itemId,
      result: outcome.result,
      provider_created_at: outcome.providerCreatedAt?.toISOString() ?? null,
      onboarding: hostedOf(
        answered?.status === 'SUCCEEDED' && answered.operation === 'onboardPayee'
          ? (answered.answer as PayeeOnboardingAnswer | null)
          : null,
      ),
    });
  });
}
