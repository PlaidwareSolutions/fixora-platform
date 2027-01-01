import assert from 'node:assert/strict';

import { type Money, isMoney, money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  type ProviderCallContext,
  type ProviderFailureCode,
  isProviderFailure,
} from '@fixora/platform-adapters';
import { isRecord } from '@fixora/shared-types';

import {
  isProviderReference,
  readCustomerReferenceAnswer,
  readDisputeListAnswer,
  readHoldListAnswer,
  readPayoutListAnswer,
  readRefundListAnswer,
  readMoneyCallAnswer,
  readOnboardingAddress,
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
  type PaymentDisputeStanding,
  type PaymentGateway,
  type StatusAnswer,
  isMutatingOperation,
} from './ports.js';

/**
 * The one suite every payment provider passes (FIX-COM-006, box 4: an adapter passes every case its
 * provider's test mode can give; the others are named exceptions). TEST-ONLY, on
 * `@fixora/platform-payments/testing`. It names no vendor and no test framework: a provider's test file
 * turns each case into a test.
 *
 * A new case here also needs a new recorded run in Stripe's test mode, or an entry in the list of the
 * unproven cases (`platform/payments-stripe/src/unproven-cases.json`): that list's test runs against a
 * stand-in and cannot see a real run.
 *
 * A provider's side (`PortUnderTest`) only prepares its ports to give the outcome a case names. What
 * is asked, and what must then come back, is written here once: the port's own validators accept the
 * answer, the amount is the one the provider stated (the amount asked for, and another one when the
 * provider states another), a failure is one of the four codes under the provider's
 * and the method's labels, and a call that may change something reaches the provider once, under
 * Fixora's operation id.
 *
 * `CASES` is keyed by the methods of the two interfaces, so a new port method does not compile without
 * its cases; and the first case compares the table with the methods the provider's objects really
 * have, so it does not pass without them either.
 */
type MethodsOf<T> = Exclude<keyof T, 'provider' | 'raisesHolds' | 'onboardsPayees'>;
export type PortMethod = MethodsOf<PaymentGateway> | MethodsOf<MarketplacePayoutProvider>;

/** What a provider can be made to do. `ANSWERED`: the call has one good answer and no status. */
export type PortOutcome =
  | 'ANSWERED'
  | MoneyCallStatus
  | (typeof PAYEE_STATUSES)[number]
  | 'NOT_FOUND'
  /** A release only: the hold had ended before this call (ADR-0023 RH-9). */
  | 'ALREADY_ENDED'
  /** A success that states `PORT_SUITE_OTHER_AMOUNT` instead of the amount asked for. */
  | 'OTHER_AMOUNT'
  /**
   * A search for a lost record: exactly one record carries the operation id, or two do. A list of a
   * charge's disputes: one that is won, or that one and one that is still open. A list of its refunds:
   * one that was paid, or that one and one that is still pending. A list of an account's payouts: one
   * that was paid and names the operation id, or that one and a pending one that names no request.
   */
  | 'FOUND'
  | 'SEVERAL'
  | ProviderFailureCode;

export interface PortUnderTest {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
  /**
   * The operation ids the provider received to act under, one for each request that may change
   * something. The id a search looks for is not one of them.
   */
  sentOperationIds(): readonly string[];
  /**
   * The operation id this case acts under, when it is not `PORT_SUITE_OPERATION_ID`: a provider that
   * remembers a request by its id (a real one does) needs a new id for every case.
   */
  readonly operationId?: string;
  /**
   * What stands in place of the host's references in this case. Asked before the call, for what the
   * call names, and again after it, for what the provider itself says the call made.
   */
  references?(): Partial<PortSuiteHost['references']>;
}

export interface PortSuiteHost {
  /** The provider's own form of the references a call names. */
  readonly references: {
    readonly payee: string;
    readonly customer: string;
    readonly paymentMethod: string;
    readonly authorization: string;
    /** The hold that a replacement of `authorization` makes: another object. */
    readonly replacement: string;
    readonly capture: string;
    readonly refund: string;
    readonly payout: string;
    readonly dispute: string;
  };
  /** Fresh ports that will give this outcome to the next call of this method. */
  prepare(method: PortMethod, outcome: PortOutcome): PortUnderTest | Promise<PortUnderTest>;
}

