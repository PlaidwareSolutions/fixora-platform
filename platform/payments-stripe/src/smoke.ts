import { createHmac, randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { type MoneyCallAnswer, acknowledgedOnlyReason } from '@fixora/platform-payments';

import { type StripePayeeOnboarding, createStripePaymentProviders } from './adapter.js';
import { STRIPE_API_VERSION, STRIPE_WEBHOOK_API_VERSION, createStripeClient } from './transport.js';
import { STRIPE_MAPPED_EVENT_TYPES, createStripeWebhookVerifier } from './verifier.js';

/**
 * The sandbox smoke run (FIX-COM-006 Part 2, plan P2-3 item 5). Manual and gated: never part of the
 * required gate, and no workflow reads its variables (P2-4). Run as
 * `pnpm --filter @fixora/platform-payments-stripe smoke [--require-credentials] [--hold-raises]` after
 * a build. `--hold-raises` is for an account with incremental authorization; without it the run holds as
 * every deployable does, and shows that a raise is refused before any send.
 *
 * - `STRIPE_SMOKE_SECRET_KEY` and `STRIPE_SMOKE_WEBHOOK_SECRET` are read from the owner's own shell
 *   only (P2-O2). When either is absent the run prints `SKIPPED` and is reported as skipped, never as
 *   passed; with `--require-credentials` (the owner-cued form) absence is a failure.
 * - A live-mode key is refused before anything is sent.
 * - Optional: `STRIPE_SMOKE_CONNECTED_ACCOUNT`, a test connected account the owner has already
 *   onboarded in the Dashboard. A new account cannot take a charge until a person completes its
 *   hosted onboarding (OD-W6-21 A), so without it the payment steps are recorded as skipped.
 *
 * The journey: a test connected account and its onboarding link; a customer; a payment entry
 * confirmed with Stripe's test card; an authorization; a raise (or its refusal, recorded); a partial
 * capture with an application fee; a refund (and the application fee Stripe returned); a read by
 * operation id after the search delay; a second hold on the same card in place of a first one, which is then
 * released (ADR-0023 RH-11, RH-12); the events of the journey through the real verifier, which must take every
 * type the endpoint subscribes to. Payouts
 * are not run: they are withheld until G-COM-002-8. The new account's payout schedule is set to manual
 * before its link is asked for, so a run without a link has failed.
 *
 * The record printed at the end holds step names, outcomes and timings: no id, key, secret or URL.
 * It is the source of ADR-0021's "(verify)" items. Every amount below is a smoke value only, never
 * a policy value: the fee is whatever the run passes, not Fixora's rate.
 */

const SECRET_VAR = 'STRIPE_SMOKE_SECRET_KEY';
const WEBHOOK_VAR = 'STRIPE_SMOKE_WEBHOOK_SECRET';
const ACCOUNT_VAR = 'STRIPE_SMOKE_CONNECTED_ACCOUNT';
const HOLD_RAISES_FLAG = '--hold-raises';
const LIVE = /^(sk|rk|pk)_live_/;

/** Smoke-only account settings (test mode): NOT the decision P2-O4 waits for. */
const SMOKE_ONBOARDING: StripePayeeOnboarding = Object.freeze({
  dashboard: 'express',
  feesCollector: 'stripe',
  lossesCollector: 'stripe',
  country: 'US',
  refreshUrl: 'https://example.com/fixora-smoke/refresh',
  returnUrl: 'https://example.com/fixora-smoke/return',
});

interface Step {
  readonly step: string;
  readonly outcome: string;
  readonly ms: number;
}

const record: Step[] = [];
const CONTEXT = { correlationId: 'stripe-smoke', cancellation: NEVER_CANCELLED };

async function step<T>(
  name: string,
  run: () => Promise<T>,
  describe: (value: T) => string,
): Promise<T> {
  const started = Date.now();
  try {
    const value = await run();
    record.push({ step: name, outcome: describe(value), ms: Date.now() - started });
    return value;
  } catch (error) {
    const outcome = isProviderFailure(error) ? `failed ${error.code}` : 'failed (unexpected)';
    record.push({ step: name, outcome, ms: Date.now() - started });
    throw error;
  }
}

function skip(name: string, reason: string): void {
  record.push({ step: name, outcome: `skipped: ${reason}`, ms: 0 });
}

const moneyOutcome = (answer: MoneyCallAnswer): string =>
  `${answer.status}${answer.amount === null ? '' : ` ${String(answer.amount.amountMinor)} ${answer.amount.currency}`}`;

/** What the endpoint sends (SC-6): the verifier must take each of these. */
const SUBSCRIBED: ReadonlySet<string> = new Set(STRIPE_MAPPED_EVENT_TYPES);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function print(status: 'PASSED' | 'FAILED'): void {
  process.stdout.write(
    `${JSON.stringify({ run: 'stripe-sandbox-smoke', apiVersion: STRIPE_API_VERSION, status, steps: record }, null, 2)}\n`,
  );
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  const require = argv.includes('--require-credentials');
  const key = env[SECRET_VAR];
  const webhookSecret = env[WEBHOOK_VAR];
  if (key === undefined || key === '' || webhookSecret === undefined || webhookSecret === '') {
    const message = `SKIPPED: no Stripe test-mode credentials (set ${SECRET_VAR} and ${WEBHOOK_VAR})`;
    if (require) {
      process.stderr.write(`FAILED: credentials required. ${message}\n`);
      return 1;
    }
    process.stdout.write(`${message}\n`);
    return 0;
  }
  if (LIVE.test(key) || !/^(sk|rk)_test_/.test(key) || !webhookSecret.startsWith('whsec_')) {
    process.stderr.write(
      `FAILED: ${SECRET_VAR} must be a test-mode key and ${WEBHOOK_VAR} a signing secret; live keys are refused (OD-W6-09)\n`,
    );
    return 1;
  }
  const holdRaises = argv.includes(HOLD_RAISES_FLAG) ? 'enabled' : 'withheld';
  const { gateway, payouts } = createStripePaymentProviders({
    secretKey: key,
    fetch: (url, init) => fetch(url, init),
    payeeOnboarding: SMOKE_ONBOARDING,
    payouts: 'withheld',
    holdRaises,
  });
  // test-only steps the ports do not offer (confirming the entry with a test card; reading events)
  const stripe = createStripeClient(key, (url, init) => fetch(url, init));
  try {
    const created = await step(
      'onboardPayee (a new test connected account, Accounts v2, and its hosted link)',
      () =>
        payouts.onboardPayee(
          { operationId: randomUUID(), payeeOrganizationId: randomUUID() },
          CONTEXT,
        ),
      (answer) => (answer.onboarding === null ? 'account, no link' : 'account and link'),
    );
    // the account is made and its payouts were not confirmed as held, or Stripe gave no link: not a pass
    if (created.onboarding === null) {
      print('FAILED');
      return 1;
    }
    const account = env[ACCOUNT_VAR];
    if (account === undefined || !/^acct_[A-Za-z0-9]+$/.test(account)) {
      skip('payment journey', `no onboarded test account (set ${ACCOUNT_VAR})`);
      print('PASSED');
      return 0;
    }
    await step(
      'getPayeeStatus',
      () => payouts.getPayeeStatus({ payeeReference: account }, CONTEXT),
      (answer) => answer.status,
    );
    const customer = await step(
      'createCustomerReference (on the connected account)',
      () =>
        gateway.createCustomerReference(
          { operationId: randomUUID(), customerId: randomUUID(), payeeReference: account },
          CONTEXT,
        ),
      () => 'created',
    );
    const entry = await step(
      'createPaymentEntry (SetupIntent)',
      () =>
        gateway.createPaymentEntry(
          {
            operationId: randomUUID(),
            customerReference: customer.customerReference,
            currency: 'USD',
          },
          CONTEXT,
        ),
      (answer) => answer.kind,
    );
    const setupIntentId = entry.entryReference.split('/')[1] ?? '';
    const confirmed = await step(
      'confirm the entry with the test card (test only)',
      () =>
        stripe.setupIntents.confirm(
          setupIntentId,
          { payment_method: 'pm_card_visa' },
          { stripeAccount: account },
        ),
      (intent) => intent.status,
    );
    const method =
      typeof confirmed.payment_method === 'string'
        ? confirmed.payment_method
        : (confirmed.payment_method?.id ?? '');
    const USD = (minor: bigint) => money(minor, 'USD');
    const authorizeId = randomUUID();
    const hold = await step(
      'authorize 5000',
      () =>
        gateway.authorize(
          {
            operationId: authorizeId,
            customerReference: customer.customerReference,
            paymentMethodReference: method,
            amount: USD(5_000n),
          },
          CONTEXT,
        ),
      moneyOutcome,
    );
    const reference = hold.providerReference ?? '';
    let raised = false;
    try {
      const raise = await step(
        `adjustAuthorization to 6000 (raises ${holdRaises})`,
        () =>
          gateway.adjustAuthorization(
            { operationId: randomUUID(), authorizationReference: reference, amount: USD(6_000n) },
            CONTEXT,
          ),
        moneyOutcome,
      );
      raised = raise.status === 'SUCCEEDED';
    } catch {
      // recorded: refused before any send (withheld), or by Stripe on this account
    }
    // below what is held either way; both give back 100 of the fee of 500 with a fifth refunded
    const [charged, refunded] = raised ? [5_500n, 1_100n] : [4_500n, 900n];
    await step(
      `capture ${String(charged)} with an application fee of 500 (smoke values)`,
      () =>
        gateway.capture(
          {
            operationId: randomUUID(),
            authorizationReference: reference,
            amount: USD(charged),
            platformFee: USD(500n),
          },
          CONTEXT,
        ),
      (answer) =>
        `${moneyOutcome(answer)}; card fee ${(answer.processingFee ?? null) === null ? 'not yet readable' : 'read'}`,
    );
    await step(
      `refund ${String(refunded)} with the application fee returned in proportion`,
      () =>
        gateway.refund(
          { operationId: randomUUID(), captureReference: reference, amount: USD(refunded) },
          CONTEXT,
        ),
      moneyOutcome,
    );
    // ADR-0023 RH-10: what Stripe answers to a release, to a second one of the same hold, and to one
    // of a hold already charged
    const second = await step(
      'authorize 3000, to be released',
      () =>
        gateway.authorize(
          {
            operationId: randomUUID(),
            customerReference: customer.customerReference,
            paymentMethodReference: method,
            amount: USD(3_000n),
          },
          CONTEXT,
        ),
      moneyOutcome,
    );
    const release = (authorizationReference: string, amount: bigint) =>
      gateway.releaseAuthorization(
        { operationId: randomUUID(), authorizationReference, amount: USD(amount) },
        CONTEXT,
      );
    const releaseOutcome = (answer: Awaited<ReturnType<typeof release>>) =>
      `${moneyOutcome(answer)}; already ended: ${String(answer.holdAlreadyEnded ?? 'not said')}`;
    const held = second.providerReference ?? '';
    // RH-11: the same card, read from the earlier hold; the earlier one stands until it is released
    const replacement = await step(
      'replaceAuthorization: 3500 on the same card in place of the 3000',
      () =>
        gateway.replaceAuthorization(
          {
            operationId: randomUUID(),
            replacedAuthorizationReference: held,
            customerReference: customer.customerReference,
            amount: USD(3_500n),
          },
          CONTEXT,
        ),
      moneyOutcome,
    );
    await step('releaseAuthorization of 3000', () => release(held, 3_000n), releaseOutcome);
    await step(
      'releaseAuthorization of the same hold again (expected: already ended)',
      () => release(held, 3_000n),
      releaseOutcome,
    );
    await step(
      'releaseAuthorization of the new hold of 3500',
      () => release(replacement.providerReference ?? '', 3_500n),
      releaseOutcome,
    );
    await step(
      'releaseAuthorization of the charged payment (expected DECLINED)',
      () => release(reference, charged),
      releaseOutcome,
    );
    const intentId = reference.split('/')[1] ?? '';
    await step(
      'the application fee Stripe returned (expected 100 of 500)',
      async () => {
        const intent = await stripe.paymentIntents.retrieve(
          intentId,
          {},
          { stripeAccount: account },
        );
        const charge = typeof intent.latest_charge === 'string' ? intent.latest_charge : '';
        const fees = await stripe.applicationFees.list({ charge, limit: 1 });
        return fees.data[0]?.amount_refunded ?? null;
      },
      (returned) =>
        returned === null ? 'no application fee found' : `returned ${String(returned)}`,
    );
    skip('createPayout', 'this run withholds payouts, as every deployable does (G-COM-002-8)');
    await step(
      'getPaymentStatus by operation id (Search, after its delay)',
      async () => {
        for (let attempt = 0; attempt < 12; attempt += 1) {
          const answer = await gateway.getPaymentStatus(
            {
              subject: 'AUTHORIZATION',
              operationId: authorizeId,
              accountReference: account,
            },
            CONTEXT,
          );
          if (answer.found) return `found after about ${String(attempt * 10)} s`;
          await sleep(10_000);
        }
        return 'not found within two minutes';
      },
      (outcome) => outcome,
    );
    const verifier = createStripeWebhookVerifier({ secret: new SecretValue(webhookSecret) });
    await step(
      "the journey's events through the verifier (signed locally with the endpoint secret)",
      async () => {
        const events = await stripe.events.list({ limit: 30 }, { stripeAccount: account });
        const outcomes = new Map<string, number>();
        const refused = new Set<string>();
        for (const event of events.data) {
          // listed events carry the account's default version; the endpoint sends the one it was made with
          const body = JSON.stringify({
            ...event,
            account,
            api_version: STRIPE_WEBHOOK_API_VERSION,
          });
          const t = Math.floor(Date.now() / 1000);
          const signature = createHmac('sha256', webhookSecret)
            .update(`${String(t)}.${body}`)
            .digest('hex');
          let outcome: string;
          try {
            const verified = await verifier.verify(
              {
                rawBody: new TextEncoder().encode(body),
                header: (name) =>
                  name === 'stripe-signature' ? `t=${String(t)},v1=${signature}` : undefined,
              },
              CONTEXT,
            );
            const acknowledged = acknowledgedOnlyReason(verified.payload);
            outcome =
              acknowledged === null
                ? `${event.type} mapped`
                : `${event.type} acknowledged (${acknowledged})`;
          } catch {
            outcome = `${event.type} refused`;
            if (SUBSCRIBED.has(event.type)) refused.add(event.type);
          }
          outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
        }
        if (refused.size > 0) {
          throw new Error(`the verifier refused ${[...refused].join(', ')}`);
        }
        return [...outcomes.entries()]
          .map(([name, count]) => `${name} x${String(count)}`)
          .join('; ');
      },
      (summary) => summary,
    );
    print('PASSED');
    return 0;
  } catch {
    print('FAILED');
    return 1;
  }
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  void main(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}
