import assert from 'node:assert/strict';

import { type Money, isMoney, money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  type ProviderCallContext,
  type ProviderFailureCode,
  isProviderFailure,
} from '@fixora/platform-adapters';

import {
  readCustomerReferenceAnswer,
  readMoneyCallAnswer,
  readPayeeOnboardingAnswer,
  readPayeeStatusAnswer,
  readPaymentEntry,
  readReleaseAuthorizationAnswer,
  readStatusAnswer,
} from './answers.js';
import {
  type MarketplacePayoutProvider,
  type MoneyCallStatus,
  PAYEE_STATUSES,
  type PaymentGateway,
  type StatusAnswer,
  isMutatingOperation,
} from './ports.js';

/**
 * The one suite every payment provider passes (FIX-COM-006, box 4: "the adapter passes the same port
 * suite as the fake"). TEST-ONLY, on `@fixora/platform-payments/testing`. It names no vendor and no
 * test framework: a provider's test file turns each case into a test.
 *
 * A provider's side (`PortUnderTest`) only prepares its ports to give the outcome a case names. What
 * is asked, and what must then come back, is written here once: the port's own validators accept the
 * answer, the amount is the amount asked for, a failure is one of the four codes under the provider's
 * and the method's labels, and a call that may change something reaches the provider once, under
 * Fixora's operation id.
 *
 * `CASES` is keyed by the methods of the two interfaces, so a new port method does not compile without
 * its cases; and the first case compares the table with the methods the provider's objects really
 * have, so it does not pass without them either.
 */
type MethodsOf<Port> = Exclude<keyof Port, 'provider'>;
export type PortMethod = MethodsOf<PaymentGateway> | MethodsOf<MarketplacePayoutProvider>;

/** What a provider can be made to do. `ANSWERED`: the call has one good answer and no status. */
export type PortOutcome =
  | 'ANSWERED'
  | MoneyCallStatus
  | (typeof PAYEE_STATUSES)[number]
  | 'NOT_FOUND'
  /** A release only: the hold had ended before this call (ADR-0023 RH-9). */
  | 'ALREADY_ENDED'
  | ProviderFailureCode;

export interface PortUnderTest {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
  /** The operation ids the provider received, one for each request that carried one. */
  sentOperationIds(): readonly string[];
}

export interface PortSuiteHost {
  /** The provider's own form of the references a call names. */
  readonly references: {
    readonly payee: string;
    readonly customer: string;
    readonly paymentMethod: string;
    readonly authorization: string;
    readonly capture: string;
    readonly payout: string;
  };
  /** Fresh ports that will give this outcome to the next call of this method. */
  prepare(method: PortMethod, outcome: PortOutcome): PortUnderTest;
}

const USD = (minor: bigint): Money => money(minor, 'USD');
/** Test amounts: what each call asks for, so what a good answer must state. */
export const PORT_SUITE_AMOUNTS = Object.freeze({
  authorize: USD(12_550n),
  adjustAuthorization: USD(15_000n),
  releaseAuthorization: USD(15_000n),
  capture: USD(14_000n),
  platformFee: USD(2_100n),
  refund: USD(4_000n),
  createPayout: USD(11_464n),
});
export const PORT_SUITE_OPERATION_ID = '00000000-0000-4000-8000-0000000005e7';
const PERSON = '00000000-0000-4000-8000-0000000005e8';
const CONTEXT: ProviderCallContext = Object.freeze({
  correlationId: 'payment-port-suite',
  cancellation: NEVER_CANCELLED,
});

type References = PortSuiteHost['references'];
interface MethodCases {
  readonly call: (ports: PortUnderTest, references: References) => Promise<unknown>;
  /** Every outcome but the four failures, which every method has, with what the answer must be. */
  readonly answers: Readonly<
    Partial<Record<PortOutcome, (answer: unknown, references: References) => void>>
  >;
}

const id = { operationId: PORT_SUITE_OPERATION_ID };

