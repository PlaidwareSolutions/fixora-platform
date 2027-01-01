import { isDeepStrictEqual } from 'node:util';

import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import type { Logger } from '@fixora/platform-observability';
import { SCRIPTED_PROVIDER } from '@fixora/platform-payments/testing';
import {
  TEST_SIGNATURE_HEADER,
  createTestWebhookVerifier,
  signTestWebhook,
} from '@fixora/platform-webhooks/testing';

import { UNSELECTED_PROVIDER } from '../../http/authentication.js';
import { createRouter } from '../../http/router.js';
import { createApiServer } from '../../http/server.js';
import { paymentWebhookRoutes } from '../../routes/payments-webhook.js';
import type { IdentityApi } from '../identity-api.js';
import type { LoadRecorder } from './measure.js';
import {
  type BookEntry,
  CARD_FEE_MINOR,
  PAYEE_ACCOUNT,
  type ProviderBook,
  type ProviderReport,
  createProviderBook,
} from './provider-book.js';

/**
 * Money in a load run (FIX-PROD-003 Part 1b, plan D-7 to D-9): the provider double's reports on their
 * way to Fixora, Commerce's payout job and report sweep, and the comparison of Fixora's records with the
 * provider's own book.
 */
const SECRET = 'load-run-payment-reports';
/** A provider sends a refused report again for days; here for 30 seconds. */
const DELIVERY_BOUND_MS = 30_000;

type Commerce = NonNullable<IdentityApi['commerce']>['application'];

export interface LoadPayments {
  readonly book: ProviderBook;
  /** Deliveries refused at first (the twin of one still in work) and taken in when sent again. */
  readonly repeated: () => number;
  /** Opens the webhook route and starts the payout job, once the API it belongs to is up. */
  start(api: IdentityApi, logger: Logger): Promise<void>;
  /** Waits until every report sent so far was taken in; throws for one that never was. */
  reportsTakenIn(): Promise<void>;
  /** Every report of the run once more, all at the same time; answers how many. */
  sendAllAgain(): Promise<number>;
  /** Applies what arrived before the change it is about, as the worker's sweep does later. */
  applyHeldReports(): Promise<void>;
  /** Stops the payout job; throws if it broke off. */
  stopJob(): Promise<void>;
  close(): Promise<void>;
}

