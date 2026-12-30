import { hasDifferentAnswers, heldItemOf } from '../commands/held-asks.js';
import { type PayeeOnboardingRuntime, requireOutsider } from '../commands/payee-onboarding.js';
import { readId, requireDatabase, userActor } from '../commands/runtime.js';

/**
 * How far the payment setup of a contractor company is, so that the staff page offers the start of it only where it
 * can work (FIX-OPSW-008). It reads Fixora's own records and asks no provider, and it never names the account.
 *
 * - `NOT_AVAILABLE`: no account, and none can be made here: no payment provider is selected, or the setup is
 *   withheld in this environment (P2-O4).
 * - `NOT_STARTED`: no account, and no request for one.
 * - `STARTED`: a request without its final answer. The same start again repeats that request and makes no second
 *   account.
 * - `NEEDS_PERSON`: an open item about the account comes first.
 * - `HAS_ACCOUNT`: the account is recorded. The company may still have to finish its details.
 *
 * It decides nothing: the start itself checks everything again, under its lock.
 */
export const PAYEE_SETUP_STATES = Object.freeze([
  'NOT_AVAILABLE',
  'NOT_STARTED',
  'STARTED',
  'NEEDS_PERSON',
  'HAS_ACCOUNT',
] as const);
export type PayeeSetupState = (typeof PAYEE_SETUP_STATES)[number];

export interface PayeeSetupDto {
  readonly payee_organization_id: string;
  readonly state: PayeeSetupState;
  /** Whether a setup address can be made here at all: a fact of the environment, not of the company. */
  readonly addresses_available: boolean;
}

export interface GetPayeeSetupInput {
  readonly actor: unknown;
  readonly payeeOrganizationId: unknown;
}

const NAME = 'GetPayeeSetup';

/** Refused as the start is: a company that is none, and a staff member who belongs to it. */
export async function getPayeeSetup(
  runtime: PayeeOnboardingRuntime,
  input: GetPayeeSetupInput,
): Promise<PayeeSetupDto> {
  const actor = userActor(input.actor, NAME);
  const payeeOrganizationId = readId(input.payeeOrganizationId, 'organization_id');
  await requireOutsider(runtime, actor, payeeOrganizationId);
  const { providers, onboardingIntents, payeeReferences } = runtime;
  // a fact of the port's settings, never a call
  const payouts = providers?.payouts;
  const addressesAvailable = payouts?.onboardsPayees === true;
  const answer = (state: PayeeSetupState): PayeeSetupDto =>
    Object.freeze({
      payee_organization_id: payeeOrganizationId,
      state,
      addresses_available: addressesAvailable,
    });
  if (providers === undefined) return answer('NOT_AVAILABLE');
  const { provider } = providers;
  return requireDatabase(runtime).transaction(async (tx) => {
    // no later request is recorded while a person has the item of an earlier one, so the last one tells
    const last = await onboardingIntents.loadLastOnboardingIntent(
      tx,
      payeeOrganizationId,
      provider,
    );
    if (
      last !== undefined &&
      ((await heldItemOf(runtime, tx, last.operationId)) !== undefined ||
        (await hasDifferentAnswers(runtime, tx, last.operationId)))
    ) {
      return answer('NEEDS_PERSON');
    }
    // read after the request, as the start does: both are written in one commit
    const recorded = await payeeReferences.loadPayeeReference(tx, payeeOrganizationId, provider);
    if (recorded !== undefined) return answer('HAS_ACCOUNT');
    if (!addressesAvailable) return answer('NOT_AVAILABLE');
    return answer(last?.resolution === null ? 'STARTED' : 'NOT_STARTED');
  });
}