/** A call that moves money: a success states exactly the amount asked for. */
function moneyAnswers(asked: Money): MethodCases['answers'] {
  const read = (status: MoneyCallStatus) => (answer: unknown) => {
    const valid = readMoneyCallAnswer(answer);
    assert.equal(valid.status, status);
    if (status === 'SUCCEEDED') assertAmount(valid.amount, asked);
  };
  return {
    SUCCEEDED: read('SUCCEEDED'),
    PENDING: read('PENDING'),
    DECLINED: read('DECLINED'),
  };
}

/** A status read: what the provider shows, or that it shows nothing (which proves nothing). */
function readAnswers(
  subjects: Parameters<typeof readStatusAnswer>[1],
  recorded: Money,
): MethodCases['answers'] {
  const read = (status: MoneyCallStatus) => (answer: unknown) => {
    const valid: StatusAnswer = readStatusAnswer(answer, subjects);
    assert.ok(valid.found, 'the provider shows it');
    assert.equal(valid.status, status);
    if (status === 'SUCCEEDED') assertAmount(valid.amount, recorded);
  };
  return {
    SUCCEEDED: read('SUCCEEDED'),
    PENDING: read('PENDING'),
    DECLINED: read('DECLINED'),
    NOT_FOUND: (answer) => {
      assert.deepEqual(readStatusAnswer(answer, subjects), { found: false });
    },
  };
}

/**
 * A release (ADR-0023): it names the hold it was asked to end, and says whether that hold had ended
 * before. It has no pending answer: a hold is there or it is not.
 */
function releaseAnswers(asked: Money): MethodCases['answers'] {
  const ended = (already: boolean) => (answer: unknown, references: References) => {
    const valid = readReleaseAuthorizationAnswer(answer);
    assert.equal(valid.status, 'SUCCEEDED');
    assertAmount(valid.amount, asked);
    assert.equal(valid.providerReference, references.authorization, 'the hold asked for');
    assert.equal(valid.holdAlreadyEnded, already);
  };
  return {
    SUCCEEDED: ended(false),
    ALREADY_ENDED: ended(true),
    DECLINED: (answer, references) => {
      const valid = readReleaseAuthorizationAnswer(answer);
      assert.equal(valid.status, 'DECLINED');
      assert.equal(valid.providerReference, references.authorization, 'the hold asked for');
    },
  };
}

function assertAmount(stated: Money | null, asked: Money): void {
  assert.ok(isMoney(stated), 'a success states its amount');
  assert.deepEqual(
    [stated.amountMinor, stated.currency],
    [asked.amountMinor, asked.currency],
    'the amount asked for',
  );
}

const AMOUNTS = PORT_SUITE_AMOUNTS;

