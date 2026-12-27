import type { ProviderCallContext } from '@fixora/platform-adapters';
import { isInsideTransaction } from '@fixora/platform-database';

import { isProviderReference, readOnboardingAddress } from './answers.js';
import type { OnboardingAddress } from './ports.js';
import { type RegisteredPaymentProviders, assertRegistered } from './providers.js';
import { guarded } from './reads.js';

/**
 * Another hosted onboarding address for a payee's account that exists (G-COM-002-11 (a); ADR-0019
 * PC-1, note of 2026-12-25). It is not a recorded call: it makes no account and moves no money, and a
 * record could never answer the address again (PC-8). So each request asks anew and is sent once; when
 * its answer is lost, a person asks for another. The address is for the caller's one answer only.
 */
export async function askOnboardingAddress(
  providers: RegisteredPaymentProviders,
  input: { readonly payeeReference: string },
  context: ProviderCallContext,
): Promise<OnboardingAddress> {
  assertRegistered(providers, 'askOnboardingAddress');
  if (!isProviderReference(input.payeeReference)) {
    throw new TypeError('askOnboardingAddress: the payee reference must be a provider reference');
  }
  if (isInsideTransaction()) {
    throw new TypeError("askOnboardingAddress: must not run inside a caller's transaction");
  }
  return guarded(
    providers.provider,
    'createOnboardingAddress',
    () => providers.payouts.createOnboardingAddress(input, context),
    readOnboardingAddress,
  );
}
