import type { ProviderCallContext } from '@fixora/platform-adapters';
import { AppError, isAppError } from '@fixora/platform-errors';

import {
  COMMERCE_PAYEE_ONBOARDING_HELD,
  COMMERCE_PAYEE_PAYOUTS_NOT_HELD,
  COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED,
  COMMERCE_PAYEE_SETUP_BEING_PREPARED,
} from '../../domain/errors/commerce-application-errors.js';
import {
  type PayeeOnboardingRuntime,
  type SetupActor,
  type SetupRequest,
  requireContractor,
  startSetup,
} from './payee-onboarding.js';
import { renewSetupAddress } from './payee-setup-address.js';
import { readId, requireProviders, userActor } from './runtime.js';

/**
 * `StartOwnPayeeSetup` and `RenewOwnPayeeSetupAddress` (FIX-CON-013 Part 2; owner decision 2026-12-24, OD-W6-21
 * option B; test money only): the company's own administrator starts the setup at the payment provider, or gets
 * another address to go on with it. The request, the lock and the account are those of the staff commands, so a
 * company has one account whoever asks first. The route authorised `payee.onboard-own` in this company, which
 * only its administrator holds, with a recent sign-in. Two things differ:
 *
 * - Where setup is withheld, the request is refused before anything is written or sent.
 * - The company is not told that a person looks into its account or which setting is wrong: both read as
 *   `COMMERCE_PAYEE_SETUP_BEING_PREPARED`.
 */
export interface OwnPayeeSetupInput {
  readonly actor: unknown;
  readonly contractorId: unknown;
  readonly cancellation?: ProviderCallContext['cancellation'];
}

export interface OwnPayeeSetupStartedDto {
  readonly contractor_id: string;
  /** The provider's page, answered once and kept nowhere; `null` when the start succeeded and no address came. */
  readonly onboarding: { readonly url: string; readonly valid_until: string } | null;
}

export interface OwnPayeeSetupAddressDto extends OwnPayeeSetupStartedDto {
  readonly onboarding: { readonly url: string; readonly valid_until: string };
}

const NOT_TOLD: ReadonlySet<string> = new Set([
  COMMERCE_PAYEE_ONBOARDING_HELD.code,
  COMMERCE_PAYEE_PAYOUTS_NOT_HELD.code,
]);

function ownRequest(
  runtime: PayeeOnboardingRuntime,
  name: string,
  input: OwnPayeeSetupInput,
): SetupRequest {
  const { type, userId } = userActor(input.actor, name);
  const actor: SetupActor = Object.freeze({ type, userId, by: 'company' });
  const payeeOrganizationId = readId(input.contractorId, 'contractor_id');
  return {
    name,
    actor,
    payeeOrganizationId,
    cancellation: input.cancellation,
    requirePermitted: async () => {
      const { onboardsPayees } = requireProviders(runtime).payouts;
      if (!onboardsPayees) throw new AppError(COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED);
      await requireContractor(runtime, payeeOrganizationId);
    },
  };
}

async function toldToCompany<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isAppError(error) && NOT_TOLD.has(error.code)) {
      throw new AppError(COMMERCE_PAYEE_SETUP_BEING_PREPARED);
    }
    throw error;
  }
}

export async function startOwnPayeeSetupCommand(
  runtime: PayeeOnboardingRuntime,
  input: OwnPayeeSetupInput,
): Promise<OwnPayeeSetupStartedDto> {
  const request = ownRequest(runtime, 'StartOwnPayeeSetup', input);
  const { onboarding } = await toldToCompany(startSetup(runtime, request));
  return Object.freeze({ contractor_id: request.payeeOrganizationId, onboarding });
}

export async function renewOwnPayeeSetupAddressCommand(
  runtime: PayeeOnboardingRuntime,
  input: OwnPayeeSetupInput,
): Promise<OwnPayeeSetupAddressDto> {
  const request = ownRequest(runtime, 'RenewOwnPayeeSetupAddress', input);
  const { onboarding } = await toldToCompany(renewSetupAddress(runtime, request));
  return Object.freeze({ contractor_id: request.payeeOrganizationId, onboarding });
}