const CASES: Readonly<Record<PortMethod, MethodCases>> = {
  createCustomerReference: {
    call: ({ gateway }, { payee }) =>
      gateway.createCustomerReference(
        { ...id, customerId: PERSON, payeeReference: payee },
        CONTEXT,
      ),
    answers: { ANSWERED: (answer) => void readCustomerReferenceAnswer(answer) },
  },
  createPaymentEntry: {
    call: ({ gateway }, { customer }) =>
      gateway.createPaymentEntry({ ...id, customerReference: customer, currency: 'USD' }, CONTEXT),
    answers: { ANSWERED: (answer) => void readPaymentEntry(answer) },
  },
  authorize: {
    call: ({ gateway }, { customer, paymentMethod }) =>
      gateway.authorize(
        {
          ...id,
          customerReference: customer,
          paymentMethodReference: paymentMethod,
          amount: AMOUNTS.authorize,
        },
        CONTEXT,
      ),
    answers: moneyAnswers(AMOUNTS.authorize),
  },
  adjustAuthorization: {
    call: ({ gateway }, { authorization }) =>
      gateway.adjustAuthorization(
        { ...id, authorizationReference: authorization, amount: AMOUNTS.adjustAuthorization },
        CONTEXT,
      ),
    answers: moneyAnswers(AMOUNTS.adjustAuthorization),
  },
  releaseAuthorization: {
    call: ({ gateway }, { authorization }) =>
      gateway.releaseAuthorization(
        { ...id, authorizationReference: authorization, amount: AMOUNTS.releaseAuthorization },
        CONTEXT,
      ),
    answers: releaseAnswers(AMOUNTS.releaseAuthorization),
  },
  capture: {
    call: ({ gateway }, { authorization }) =>
      gateway.capture(
        {
          ...id,
          authorizationReference: authorization,
          amount: AMOUNTS.capture,
          platformFee: AMOUNTS.platformFee,
        },
        CONTEXT,
      ),
    answers: moneyAnswers(AMOUNTS.capture),
  },
  refund: {
    call: ({ gateway }, { capture }) =>
      gateway.refund({ ...id, captureReference: capture, amount: AMOUNTS.refund }, CONTEXT),
    answers: moneyAnswers(AMOUNTS.refund),
  },
  getPaymentStatus: {
    call: ({ gateway }, { capture }) =>
      gateway.getPaymentStatus({ subject: 'CAPTURE', providerReference: capture }, CONTEXT),
    answers: readAnswers(['CAPTURE'], AMOUNTS.capture),
  },
  onboardPayee: {
    call: ({ payouts }) => payouts.onboardPayee({ ...id, payeeOrganizationId: PERSON }, CONTEXT),
    answers: { ANSWERED: (answer) => void readPayeeOnboardingAnswer(answer) },
  },
  getPayeeStatus: {
    call: ({ payouts }, { payee }) => payouts.getPayeeStatus({ payeeReference: payee }, CONTEXT),
    answers: Object.fromEntries(
      PAYEE_STATUSES.map((status) => [
        status,
        (answer: unknown) => {
          assert.equal(readPayeeStatusAnswer(answer).status, status);
        },
      ]),
    ),
  },
  createPayout: {
    call: ({ payouts }, { payee }) =>
      payouts.createPayout({ ...id, payeeReference: payee, amount: AMOUNTS.createPayout }, CONTEXT),
    answers: moneyAnswers(AMOUNTS.createPayout),
  },
  getPayoutStatus: {
    call: ({ payouts }, { payout }) =>
      payouts.getPayoutStatus({ providerReference: payout }, CONTEXT),
    answers: readAnswers(['PAYOUT_RELEASE', 'PAYOUT_PAID'], AMOUNTS.createPayout),
  },
};

const FAILURES: readonly ProviderFailureCode[] = Object.freeze([
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_REJECTED',
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_INVALID_RESPONSE',
]);

const methodsOf = (port: object): string[] => Object.keys(port).filter((key) => key !== 'provider');

/** The suite for one provider: a name and a check for each case. */
export function paymentPortSuite(
  host: PortSuiteHost,
): readonly { readonly name: string; readonly run: () => Promise<void> }[] {
  const suite: { name: string; run: () => Promise<void> }[] = [
    {
      name: 'every method of both ports has its cases in this suite',
      run: () =>
        Promise.resolve().then(() => {
          const { gateway, payouts } = host.prepare('capture', 'SUCCEEDED');
          assert.deepEqual(
            [...methodsOf(gateway), ...methodsOf(payouts)].sort(),
            Object.keys(CASES).sort(),
          );
        }),
    },
  ];
  for (const [name, { call, answers }] of Object.entries(CASES)) {
    const method = name as PortMethod;
    const sentOnce = (ports: PortUnderTest) => {
      assert.deepEqual(
        ports.sentOperationIds(),
        isMutatingOperation(method) ? [PORT_SUITE_OPERATION_ID] : [],
      );
    };
    for (const [outcome, check] of Object.entries(answers)) {
      suite.push({
        name: `${method}: ${outcome}`,
        run: async () => {
          const ports = host.prepare(method, outcome as PortOutcome);
          check(await call(ports, host.references), host.references);
          sentOnce(ports);
        },
      });
    }
    for (const code of FAILURES) {
      suite.push({
        name: `${method}: ${code}`,
        run: async () => {
          const ports = host.prepare(method, code);
          const failed: unknown = await call(ports, host.references).then(
            () => undefined,
            (error: unknown) => error,
          );
          assert.ok(isProviderFailure(failed), 'one of the four provider failures');
          assert.equal(failed.code, code);
          assert.equal(failed.details?.provider, ports.gateway.provider);
          assert.equal(failed.details.operation, method);
          sentOnce(ports);
        },
      });
    }
  }
  return Object.freeze(suite);
}
