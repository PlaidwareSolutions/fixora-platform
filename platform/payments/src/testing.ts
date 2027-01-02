/**
 * @fixora/platform-payments/testing (FIX-COM-006 Part 1, plan D-7). TEST-ONLY by contract, like every
 * `@fixora/<package>/testing` entry: `@fixora/eslint-config` refuses the import outside test code,
 * `ARCH_DEPLOYABLE_TESTING_IMPORT` refuses it under `apps/<app>/src`, and `src/sources.test.ts` holds
 * that no production source in `apps/`, `domains/` or `platform/` names it or `testPaymentFact`. No
 * network, environment, clock, randomness or persistence.
 *
 * - `createScriptedPaymentProvider()`: both ports over `createScriptedFake` of
 *   `@fixora/platform-adapters/testing`, one script per method, registered as composed providers
 *   (review C2), so a test scripts every outcome, including each of the four provider failure codes,
 *   for every method.
 * - `paymentPortSuite(...)`: the one suite the fake and every adapter pass (FIX-COM-006 box 4).
 * - `testPaymentFact(...)`: a provider fact for rule tests, minted as the port mints one.
 * - `paymentWebhookData(...)` and `verifiedPaymentWebhook(...)`: the normalised payload a payment
 *   adapter's verifier returns, and that payload as a verified event (through the test verifier of
 *   `@fixora/platform-webhooks/testing`).
 * - `recordTestWebhookReceipt(tx, provider, eventId)` (FIX-COM-004 Part 3): the one persistent
 *   helper: the receipt row `receiveOnce` of `@fixora/platform-idempotency` commits for a delivery,
 *   for a domain suite that records a webhook without the API pipeline and then restores its fact
 *   (`restoreRecordedWebhookFact` requires the receipt, ADR-0019 PC-7 amendment condition 1).
 */
import { type Money, toWire } from '@fixora/money';
import type { ErrorDefinition } from '@fixora/platform-errors';
import { NEVER_CANCELLED, providerFailure } from '@fixora/platform-adapters';
import {
  type ScriptedFake,
  type ScriptedOutcome,
  createScriptedFake,
  fail,
  succeed,
} from '@fixora/platform-adapters/testing';
import type { Transaction } from '@fixora/platform-database';
import { type VerifiedWebhook, verifyDelivery, webhookSource } from '@fixora/platform-webhooks';
import { createTestWebhookVerifier, signTestWebhook } from '@fixora/platform-webhooks/testing';
import type { JsonObject } from '@fixora/shared-types';

import { startAsking } from './ask-start.js';
import {
  type PaymentFactAsk,
  type PaymentFactOrigin,
  type PaymentFactOutcome,
  type PaymentProviderFact,
  mintPaymentFact,
} from './facts.js';
import {
  type MarketplacePayoutProvider,
  PAYMENT_GATEWAY_METHODS,
  PAYOUT_PROVIDER_METHODS,
  type PaymentDisputeDetail,
  type PaymentFactSubject,
  type PaymentGateway,
  type PaymentGatewayMethod,
  type PayoutProviderMethod,
  isFixoraInitiatedSubject,
} from './ports.js';
import { type RegisteredPaymentProviders, registerPaymentProviders } from './providers.js';
import { keepListedRecord } from './record-answers.js';
import {
  INSERT_CALL_ANSWER_AMOUNT_SQL,
  INSERT_CLOSED_CALL_READ_SQL,
  PAYMENT_CLOSED_CALL_READS_TABLE,
  PAYMENT_PAYOUT_READS_TABLE,
  WEBHOOK_RECEIPT_OPERATION_PREFIX,
} from './sql.js';

export { fail, succeed };
export {
  PORT_SUITE_AMOUNTS,
  PORT_SUITE_OPERATION_ID,
  PORT_SUITE_OTHER_AMOUNT,
  type PortMethod,
  type PortOutcome,
  type PortSuiteHost,
  type PortUnderTest,
  paymentPortSuite,
} from './port-suite.js';
export type { ScriptedOutcome };