const USD = (minor: bigint): Money => money(minor, 'USD');
/** Test amounts: what each call asks for, so what a good answer must state. */
export const PORT_SUITE_AMOUNTS = Object.freeze({
  authorize: USD(12_550n),
  adjustAuthorization: USD(15_000n),
  replaceAuthorization: USD(15_000n),
  releaseAuthorization: USD(15_000n),
  capture: USD(14_000n),
  platformFee: USD(2_100n),
  refund: USD(4_000n),
  createPayout: USD(11_464n),
});
/** What a provider states in the `OTHER_AMOUNT` outcome: no call of the suite asks for it. */
export const PORT_SUITE_OTHER_AMOUNT = USD(9_900n);
export const PORT_SUITE_OPERATION_ID = '00000000-0000-4000-8000-0000000005e7';
const CLAIMED_AT = new Date('2026-12-01T12:00:00.000Z');
const PERSON = '00000000-0000-4000-8000-0000000005e8';
const CONTEXT: ProviderCallContext = Object.freeze({
  correlationId: 'payment-port-suite',
  cancellation: NEVER_CANCELLED,
});

type References = PortSuiteHost['references'];
/** Which reference a money answer or a status read must name. */
type Acted = 'authorization' | 'replacement' | 'capture' | 'refund' | 'payout';
interface MethodCases {
  readonly call: (
    ports: PortUnderTest,
    references: References,
    id: { readonly operationId: string },
  ) => Promise<unknown>;
  /** Every outcome but the four failures, which every method has, with what the answer must be. */
  readonly answers: Readonly<
    Partial<
      Record<PortOutcome, (answer: unknown, references: References, operationId: string) => void>
    >
  >;
}

/**
 * A call that moves money: a success states the amount the provider stated. The record compares it
 * with the ask, so a provider's side that repeats the ask would hide a wrong amount (`OTHER_AMOUNT`).
 * Every answer names the object the provider acted on (`acted`): the record keeps that reference, and
 * a later read asks with it.
 */
function moneyAnswers(asked: Money, acted: Acted): MethodCases['answers'] {
  const read =
    (status: MoneyCallStatus, stated = asked) =>
    (answer: unknown, references: References) => {
      const valid = readMoneyCallAnswer(answer);
      assert.equal(valid.status, status);
      assertReference(valid.providerReference, references[acted], status);
      if (status === 'SUCCEEDED') assertAmount(valid.amount, stated);
    };
  return {
    SUCCEEDED: read('SUCCEEDED'),
    PENDING: read('PENDING'),
    DECLINED: read('DECLINED'),
    OTHER_AMOUNT: read('SUCCEEDED', PORT_SUITE_OTHER_AMOUNT),
  };
}