export function createLoadPayments(recorder: LoadRecorder, journey: string): LoadPayments {
  let base = '';
  let commerce: Commerce | undefined;
  let closeServer: (() => Promise<void>) | undefined;
  let job: { stop(): Promise<void> } | undefined;
  const deliveries = new Set<Promise<void>>();
  const failures: string[] = [];
  let repeats = 0;

  const deliver = (report: ProviderReport): Promise<void> =>
    recorder.time(journey, 'receivePaymentWebhook', async () => {
      const until = Date.now() + DELIVERY_BOUND_MS;
      for (;;) {
        const response = await fetch(`${base}/webhooks/payments/${SCRIPTED_PROVIDER}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [TEST_SIGNATURE_HEADER]: signTestWebhook(SECRET, report.body),
          },
          body: report.body,
        });
        const answer = (await response.json()) as { error?: { code?: string } };
        if (response.status === 202) return;
        if (Date.now() > until)
          throw new Error(
            `a provider report was answered ${String(response.status)} ${String(answer.error?.code)}`,
          );
        repeats += 1;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    });
  const track = (report: ProviderReport): void => {
    const sent: Promise<void> = deliver(report)
      .catch((error: unknown) => {
        failures.push(error instanceof Error ? error.message : 'unknown');
      })
      .finally(() => deliveries.delete(sent));
    deliveries.add(sent);
  };
  // twice at the same time, while the call that caused it is still open
  const book = createProviderBook((report) => {
    track(report);
    track(report);
  });
  const settled = async (): Promise<void> => {
    while (deliveries.size > 0) await Promise.all(deliveries);
    if (failures.length > 0) throw new Error(failures[0]);
  };

  return {
    book,
    repeated: () => repeats,
    async start(api, logger) {
      commerce = api.commerce?.application;
      if (commerce === undefined) throw new Error('the load API composed no Commerce');
      const server = createApiServer({
        router: createRouter(
          paymentWebhookRoutes({
            provider: SCRIPTED_PROVIDER,
            verifier: createTestWebhookVerifier({ secret: SECRET }),
            database: api.database,
            recorder: commerce.providerWebhooks.recorder,
            payeeChanged: commerce.payeeStatus.askAfterReport,
          }),
        ),
        logger,
        database: api.database,
        provider: UNSELECTED_PROVIDER,
        authorizer: DENY_ALL_AUTHORIZER,
        settings: { bodyLimitBytes: 4096, requestTimeoutMs: 10_000 },
      });
      base = `http://127.0.0.1:${String((await server.listen(0, '127.0.0.1')).port)}`;
      closeServer = () => server.close(1000);
      job = runPayoutJob(commerce);
    },
    reportsTakenIn: settled,
    async sendAllAgain() {
      const all = book.reports();
      for (const report of all) track(report);
      await settled();
      return all.length;
    },
    async applyHeldReports() {
      if (commerce === undefined) throw new Error('the load payments did not start');
      const run = await commerce.jobs.reconcileProviderFacts({ marginMs: 0 });
      const failed = Object.entries(run.outcomes).filter(([name]) => name.includes('failed'));
      if (run.interrupted || failed.length > 0) throw new Error('the report sweep failed');
    },
    async stopJob() {
      const running = job;
      job = undefined;
      await running?.stop();
    },
    async close() {
      try {
        await job?.stop();
      } finally {
        await Promise.all(deliveries);
        await closeServer?.();
      }
    },
  };
}

/**
 * The job of `fixora-worker` that reads the card fee and creates each payout, in a loop: the same job
 * code, in this process, because the worker process takes no provider double (plan D-8). A capture
 * that failed stays for the next run, as in the worker; the check after the run finds a missing payout.
 */
function runPayoutJob(commerce: Commerce): { stop(): Promise<void> } {
  const state = { on: true };
  const loop = (async () => {
    while (state.on) {
      await commerce.jobs.createCapturePayouts();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  })();
  loop.catch(() => undefined);
  return {
    async stop() {
      state.on = false;
      await loop;
    },
  };
}

/** What Fixora recorded of one job's money, read from its tables. */
export interface JobMoney {
  readonly state: string;
  readonly currency: string;
  /** The first hold, then what it was raised to. */
  readonly holds: readonly bigint[];
  readonly captures: readonly bigint[];
  readonly refunds: readonly { readonly status: string; readonly amount: bigint }[];
  readonly payouts: readonly {
    readonly state: string;
    readonly amount: bigint;
    readonly share: bigint;
    readonly fee: bigint;
    readonly requests: number;
  }[];
  readonly platform_fee: bigint | null;
  /** The provider's name of the hold and the charge, as Fixora recorded it. */
  readonly reference: string | null;
}

/** The same row as it leaves the database: every amount as text, so that none passes through a float. */
interface JobMoneyRow extends Record<string, unknown> {
  readonly state: string;
  readonly currency: string;
  readonly holds: readonly string[];
  readonly captures: readonly string[];
  readonly refunds: readonly { readonly status: string; readonly amount: string }[];
  readonly payouts: readonly {
    readonly state: string;
    readonly amount: string;
    readonly share: string;
    readonly fee: string;
    readonly requests: number;
  }[];
  readonly platform_fee: string | null;
  readonly reference: string | null;
}

export async function readJobMoney(database: Database): Promise<readonly JobMoney[]> {
  const { rows } = await database.transaction((tx) =>
    tx.query<JobMoneyRow>(
      `SELECT p.state, p.currency, (SELECT min(c.provider_reference) FROM commerce.payment_captures c WHERE c.payment_id = p.id) AS reference,
              COALESCE((SELECT json_agg(a.amount_minor::text ORDER BY a.sequence_number)
                 FROM commerce.payment_authorizations a WHERE a.payment_id = p.id), '[]') AS holds,
              COALESCE((SELECT json_agg(c.amount_minor::text)
                 FROM commerce.payment_captures c WHERE c.payment_id = p.id), '[]') AS captures,
              COALESCE((SELECT json_agg(json_build_object('status', r.status, 'amount', r.amount_minor::text))
                 FROM commerce.refunds r WHERE r.payment_id = p.id), '[]') AS refunds,
              COALESCE((SELECT json_agg(json_build_object('state', o.state, 'amount', o.amount_minor::text,
                        'share', o.payee_share_minor::text, 'fee', o.processing_fee_minor::text,
                        'requests', (SELECT count(*) FROM commerce.payout_release_intents i WHERE i.payout_id = o.id)))
                 FROM commerce.payouts o WHERE o.payment_id = p.id), '[]') AS payouts,
              (SELECT f.amount_minor::text FROM commerce.platform_fees f WHERE f.payment_id = p.id) AS platform_fee
         FROM commerce.payments p ORDER BY p.created_at, p.id`,
    ),
  );
  return rows.map((row) => ({
    ...row,
    holds: row.holds.map(BigInt),
    captures: row.captures.map(BigInt),
    refunds: row.refunds.map(({ status, amount }) => ({ status, amount: BigInt(amount) })),
    payouts: row.payouts.map(({ state, amount, share, fee, requests }) => ({
      state,
      amount: BigInt(amount),
      share: BigInt(share),
      fee: BigInt(fee),
      requests,
    })),
    platform_fee: row.platform_fee === null ? null : BigInt(row.platform_fee),
  }));
}

export interface ReportRecord {
  /** Reports the provider made, each delivered at least three times. */
  readonly made: number;
  readonly recorded: number;
  readonly not_applied: number;
  readonly open_items: number;
  readonly unanswered_calls: number;
}

export async function readReports(database: Database, made: number): Promise<ReportRecord> {
  const { rows } = await database.transaction((tx) =>
    tx.query<Omit<ReportRecord, 'made'> & Record<string, unknown>>(
      `SELECT (SELECT count(*)::int FROM commerce.provider_events) AS recorded,
              (SELECT count(*)::int FROM commerce.provider_events e
                 LEFT JOIN commerce.provider_event_facts f ON f.provider_event_id = e.id
                 LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = e.id
                WHERE COALESCE(s.outcome, f.disposition, 'NO_FACT') NOT IN ('APPLIED', 'ALREADY_APPLIED', 'SETTLEMENT_CHECKED')) AS not_applied,
              (SELECT count(*)::int FROM commerce.reconciliation_items WHERE status = 'OPEN') AS open_items,
              (SELECT count(*)::int FROM platform.payment_provider_calls
                WHERE state NOT IN ('SUCCEEDED')) AS unanswered_calls`,
    ),
  );
  const [row] = rows;
  if (row === undefined) throw new Error('the reports could not be read');
  return { made, ...row };
}

/** What each job was approved to pay, and what the run asked to give back on a refunded one. */
export interface AskedMoney {
  readonly currency: string;
  readonly jobs: number;
  readonly firstPrice: bigint;
  readonly approvedPrice: bigint;
  readonly platformFee: bigint;
  readonly refund: bigint;
  /** Jobs whose charge was partly returned; the others were paid out. */
  readonly refundedJobs: number;
}

/**
 * The money rules of a run (plan D-9), Fixora's records against the provider's book. Each broken one
 * is a sentence; none names an id. An empty list is the only good answer.
 */
export function moneyProblems(
  asked: AskedMoney,
  jobs: readonly JobMoney[],
  book: readonly BookEntry[],
  reports: ReportRecord,
): readonly string[] {
  const problems: string[] = [];
  const must = (holds: boolean, sentence: string): void => {
    if (!holds) problems.push(sentence);
  };
  const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(a, b);
  const ascending = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);
  const of = (kind: BookEntry['kind']) => book.filter((entry) => entry.kind === kind);
  const minor = (entries: readonly BookEntry[]) => entries.map((entry) => entry.amountMinor);

  must(jobs.length === asked.jobs, 'not exactly one payment per job');
  must(
    of('authorize').length === asked.jobs,
    'the provider did not place exactly one hold per job',
  );
  must(
    book.every((entry) => entry.calls === 1),
    'a request reached the provider more than once',
  );
  must(
    jobs.every((job) => job.currency === asked.currency) &&
      book.every((entry) => entry.currency === asked.currency),
    'an amount is in another currency',
  );
  // whatever is on a hold or a charge that belongs to no job is missed by the check of each job
  must(
    of('adjustAuthorization').length === asked.jobs &&
      of('capture').length === asked.jobs &&
      of('refund').length === asked.refundedJobs,
    'the provider raised, charged or gave back something else than the jobs asked',
  );
  must(
    of('createPayout').every((entry) => entry.on === PAYEE_ACCOUNT),
    'a payout went to another company',
  );
  let refunded = 0;
  for (const job of jobs) {
    const holds = of('authorize').filter((entry) => entry.reference === job.reference);
    const raises = of('adjustAuthorization').filter((entry) => entry.on === job.reference);
    const charges = of('capture').filter((entry) => entry.on === job.reference);
    const returns = of('refund').filter((entry) => entry.on === job.reference);
    must(
      same(minor(holds), [asked.firstPrice]) && same(minor(raises), [asked.approvedPrice]),
      'a hold at the provider is not the approved price',
    );
    must(
      same(job.holds, [asked.firstPrice, asked.approvedPrice]),
      'a recorded hold is not the approved price',
    );
    must(
      same(minor(charges), [asked.approvedPrice]),
      'the provider did not charge the approved price once',
    );
    must(
      same(job.captures, [asked.approvedPrice]),
      'not one recorded charge of the approved price',
    );
    const payout = job.payouts[0];
    must(job.payouts.length === 1, 'not exactly one payout record per charge');
    must(
      payout !== undefined &&
        job.platform_fee === asked.platformFee &&
        same(
          charges.map((entry) => entry.platformFeeMinor),
          [asked.platformFee],
        ) &&
        payout.fee === CARD_FEE_MINOR &&
        payout.share === asked.approvedPrice - asked.platformFee &&
        payout.amount === payout.share - CARD_FEE_MINOR,
      'the shares of a charge do not add up to it',
    );
    const wasRefunded = job.refunds.length > 0 || returns.length > 0;
    if (wasRefunded) {
      refunded += 1;
      must(
        same(job.refunds, [{ status: 'COMPLETED', amount: asked.refund }]) &&
          same(minor(returns), [asked.refund]) &&
          job.state === 'PARTIALLY_REFUNDED',
        'a refund is not the one that was asked, once',
      );
      must(
        payout?.requests === 0 && payout.state !== 'PAID' && payout.state !== 'RELEASED',
        'a refunded job was paid out',
      );
    } else {
      must(
        payout?.requests === 1 && payout.state === 'PAID' && job.state === 'CAPTURED',
        'a charged job was not paid out exactly once',
      );
    }
  }
  must(refunded === asked.refundedJobs, 'not exactly the asked jobs were refunded');
  must(
    same(
      minor(of('createPayout')).sort(ascending),
      jobs
        .flatMap((job) => job.payouts.filter((payout) => payout.requests > 0))
        .map((payout) => payout.amount)
        .sort(ascending),
    ),
    'the provider paid out other amounts than Fixora recorded',
  );
  must(reports.recorded === reports.made, 'a provider report was not recorded exactly once');
  must(reports.not_applied === 0, 'a provider report was not applied');
  must(reports.open_items === 0, 'an item is open for a person');
  must(reports.unanswered_calls === 0, 'a provider call has no final answer');
  return [...new Set(problems)];
}