export type PaymentPortMethod = PaymentGatewayMethod | PayoutProviderMethod;

export const PAYMENT_PORT_METHODS: readonly PaymentPortMethod[] = Object.freeze([
  ...PAYMENT_GATEWAY_METHODS,
  ...PAYOUT_PROVIDER_METHODS,
]);

/** The provider label of the scripted fake; never a real provider's. */
export const SCRIPTED_PROVIDER = 'scripted';

const SCRIPTED_PAYEE_READ_AT = new Date('2026-11-27T09:00:00.000Z');

export interface ScriptedPaymentProvider {
  /** The ports, registered as a composition root would register them. */
  readonly providers: RegisteredPaymentProviders;
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
  /** One script per method: `scripts.capture.script(succeed(...))`. */
  readonly scripts: Readonly<Record<PaymentPortMethod, ScriptedFake<unknown, unknown>>>;
  /** The operation ids a method received, in call order (the provider's idempotency keys). */
  sentOperationIds(method: PaymentPortMethod): readonly string[];
  /** The inputs a method received, in call order (to assert what a read was bound to). */
  sentInputs(method: PaymentPortMethod): readonly unknown[];
}

export function createScriptedPaymentProvider(
  options: {
    readonly provider?: string;
    /** `false`: an account that cannot raise a hold, as every deployable has today. */
    readonly raisesHolds?: boolean;
    /** `false`: an environment where no company account can be made, as every one but Staging is today. */
    readonly onboardsPayees?: boolean;
  } = {},
): ScriptedPaymentProvider {
  const provider = options.provider ?? SCRIPTED_PROVIDER;
  const scripts = Object.fromEntries(
    PAYMENT_PORT_METHODS.map((method) => [method, createScriptedFake()]),
  ) as Record<PaymentPortMethod, ScriptedFake<unknown, unknown>>;
  const sent = new Map<PaymentPortMethod, unknown[]>(PAYMENT_PORT_METHODS.map((m) => [m, []]));
  const method =
    (name: PaymentPortMethod) =>
    (input: unknown, context: Parameters<ScriptedFake<unknown, unknown>['invoke']>[1]) => {
      sent.get(name)?.push(input);
      // G-COM-002-7: Commerce asks about the company before each hold and payout, so an account is active
      // unless the test scripts another answer; every other method still fails without a script
      if (name === 'getPayeeStatus' && scripts[name].remaining === 0) {
        scripts[name].script(succeed({ status: 'ACTIVE', occurredAt: SCRIPTED_PAYEE_READ_AT }));
      }
      return scripts[name].invoke(input, context);
    };
  const gateway = Object.freeze(
    Object.fromEntries([
      ['provider', provider],
      ['raisesHolds', options.raisesHolds ?? true],
      ...PAYMENT_GATEWAY_METHODS.map((name) => [name, method(name)]),
    ]),
  ) as unknown as PaymentGateway;
  const payouts = Object.freeze(
    Object.fromEntries([
      ['provider', provider],
      ['onboardsPayees', options.onboardsPayees ?? true],
      ...PAYOUT_PROVIDER_METHODS.map((name) => [name, method(name)]),
    ]),
  ) as unknown as MarketplacePayoutProvider;
  const inputs = (name: PaymentPortMethod): unknown[] => sent.get(name) ?? [];
  return Object.freeze({
    providers: registerPaymentProviders({ gateway, payouts }),
    gateway,
    payouts,
    scripts: Object.freeze(scripts),
    sentOperationIds: (name: PaymentPortMethod) =>
      Object.freeze(
        inputs(name)
          .map((input) => (input as { readonly operationId?: unknown } | null)?.operationId)
          .filter((id): id is string => typeof id === 'string'),
      ),
    sentInputs: (name: PaymentPortMethod) => Object.freeze([...inputs(name)]),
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
  /** Defaults to an ask of the fact's amount for a Fixora-initiated subject, none for a dispute. */
  readonly ask?: PaymentFactAsk;
  readonly occurredAt?: Date | null;
  readonly origin?: PaymentFactOrigin;
  /** ADR-0019 PC-5a: a fact that settles a lost answer; a read always does. */
  readonly needsConfirmation?: boolean;
}

/** The operation id a test fact's default ask names. */
export const TEST_ASK_OPERATION_ID = '00000000-0000-4000-8000-0000000007a0';
const TEST_OPERATION_ID = TEST_ASK_OPERATION_ID;

/**
 * TEST-ONLY: a provider fact as the port would mint it, for rule tests. Defaults: a confirmed capture
 * from a webhook, joined to a recorded ask of the fact's own amount; no amount unless given.
 */
export function testPaymentFact(input: TestPaymentFactInput = {}): PaymentProviderFact {
  const outcome = input.outcome ?? 'CONFIRMED';
  const subject = input.subject ?? 'CAPTURE';
  const amount = input.amount ?? null;
  const ask: PaymentFactAsk =
    input.ask ??
    (!isFixoraInitiatedSubject(subject)
      ? { kind: 'NONE' }
      : amount === null
        ? { kind: 'HELD' }
        : { kind: 'RECORDED', operationId: TEST_OPERATION_ID, amount });
  return mintPaymentFact({
    subject,
    outcome,
    providerReference:
      input.providerReference === undefined ? 'ch_TEST_1' : input.providerReference,
    amount,
    ask,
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
    needsConfirmation: input.needsConfirmation ?? false,
  });
}

/** The normalised payload of a payment webhook (`readPaymentWebhook`'s input shape). */
export function paymentWebhookData(input: {
  readonly subject: PaymentFactSubject;
  readonly outcome: 'CONFIRMED' | 'DECLINED';
  readonly providerReference?: string | null;
  readonly amount?: Money | null;
  readonly occurredAt: Date;
  readonly operationId?: string | null;
  /** G-COM-002-20: what a payout's own data names, and the account it came from. */
  readonly named?: { readonly request: string; readonly account: string };
  /** G-COM-002-20 part 3: the account a payout report came from, when its data names nothing. */
  readonly payoutAccount?: string;
  /** P2-D3: a dispute's stage and disputed charge, when the provider stated them. */
  readonly dispute?: PaymentDisputeDetail;
}): JsonObject {
  return {
    subject: input.subject,
    outcome: input.outcome,
    provider_reference: input.providerReference ?? null,
    amount:
      input.amount === undefined || input.amount === null ? null : { ...toWire(input.amount) },
    occurred_at: input.occurredAt.toISOString(),
    operation_id: input.operationId ?? null,
    ...(input.named === undefined
      ? {}
      : { named_request: input.named.request, provider_account: input.named.account }),
    ...(input.payoutAccount === undefined ? {} : { provider_account: input.payoutAccount }),
    ...(input.dispute === undefined
      ? {}
      : {
          dispute_stage: input.dispute.stage,
          disputed_reference: input.dispute.disputedReference,
        }),
  };
}

const TEST_SECRET = 'payments-testing-secret';

/** TEST-ONLY: a payload as a verified event, through `verifyDelivery` and the test verifier. */
export function verifiedPaymentWebhook(eventId: string, data: unknown): Promise<VerifiedWebhook> {
  const body = JSON.stringify({ id: eventId, type: 'payment.fact', data });
  const signature = signTestWebhook(TEST_SECRET, body);
  return verifyDelivery(
    createTestWebhookVerifier({ secret: TEST_SECRET }),
    {
      rawBody: new TextEncoder().encode(body),
      header: (name) => (name === 'x-test-signature' ? signature : undefined),
    },
    { correlationId: 'payments-testing', cancellation: NEVER_CANCELLED },
  );
}

/**
 * TEST-ONLY (FIX-COM-004 Part 3): writes the platform webhook receipt `receiveOnce` commits for
 * `(payments.<provider>, eventId)`, in the caller's transaction, as the API pipeline would before the
 * route's handler runs. A fixed body hash; nothing else.
 */
export async function recordTestWebhookReceipt(
  tx: Transaction,
  provider: string,
  eventId: string,
): Promise<void> {
  await tx.query(
    "INSERT INTO platform.idempotency_records (operation, idempotency_key, request_hash, status) VALUES ($1, $2, $3, 'completed') ON CONFLICT (operation, idempotency_key) DO NOTHING",
    [
      `${WEBHOOK_RECEIPT_OPERATION_PREFIX}${webhookSource('payments', provider)}`,
      eventId,
      '0'.repeat(64),
    ],
  );
}

/**
 * TEST-ONLY (FIX-COM-004 Part 3 re-review NOTE 1): lapses the lease of a call in flight, as if its
 * caller had stalled past the 120-second lease, so a suite reaches the lapsed state without waiting.
 * G-COM-002-14: also of a call a report settled first, whose own answer could still arrive.
 */
export async function lapseTestPaymentCall(tx: Transaction, operationId: string): Promise<void> {
  await tx.query(
    "UPDATE platform.payment_provider_calls SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE operation_id = $1 AND (state = 'IN_FLIGHT' OR settled_by = 'EARLY_EVENT')",
    [operationId],
  );
}

/**
 * TEST-ONLY (G-COM-005-9): makes the first claim of an operation id `seconds` old, for the window in
 * which the same request may be sent again.
 */
export async function ageTestPaymentCall(
  tx: Transaction,
  operationId: string,
  seconds: number,
): Promise<void> {
  await tx.query(
    'UPDATE platform.payment_provider_calls SET created_at = clock_timestamp() - make_interval(secs => $2::integer) WHERE operation_id = $1::uuid',
    [operationId, seconds],
  );
}

/**
 * TEST-ONLY (G-COM-005-39): dates every kept read of these calls an hour later, as a clock that was ahead when they
 * were kept had done. Their numbers stay.
 */
export async function postdateTestCallReads(
  tx: Transaction,
  operationIds: readonly string[],
): Promise<void> {
  await tx.query(
    "UPDATE platform.payment_closed_call_reads SET started_at = started_at + interval '1 hour' WHERE operation_id = ANY($1::uuid[])",
    [operationIds],
  );
}

/**
 * TEST-ONLY (G-COM-005-39): takes the number of its start from the newest kept read of a call, as the version before
 * the counter keeps one during a deploy. The caller has the tables' guards off.
 */
export async function forgetTestReadStart(tx: Transaction, operationId: string): Promise<void> {
  for (const table of [PAYMENT_CLOSED_CALL_READS_TABLE, PAYMENT_PAYOUT_READS_TABLE]) {
    await tx.query(
      `UPDATE ${table} SET started_no = NULL WHERE id = (SELECT max(id) FROM ${table} WHERE operation_id = $1::uuid)`,
      [operationId],
    );
  }
}

/**
 * TEST-ONLY (FIX-COM-002 Part 15): puts the record of a call into a state a suite cannot reach
 * through the port.
 * - `STALLED`: the call went out again and its process stopped; its lease has passed.
 * - `SENT_TWICE`: the same record, but the call went out two times (G-COM-005-9).
 * - `SENT_ONCE_MORE`: the same record, but the call went out one time more (G-COM-005-19).
 * - `LONG_AGO`: its last attempt can have answered an hour ago at the latest (G-COM-005-19).
 * - `OTHER_REQUEST`: the id was claimed with another request (another fingerprint).
 * - `REFUSED`: the provider refused the call, and nothing was made (G-COM-002-9).
 * - `ANSWERED_BY_A_READ`: the call was settled from the provider's record, with `reference`.
 * - `ANSWERED_BY_A_REPORT`: the same answer, but a report brought it before the call answered for
 *   itself (FIX-COM-005).
 */
export async function setTestPaymentCall(
  tx: Transaction,
  operationId: string,
  state:
    | 'STALLED'
    | 'OTHER_REQUEST'
    | 'SENT_TWICE'
    | 'SENT_ONCE_MORE'
    | 'LONG_AGO'
    | 'REFUSED'
    | 'ANSWERED_BY_A_REPORT'
    | { readonly ANSWERED_BY_A_READ: string },
): Promise<void> {
  const [set, values] =
    state === 'STALLED'
      ? [
          "state = 'IN_FLIGHT', attempt = attempt + 1, failure_code = NULL, answered_at = NULL, lease_expires_at = clock_timestamp() - interval '1 second'",
          [],
        ]
      : state === 'OTHER_REQUEST'
        ? ["request_fingerprint = repeat('0', 64)", []]
        : state === 'SENT_TWICE'
          ? ['attempt = 2', []]
          : state === 'SENT_ONCE_MORE'
            ? ['attempt = attempt + 1', []]
            : state === 'LONG_AGO'
              ? ["lease_expires_at = clock_timestamp() - interval '1 hour'", []]
              : state === 'REFUSED'
                ? ["state = 'NOT_APPLIED', failure_code = 'PROVIDER_REJECTED'", []]
                : state === 'ANSWERED_BY_A_REPORT'
                  ? [
                      "settled_by = 'EARLY_EVENT', settled_event_source = 'payments.' || provider, settled_event_id = 'evt_test_ahead'",
                      [],
                    ]
                  : [
                      "state = 'SUCCEEDED', failure_code = NULL, settled_by = 'READ', provider_reference = $2, provider_occurred_at = now(), answered_at = now()",
                      [state.ANSWERED_BY_A_READ],
                    ];
  const { rowCount } = await tx.query(
    `UPDATE platform.payment_provider_calls SET ${set} WHERE operation_id = $1`,
    [operationId, ...values],
  );
  if (rowCount !== 1) throw new Error('setTestPaymentCall: no such call');
}

/** G-COM-002-13: whether this statement saves the provider's own answer, for a test that stops there. */
export const savesCallAnswer = (sql: string): boolean =>
  sql.startsWith('INSERT INTO platform.payment_call_answers');

/** G-COM-002-13: whether each kept answer of a call was compared, by attempt. */
export async function keptCallAnswers(
  tx: Transaction,
  operationId: string,
): Promise<readonly boolean[]> {
  const { rows } = await tx.query<{ readonly compared: boolean }>(
    'SELECT compared_at IS NOT NULL AS compared FROM platform.payment_call_answers WHERE operation_id = $1::uuid ORDER BY attempt',
    [operationId],
  );
  return rows.map((row) => row.compared);
}

/** G-COM-002-28: a second reference of the call is saved and nobody compared it yet, as after a server that stopped. */
export const saveUncomparedReference = (
  tx: Transaction,
  operationId: string,
  reference: string,
): Promise<void> => keepListedRecord(tx, operationId, reference);

/** G-COM-005-13: makes the kept answers of a call look like ones saved before their amount was kept. */
export async function forgetAnswerAmounts(tx: Transaction, operationId: string): Promise<void> {
  const { rowCount } = await tx.query(
    'DELETE FROM platform.payment_call_answer_amounts WHERE operation_id = $1::uuid',
    [operationId],
  );
  if (rowCount === 0) throw new Error('forgetAnswerAmounts: no amount was kept');
}

/**
 * Another attempt of the call answers late and names `reference`: "pending" (G-COM-005-9), or, with
 * `made`, that it was done, for that amount or with none kept (G-COM-005-15).
 */
export async function keepLateTestAnswer(
  tx: Transaction,
  operationId: string,
  reference: string,
  made?: { readonly amount: Money | null; readonly conflict: boolean },
): Promise<void> {
  const { rows } = await tx.query<{ readonly attempt: number }>(
    `INSERT INTO platform.payment_call_answers (operation_id, attempt, state, conflict, provider_reference)
     SELECT operation_id, max(attempt) + 1, $3, $4, $2 FROM platform.payment_call_answers
      WHERE operation_id = $1::uuid GROUP BY operation_id RETURNING attempt`,
    [
      operationId,
      reference,
      made === undefined ? 'PENDING' : 'SUCCEEDED',
      made === undefined || made.conflict,
    ],
  );
  const kept = rows[0];
  if (kept === undefined) throw new Error('keepLateTestAnswer: the call has no kept answer');
  const amount = made?.amount ?? null;
  if (amount === null) return;
  await tx.query(INSERT_CALL_ANSWER_AMOUNT_SQL, [
    operationId,
    kept.attempt,
    amount.currency,
    amount.amountMinor.toString(),
  ]);
}

/**
 * G-COM-002-33: a read of an ended call that showed nothing clear, kept by itself, without the step that
 * follows it in Commerce. Without `showed` it is a row older than migration 0166: it does not say what
 * the provider showed.
 */
export async function keepTestClosedCallRead(
  tx: Transaction,
  operationId: string,
  showed: 'PAID_OTHERWISE' | 'PENDING' | null = null,
): Promise<void> {
  const { startedAt, startedOrder } = await startAsking(tx);
  await tx.query(INSERT_CLOSED_CALL_READ_SQL, [
    operationId,
    'NOTHING',
    null,
    null,
    startedAt,
    showed,
    showed === null ? null : 're_shown',
    startedOrder,
    null,
  ]);
}

/**
 * G-COM-005-19: the first attempt answered "pending", or `state`, and named `reference`. The table
 * refuses to change a kept answer, so its triggers are off for this statement.
 */
export async function nameInFirstTestAnswer(
  tx: Transaction,
  operationId: string,
  reference: string,
  state: 'PENDING' | 'DECLINED' = 'PENDING',
): Promise<void> {
  await tx.query('SET LOCAL session_replication_role = replica');
  const { rowCount } = await tx.query(
    'UPDATE platform.payment_call_answers SET state = $3, provider_reference = $2 WHERE operation_id = $1::uuid AND attempt = 1',
    [operationId, reference, state],
  );
  await tx.query('SET LOCAL session_replication_role = origin');
  if (rowCount !== 1) throw new Error('nameInFirstTestAnswer: no such answer');
}

/** G-COM-005-19: the answer to the first attempt was never kept; the others stay. */
export async function dropFirstTestAnswer(tx: Transaction, operationId: string): Promise<void> {
  await tx.query('SET LOCAL session_replication_role = replica');
  const { rowCount } = await tx.query(
    'DELETE FROM platform.payment_call_answers WHERE operation_id = $1::uuid AND attempt = 1',
    [operationId],
  );
  await tx.query('SET LOCAL session_replication_role = origin');
  if (rowCount !== 1) throw new Error('dropFirstTestAnswer: no such answer');
}

/**
 * G-COM-002-13: makes a kept answer look like one recorded before answers were kept, saved at
 * `savedAt` (or a new one saved then, with `carriedOver` false); `null` removes it. The table refuses both, so its triggers are off for these statements.
 */
export async function rewriteCallAnswer(
  tx: Transaction,
  operationId: string,
  savedAt: Date | null,
  carriedOver = true,
): Promise<void> {
  await tx.query('SET LOCAL session_replication_role = replica');
  await (savedAt === null
    ? tx.query('DELETE FROM platform.payment_call_answers WHERE operation_id = $1::uuid', [
        operationId,
      ])
    : tx.query(
        'UPDATE platform.payment_call_answers SET compared_at = NULL, carried_over = $3::boolean, saved_at = $2::timestamptz WHERE operation_id = $1::uuid',
        [operationId, savedAt, carriedOver],
      ));
  await tx.query('SET LOCAL session_replication_role = origin');
}