/** A status read: what the provider shows, or that it shows nothing (which proves nothing). */
function readAnswers(
  subjects: Parameters<typeof readStatusAnswer>[1],
  recorded: Money,
  acted: Acted,
): MethodCases['answers'] {
  const read =
    (status: MoneyCallStatus, stated = recorded) =>
    (answer: unknown, references: References) => {
      const valid: StatusAnswer = readStatusAnswer(answer, subjects);
      assert.ok(valid.found, 'the provider shows it');
      assert.equal(valid.status, status);
      assert.equal(valid.providerReference, references[acted], 'the object that was read');
      if (status === 'SUCCEEDED') assertAmount(valid.amount, stated);
    };
  return {
    SUCCEEDED: read('SUCCEEDED'),
    PENDING: read('PENDING'),
    DECLINED: read('DECLINED'),
    OTHER_AMOUNT: read('SUCCEEDED', PORT_SUITE_OTHER_AMOUNT),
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
  const ended =
    (already: boolean, stated = asked) =>
    (answer: unknown, references: References) => {
      const valid = readReleaseAuthorizationAnswer(answer);
      assert.equal(valid.status, 'SUCCEEDED');
      assertAmount(valid.amount, stated);
      assert.equal(valid.providerReference, references.authorization, 'the hold asked for');
      assert.equal(valid.holdAlreadyEnded, already);
    };
  return {
    SUCCEEDED: ended(false),
    ALREADY_ENDED: ended(true),
    // the hold that ended was of another amount: said as it is, never as the hold Fixora recorded
    OTHER_AMOUNT: ended(false, PORT_SUITE_OTHER_AMOUNT),
    DECLINED: (answer, references) => {
      const valid = readReleaseAuthorizationAnswer(answer);
      assert.equal(valid.status, 'DECLINED');
      assert.equal(valid.providerReference, references.authorization, 'the hold asked for');
    },
  };
}

/**
 * A search for a record whose answer was lost (G-COM-002-9): the records that carry the operation id
 * and no other, every one of them, so that two are never taken for one. The provider's side lists a
 * record of another call next to them in each outcome.
 */
function searchAnswers(reference: 'customer' | 'payee'): MethodCases['answers'] {
  const read = (count: number) => (answer: unknown, references: References) => {
    assert.ok(Array.isArray(answer), 'a list of records');
    const found = answer.map((item: unknown) => {
      assert.ok(isRecord(item) && isProviderReference(item.reference), 'each has its reference');
      assert.ok(
        item.occurredAt instanceof Date && Number.isFinite(item.occurredAt.getTime()),
        'each has the time it was created',
      );
      return item.reference;
    });
    assert.equal(new Set(found).size, count, 'every record of this operation, and no other');
    assert.equal(found.length, count, 'each once');
    if (count > 0) assert.ok(found.includes(references[reference]), 'the record that was made');
  };
  return { FOUND: read(1), SEVERAL: read(2), NOT_FOUND: read(0) };
}

/**
 * Every dispute of one charge (G-COM-005-5), read to its end. A payout can go on this answer, so an
 * open dispute is never left out and never shown as won.
 */
function disputeAnswers(): MethodCases['answers'] {
  const read =
    (...standings: readonly PaymentDisputeStanding[]) =>
    (answer: unknown, references: References) => {
      const valid = readDisputeListAnswer(answer);
      assert.ok(valid.complete, 'the list was read to its end');
      assert.deepEqual(
        valid.disputes.map((one) => one.standing),
        standings,
        'every dispute, each as the provider shows it',
      );
      if (standings.length > 0) {
        assert.equal(valid.disputes[0]?.providerReference, references.dispute, 'the dispute read');
      }
    };
  return { FOUND: read('WON'), SEVERAL: read('WON', 'OPEN'), NOT_FOUND: read() };
}

/**
 * Every refund of one charge (G-COM-005-13), read to its end. A second refund can go on this answer, so
 * one that was paid or may still be is never left out and never shown as declined.
 */
function refundListAnswers(): MethodCases['answers'] {
  const read =
    (...statuses: readonly MoneyCallStatus[]) =>
    (answer: unknown, references: References) => {
      const valid = readRefundListAnswer(answer);
      assert.ok(valid.complete, 'the list was read to its end');
      // the port promises every refund, not their order: a provider may list the newest one first
      assert.deepEqual(
        valid.refunds.map((one) => one.status).sort(),
        [...statuses].sort(),
        'every refund, each as the provider shows it',
      );
      for (const one of valid.refunds) assertAmount(one.amount, AMOUNTS.refund);
      if (statuses.length > 0) {
        const paid = valid.refunds.find((one) => one.providerReference === references.refund);
        assert.equal(paid?.status, statuses[0], 'the refund read');
      }
    };
  return { FOUND: read('SUCCEEDED'), SEVERAL: read('SUCCEEDED', 'PENDING'), NOT_FOUND: read() };
}

/**
 * Every payout of one account (G-COM-005-19), read to its end. Money can be sent again on this answer, so
 * one that was paid or may still be is never left out, and each says which request its data names. A real
 * account holds payouts of other cases too, so the suite looks for its own.
 */
function payoutListAnswers(): MethodCases['answers'] {
  const read =
    (count: 0 | 1 | 2) => (answer: unknown, references: References, operationId: string) => {
      const valid = readPayoutListAnswer(answer);
      assert.ok(valid.complete, 'the list was read to its end');
      const own = valid.payouts.filter((one) => one.operationId === operationId);
      assert.equal(own.length, Math.min(count, 1), 'every payout that names the request, once');
      for (const one of own) {
        assert.equal(one.providerReference, references.payout, 'the payout read');
        assert.equal(one.status, 'SUCCEEDED', 'as the provider shows it');
        assertAmount(one.amount, AMOUNTS.createPayout);
      }
      if (count < 2) return;
      const other = valid.payouts.some(
        ({ operationId: named, status, amount }) =>
          named === null &&
          status !== 'DECLINED' &&
          amount?.amountMinor === AMOUNTS.createPayout.amountMinor,
      );
      assert.ok(other, 'the payout that names no request is there too');
    };
  return { FOUND: read(1), SEVERAL: read(2), NOT_FOUND: read(0) };
}

/**
 * Every hold of one customer (G-COM-005-15), read to its end. A payment can end on this answer, so a hold
 * that may still stand is never left out and never shown as gone.
 */
function holdListAnswers(): MethodCases['answers'] {
  const read =
    (...gone: readonly boolean[]) =>
    (answer: unknown, references: References) => {
      const valid = readHoldListAnswer(answer);
      assert.ok(valid.complete, 'the list was read to its end');
      // every hold, not their order: a provider may list the newest one first
      assert.deepEqual(
        valid.holds.map((one) => one.gone).sort(),
        [...gone].sort(),
        'every hold, each as the provider shows it',
      );
      if (gone.length > 0) {
        const read = valid.holds.find((one) => one.providerReference === references.authorization);
        assert.equal(read?.gone, gone[0], 'the hold that was read');
      }
    };
  return { FOUND: read(true), SEVERAL: read(true, false), NOT_FOUND: read() };
}

/** A provider may decline without making an object, so only a decline may name none. */
function assertReference(stated: string | null, expected: string, status: MoneyCallStatus): void {
  if (status === 'DECLINED' && stated === null) return;
  assert.equal(stated, expected, 'the object the provider acted on');
}

function assertAmount(stated: Money | null, expected: Money): void {
  assert.ok(isMoney(stated), 'a success states its amount');
  assert.deepEqual(
    [stated.amountMinor, stated.currency],
    [expected.amountMinor, expected.currency],
    'the amount the provider stated',
  );
}

const AMOUNTS = PORT_SUITE_AMOUNTS;

const CASES: Readonly<Record<PortMethod, MethodCases>> = {
  createCustomerReference: {
    call: ({ gateway }, { payee }, id) =>
      gateway.createCustomerReference(
        { ...id, customerId: PERSON, payeeReference: payee },
        CONTEXT,
      ),
    answers: { ANSWERED: (answer) => void readCustomerReferenceAnswer(answer) },
  },
  createPaymentEntry: {
    call: ({ gateway }, { customer }, id) =>
      gateway.createPaymentEntry({ ...id, customerReference: customer, currency: 'USD' }, CONTEXT),
    answers: { ANSWERED: (answer) => void readPaymentEntry(answer) },
  },
  authorize: {
    call: ({ gateway }, { customer, paymentMethod }, id) =>
      gateway.authorize(
        {
          ...id,
          customerReference: customer,
          paymentMethodReference: paymentMethod,
          amount: AMOUNTS.authorize,
        },
        CONTEXT,
      ),
    answers: moneyAnswers(AMOUNTS.authorize, 'authorization'),
  },
  adjustAuthorization: {
    call: ({ gateway }, { authorization }, id) =>
      gateway.adjustAuthorization(
        { ...id, authorizationReference: authorization, amount: AMOUNTS.adjustAuthorization },
        CONTEXT,
      ),
    answers: moneyAnswers(AMOUNTS.adjustAuthorization, 'authorization'),
  },
  replaceAuthorization: {
    call: ({ gateway }, { authorization, customer }, id) =>
      gateway.replaceAuthorization(
        {
          ...id,
          replacedAuthorizationReference: authorization,
          customerReference: customer,
          amount: AMOUNTS.replaceAuthorization,
        },
        CONTEXT,
      ),
    answers: moneyAnswers(AMOUNTS.replaceAuthorization, 'replacement'),
  },
  releaseAuthorization: {
    call: ({ gateway }, { authorization }, id) =>
      gateway.releaseAuthorization(
        { ...id, authorizationReference: authorization, amount: AMOUNTS.releaseAuthorization },
        CONTEXT,
      ),
    answers: releaseAnswers(AMOUNTS.releaseAuthorization),
  },
  capture: {
    call: ({ gateway }, { authorization }, id) =>
      gateway.capture(
        {
          ...id,
          authorizationReference: authorization,
          amount: AMOUNTS.capture,
          platformFee: AMOUNTS.platformFee,
        },
        CONTEXT,
      ),
    answers: moneyAnswers(AMOUNTS.capture, 'capture'),
  },
  refund: {
    call: ({ gateway }, { capture }, id) =>
      gateway.refund({ ...id, captureReference: capture, amount: AMOUNTS.refund }, CONTEXT),
    answers: moneyAnswers(AMOUNTS.refund, 'refund'),
  },
  getPaymentStatus: {
    call: ({ gateway }, { capture }) =>
      gateway.getPaymentStatus({ subject: 'CAPTURE', providerReference: capture }, CONTEXT),
    answers: readAnswers(['CAPTURE'], AMOUNTS.capture, 'capture'),
  },
  listDisputes: {
    call: ({ gateway }, { capture }) =>
      gateway.listDisputes({ disputedReference: capture }, CONTEXT),
    answers: disputeAnswers(),
  },
  listRefunds: {
    call: ({ gateway }, { capture }) => gateway.listRefunds({ captureReference: capture }, CONTEXT),
    answers: refundListAnswers(),
  },
  listHolds: {
    call: ({ gateway }, { customer }) =>
      gateway.listHolds({ customerReference: customer, notBefore: CLAIMED_AT }, CONTEXT),
    answers: holdListAnswers(),
  },
  findCustomerReferences: {
    call: ({ gateway }, { payee }, id) =>
      gateway.findCustomerReferences(
        { ...id, notBefore: CLAIMED_AT, payeeReference: payee },
        CONTEXT,
      ),
    answers: searchAnswers('customer'),
  },
  onboardPayee: {
    call: ({ payouts }, _references, id) =>
      payouts.onboardPayee({ ...id, payeeOrganizationId: PERSON }, CONTEXT),
    answers: { ANSWERED: (answer) => void readPayeeOnboardingAnswer(answer) },
  },
  createOnboardingAddress: {
    call: ({ payouts }, { payee }) =>
      payouts.createOnboardingAddress({ payeeReference: payee }, CONTEXT),
    answers: { ANSWERED: (answer) => void readOnboardingAddress(answer) },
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
    call: ({ payouts }, { payee }, id) =>
      payouts.createPayout({ ...id, payeeReference: payee, amount: AMOUNTS.createPayout }, CONTEXT),
    answers: moneyAnswers(AMOUNTS.createPayout, 'payout'),
  },
  getPayoutStatus: {
    call: ({ payouts }, { payout }) =>
      payouts.getPayoutStatus({ providerReference: payout }, CONTEXT),
    answers: readAnswers(['PAYOUT_RELEASE', 'PAYOUT_PAID'], AMOUNTS.createPayout, 'payout'),
  },
  listPayouts: {
    call: ({ payouts }, { payee }) =>
      payouts.listPayouts({ payeeReference: payee, notBefore: CLAIMED_AT }, CONTEXT),
    answers: payoutListAnswers(),
  },
  findPayees: {
    call: ({ payouts }, _references, id) =>
      payouts.findPayees({ ...id, notBefore: CLAIMED_AT }, CONTEXT),
    answers: searchAnswers('payee'),
  },
};

const FAILURES: readonly ProviderFailureCode[] = Object.freeze([
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_REJECTED',
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_INVALID_RESPONSE',
]);

const methodsOf = (port: object): string[] =>
  Object.entries(port)
    .filter(([, value]) => typeof value === 'function')
    .map(([key]) => key);

/** The suite for one provider: a name and a check for each case. */
export function paymentPortSuite(
  host: PortSuiteHost,
): readonly { readonly name: string; readonly run: () => Promise<void> }[] {
  const suite: { name: string; run: () => Promise<void> }[] = [
    {
      name: 'every method of both ports has its cases in this suite',
      run: () =>
        Promise.resolve(host.prepare('capture', 'SUCCEEDED')).then(({ gateway, payouts }) => {
          assert.deepEqual(
            [...methodsOf(gateway), ...methodsOf(payouts)].sort(),
            Object.keys(CASES).sort(),
          );
        }),
    },
  ];
  for (const [name, { call, answers }] of Object.entries(CASES)) {
    const method = name as PortMethod;
    const idOf = (ports: PortUnderTest) => ports.operationId ?? PORT_SUITE_OPERATION_ID;
    const named = (ports: PortUnderTest) => ({ ...host.references, ...ports.references?.() });
    const sentOnce = (ports: PortUnderTest) => {
      assert.deepEqual(
        ports.sentOperationIds(),
        isMutatingOperation(method) ? [idOf(ports)] : [],
        'one request under the operation id',
      );
    };
    for (const [outcome, check] of Object.entries(answers)) {
      suite.push({
        name: `${method}: ${outcome}`,
        run: async () => {
          const ports = await host.prepare(method, outcome as PortOutcome);
          const answer = await call(ports, named(ports), { operationId: idOf(ports) });
          check(answer, named(ports), idOf(ports));
          sentOnce(ports);
        },
      });
    }
    for (const code of FAILURES) {
      suite.push({
        name: `${method}: ${code}`,
        run: async () => {
          const ports = await host.prepare(method, code);
          const id = { operationId: idOf(ports) };
          const failed: unknown = await call(ports, named(ports), id).then(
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
