/**
 * @fixora/platform-payments/testing (FIX-COM-006 Part 1, plan D-7). TEST-ONLY by contract, like every
 * `@fixora/<package>/testing` entry: `@fixora/eslint-config` refuses the import outside test code,
 * `ARCH_DEPLOYABLE_TESTING_IMPORT` refuses it under `apps/<app>/src`, and `src/sources.test.ts` holds that
 * no production source in `apps/`, `domains/` or `platform/` names it or `testPaymentFact`. No
 * network, environment, clock, randomness or persistence.
 *
 * - `createScriptedPaymentProvider()`: both ports over `createScriptedFake` of
 *   `@fixora/platform-adapters/testing`, one script per method, so a test scripts every outcome,
 *   including each of the four provider failure codes, for every method.
 * - `testPaymentFact(...)`: a provider fact for rule tests, minted as the port mints one.
 * - `paymentWebhookData(...)`: the normalised payload a payment adapter's verifier returns.
 */
import { type Money, toWire } from '@fixora/money';
import type { ErrorDefinition } from '@fixora/platform-errors';
import { providerFailure } from '@fixora/platform-adapters';
import {
  type ScriptedFake,
  type ScriptedOutcome,
  createScriptedFake,
  fail,
  succeed,
} from '@fixora/platform-adapters/testing';
import type { JsonObject } from '@fixora/shared-types';

import {
  type PaymentFactOrigin,
  type PaymentFactOutcome,
  type PaymentProviderFact,
  mintPaymentFact,
} from './facts.js';
import {
  type MarketplacePayoutProvider,
  PAYMENT_GATEWAY_METHODS,
  PAYOUT_PROVIDER_METHODS,
  type PaymentFactSubject,
  type PaymentGateway,
  type PaymentGatewayMethod,
  type PaymentProviders,
  type PayoutProviderMethod,
} from './ports.js';

export { fail, succeed };
export type { ScriptedOutcome };

export type PaymentPortMethod = PaymentGatewayMethod | PayoutProviderMethod;

export const PAYMENT_PORT_METHODS: readonly PaymentPortMethod[] = Object.freeze([
  ...PAYMENT_GATEWAY_METHODS,
  ...PAYOUT_PROVIDER_METHODS,
]);

/** The provider label of the scripted fake; never a real provider's. */
export const SCRIPTED_PROVIDER = 'scripted';

export interface ScriptedPaymentProvider extends PaymentProviders {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
  /** One script per method: `scripts.capture.script(succeed(...))`. */
  readonly scripts: Readonly<Record<PaymentPortMethod, ScriptedFake<unknown, unknown>>>;
  /** The operation ids a method received, in call order (the provider's idempotency keys). */
  sentOperationIds(method: PaymentPortMethod): readonly string[];
}

export function createScriptedPaymentProvider(
  options: { readonly provider?: string } = {},
): ScriptedPaymentProvider {
  const provider = options.provider ?? SCRIPTED_PROVIDER;
  const scripts = Object.fromEntries(
    PAYMENT_PORT_METHODS.map((method) => [method, createScriptedFake()]),
  ) as Record<PaymentPortMethod, ScriptedFake<unknown, unknown>>;
  const sent = new Map<PaymentPortMethod, string[]>(PAYMENT_PORT_METHODS.map((m) => [m, []]));
  const method =
    (name: PaymentPortMethod) =>
    (input: unknown, context: Parameters<ScriptedFake<unknown, unknown>['invoke']>[1]) => {
      const operationId = (input as { readonly operationId?: unknown } | null)?.operationId;
      if (typeof operationId === 'string') sent.get(name)?.push(operationId);
      return scripts[name].invoke(input, context);
    };
  const gateway = Object.freeze(
    Object.fromEntries([
      ['provider', provider],
      ...PAYMENT_GATEWAY_METHODS.map((name) => [name, method(name)]),
    ]),
  ) as unknown as PaymentGateway;
  const payouts = Object.freeze(
    Object.fromEntries([
      ['provider', provider],
      ...PAYOUT_PROVIDER_METHODS.map((name) => [name, method(name)]),
    ]),
  ) as unknown as MarketplacePayoutProvider;
  return Object.freeze({
    gateway,
    payouts,
    scripts: Object.freeze(scripts),
    sentOperationIds: (name: PaymentPortMethod) => Object.freeze([...(sent.get(name) ?? [])]),
  });
}

/** A scripted provider failure of one of the four codes, with static labels. */
export function scriptedFailure(
  definition: ErrorDefinition,
  operation: PaymentPortMethod,
  provider: string = SCRIPTED_PROVIDER,
): ScriptedOutcome<never> {
  return fail(providerFailure(definition, { provider, operation }));
}

export interface TestPaymentFactInput {
  readonly subject?: PaymentFactSubject;
  readonly outcome?: PaymentFactOutcome;
  readonly providerReference?: string | null;
  readonly amount?: Money | null;
  readonly askedAmount?: Money | null;
  readonly occurredAt?: Date | null;
  readonly origin?: PaymentFactOrigin;
}

/**
 * TEST-ONLY: a provider fact as the port would mint it, for rule tests. Defaults: a confirmed capture
 * from a webhook, no amount (a test of a money confirmation passes the amount it expects).
 */
export function testPaymentFact(input: TestPaymentFactInput = {}): PaymentProviderFact {
  const outcome = input.outcome ?? 'CONFIRMED';
  return mintPaymentFact({
    subject: input.subject ?? 'CAPTURE',
    outcome,
    providerReference:
      input.providerReference === undefined ? 'ch_TEST_1' : input.providerReference,
    amount: input.amount ?? null,
    askedAmount: input.askedAmount ?? null,
    occurredAt:
      input.occurredAt === undefined
        ? outcome === 'UNKNOWN'
          ? null
          : new Date('2026-11-24T10:30:00.000Z')
        : input.occurredAt,
    origin: input.origin ?? {
      kind: 'PROVIDER_EVENT',
      source: 'payments.test',
      eventId: 'evt_TEST_1',
    },
  });
}

/** The normalised payload of a payment webhook (`readPaymentWebhook`'s input shape). */
export function paymentWebhookData(input: {
  readonly subject: PaymentFactSubject;
  readonly outcome: 'CONFIRMED' | 'DECLINED';
  readonly providerReference?: string | null;
  readonly amount?: Money | null;
  readonly occurredAt: Date;
}): JsonObject {
  return {
    subject: input.subject,
    outcome: input.outcome,
    provider_reference: input.providerReference ?? null,
    amount:
      input.amount === undefined || input.amount === null ? null : { ...toWire(input.amount) },
    occurred_at: input.occurredAt.toISOString(),
  };
}
