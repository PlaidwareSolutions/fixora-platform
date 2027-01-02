import {
  NEVER_CANCELLED,
  PROVIDER_REJECTED,
  type ProviderCallContext,
  isProviderFailure,
} from '@fixora/platform-adapters';
import { AFTER_OUTSIDE, type Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { getContext } from '@fixora/platform-observability';
import { type OnboardingAddress, askOnboardingAddress } from '@fixora/platform-payments';

import type { PayeeProviderReference } from '../../domain/aggregates/model.js';
import {
  COMMERCE_PAYEE_NOT_ONBOARDED,
  COMMERCE_PAYEE_ONBOARDING_HELD,
  COMMERCE_PAYEE_PAYOUTS_NOT_HELD,
  COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED,
  COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE,
  COMMERCE_PAYEE_SETUP_FINISHED,
} from '../../domain/errors/commerce-application-errors.js';
import { hasDifferentAnswers, heldItemOf } from './held-asks.js';
import {
  type PayeeOnboardingRuntime,
  type SetupRequest,
  recordSetupPerson,
  requireNoPayoutSentBy,
  requireOutsider,
} from './payee-onboarding.js';
import { readAndStorePayeeStatus } from './payee-status.js';
import { reasonText } from './reason-text.js';
import { observed, readId, requireDatabase, requireProviders, userActor } from './runtime.js';

/**
 * `RenewPayeeOnboardingAddress` (G-COM-002-11 (a); `docs/implementation/G-COM-002-9-plan.md`, section 7;
 * test money only): a company has its account at the provider, but the address where it finishes its
 * setup was lost or ran out. A staff member asks for another one and hands it over. It creates nothing
 * that lasts and moves no money, so it is not a recorded call (ADR-0019 PC-1, note of 2026-12-25): each
 * press asks anew, and nothing is sent again by itself. The address is answered once and never stored,
 * logged or audited (PC-8). It lets its holder enter the bank account, so a company that has finished,
 * or whose account is with a person, gets none.
 */
export interface RenewPayeeOnboardingAddressInput {
  readonly actor: unknown;
  readonly payeeOrganizationId: unknown;
  /** A reason text, recorded in the audit only. */
  readonly reason: unknown;
  readonly cancellation?: ProviderCallContext['cancellation'];
}

export interface PayeeOnboardingAddressDto {
  readonly payee_organization_id: string;
  readonly onboarding: { readonly url: string; readonly valid_until: string };
}

const NAME = 'RenewPayeeOnboardingAddress';

/** The company's recorded account, unless a person has, or is about to get, an item about it. */
async function settledAccount(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  payeeOrganizationId: string,
  provider: string,
): Promise<PayeeProviderReference> {
  const { onboardingIntents, payeeReferences } = runtime;
  // no later ask is recorded while a person has the item of an earlier one: the last one tells
  const last = await onboardingIntents.loadLastOnboardingIntent(tx, payeeOrganizationId, provider);
  if (
    last !== undefined &&
    ((await heldItemOf(runtime, tx, last.operationId)) !== undefined ||
      // a second account is saved and nobody was told yet (G-COM-002-28)
      (await hasDifferentAnswers(runtime, tx, last.operationId)))
  ) {
    throw new AppError(COMMERCE_PAYEE_ONBOARDING_HELD);
  }
  const recorded = await payeeReferences.loadPayeeReference(tx, payeeOrganizationId, provider);
  if (recorded === undefined) throw new AppError(COMMERCE_PAYEE_NOT_ONBOARDED);
  return recorded;
}

export async function renewPayeeOnboardingAddressCommand(
  runtime: PayeeOnboardingRuntime,
  input: RenewPayeeOnboardingAddressInput,
): Promise<PayeeOnboardingAddressDto> {
  const actor = userActor(input.actor, NAME);
  const payeeOrganizationId = readId(input.payeeOrganizationId, 'organization_id');
  const reason = reasonText(input.reason);
  return renewSetupAddress(runtime, {
    name: NAME,
    actor,
    payeeOrganizationId,
    reason,
    cancellation: input.cancellation,
    requirePermitted: () => requireOutsider(runtime, actor, payeeOrganizationId),
  });
}

/** The new address itself, whoever asks. */
export async function renewSetupAddress(
  runtime: PayeeOnboardingRuntime,
  request: SetupRequest,
): Promise<PayeeOnboardingAddressDto> {
  const { actor, payeeOrganizationId, reason } = request;
  return observed(runtime, request.name, undefined, async () => {
    const providers = requireProviders(runtime);
    const database = requireDatabase(runtime);
    const { provider } = providers;
    await request.requirePermitted();

    const context: ProviderCallContext = Object.freeze({
      correlationId: getContext()?.correlation_id ?? runtime.newId(),
      cancellation: request.cancellation ?? NEVER_CANCELLED,
    });
    /** The last request was refused for good, or is withheld: sending it again now does not help. */
    let refused = false;
    /** One request; a provider failure is answered as `undefined` and logged by its code only. */
    const ask = async <T>(send: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await send();
      } catch (error) {
        if (!isProviderFailure(error)) throw error;
        refused = error.code === PROVIDER_REJECTED.code;
        try {
          runtime.logger.warn('commerce: no onboarding address was answered', {
            operation: request.name,
            outcome: error.code,
          });
        } catch {
          // telemetry never fails the work
        }
        return undefined;
      }
    };
    const noAddress = () =>
      new AppError(
        refused ? COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED : COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE,
      );
    const account = (tx: Transaction) => settledAccount(runtime, tx, payeeOrganizationId, provider);
    const audit = (tx: Transaction, action: string, more: object, why?: string) =>
      runtime.audit(tx, {
        actor: { type: 'user', id: actor.userId },
        action,
        resource: { type: 'payee', id: payeeOrganizationId },
        ...(why === undefined ? {} : { reason: why }),
        after: { provider, ...more, ...(actor.by === undefined ? {} : { by: actor.by }) },
      });

    const recorded = await database.transaction(async (tx) => {
      // asked again when this person is recorded; here so that nobody waits for the provider in vain
      await requireNoPayoutSentBy(runtime, tx, actor, { payeeOrganizationId, provider });
      return account(tx);
    });
    const payeeReference = recorded.providerPayeeReference;
    // stored too: the same answer decides whether the company may be charged for (G-COM-002-7)
    const status = await ask(() => readAndStorePayeeStatus(runtime, providers, recorded, context));
    if (status === undefined) throw noAddress();
    if (status === 'ACTIVE') throw new AppError(COMMERCE_PAYEE_SETUP_FINISHED);
    // it is finished too, but the provider pays it out by itself: no address mends that, a person does
    if (status === 'AUTOMATIC_PAYOUTS') {
      try {
        // the status only: never the company or its account
        runtime.logger.warn('commerce: no onboarding address was asked for', {
          operation: request.name,
          outcome: status,
        });
      } catch {
        // telemetry never fails the work
      }
      throw new AppError(COMMERCE_PAYEE_PAYOUTS_NOT_HELD);
    }
    // written and committed before the request goes out, and only if the account still stands alone
    await database.transaction(async (tx) => {
      await account(tx);
      await recordSetupPerson(runtime, tx, actor, { payeeOrganizationId, provider });
      await audit(tx, 'payee.onboarding.address', {}, reason);
    });
    const address: OnboardingAddress | undefined = await ask(() =>
      askOnboardingAddress(providers, { payeeReference }, context),
    );
    await database.transaction(
      (tx) => audit(tx, 'payee.onboarding.address-answer', { answered: address !== undefined }),
      AFTER_OUTSIDE,
    );
    if (address === undefined) throw noAddress();
    return Object.freeze({
      payee_organization_id: payeeOrganizationId,
      onboarding: Object.freeze({
        url: address.url,
        valid_until: address.expiresAt.toISOString(),
      }),
    });
  });
}
