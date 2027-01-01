import { isProviderLabel } from '@fixora/platform-adapters';
import { isWebhookProvider } from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import {
  type MarketplacePayoutProvider,
  PAYMENT_GATEWAY_METHODS,
  PAYOUT_PROVIDER_METHODS,
  type PaymentGateway,
  type PaymentProviders,
} from './ports.js';

/**
 * Registered providers (FIX-COM-006 review C2). Every function of this package that calls a provider
 * (the call orchestrator, the call resolution, the status reads) takes only a pair of ports
 * `registerPaymentProviders` returned, so an arbitrary object shaped like a provider can never yield
 * a minted fact. `registerPaymentProviders` is for the deployables' composition roots and test support
 * only: `src/sources.test.ts` holds that no other production source names it.
 */
export interface RegisteredPaymentProviders extends PaymentProviders {
  /** The provider label both ports carry. */
  readonly provider: string;
}

const REGISTERED = new WeakSet<object>();

function hasMethods(value: unknown, methods: readonly string[]): boolean {
  return isRecord(value) && methods.every((method) => typeof value[method] === 'function');
}

/** Registers the composed ports of one provider; a malformed pair is a `TypeError`. */
export function registerPaymentProviders(providers: {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
}): RegisteredPaymentProviders {
  if (
    !isRecord(providers) ||
    !hasMethods(providers.gateway, PAYMENT_GATEWAY_METHODS) ||
    typeof providers.gateway.raisesHolds !== 'boolean' ||
    !hasMethods(providers.payouts, PAYOUT_PROVIDER_METHODS) ||
    typeof providers.payouts.onboardsPayees !== 'boolean'
  ) {
    throw new TypeError('registerPaymentProviders: both ports with every method are required');
  }
  const { gateway, payouts } = providers;
  const provider = gateway.provider;
  if (!isWebhookProvider(provider) || !isProviderLabel(provider) || payouts.provider !== provider) {
    throw new TypeError(
      'registerPaymentProviders: both ports must carry the same lower-case provider label',
    );
  }
  const registered = Object.freeze({ provider, gateway, payouts });
  REGISTERED.add(registered);
  return registered;
}

export function isRegisteredPaymentProviders(value: unknown): value is RegisteredPaymentProviders {
  return typeof value === 'object' && value !== null && REGISTERED.has(value);
}

export function assertRegistered(
  value: unknown,
  where: string,
): asserts value is RegisteredPaymentProviders {
  if (!isRegisteredPaymentProviders(value)) {
    throw new TypeError(`${where}: providers must be the ports registerPaymentProviders returned`);
  }
}
