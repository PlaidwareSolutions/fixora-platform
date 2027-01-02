import { randomUUID } from 'node:crypto';

import type * as CommerceApplicationModule from '@fixora/domain-commerce/application';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import { type Database, type Transaction, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox, listJobFailurePage, recordJobFailure } from '@fixora/platform-outbox';
import {
  EVENT_DISPATCH_JOB,
  type EventJob,
  createEventJobWorker,
  createQueueConnection,
} from '@fixora/platform-queues';
import { createTestQueueHarness } from '@fixora/platform-queues/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  CHECK_ALERT_JOB_ID,
  PAYMENTS_QUEUE,
  PAYMENTS_RUNNER_SETTINGS,
  RECONCILE_PROVIDER_FACTS_JOB,
  createCommerceWorker,
  reconcileProviderFactsJobId,
} from './commerce-worker.js';
import { COMMERCE_POLICY_DEFINITIONS } from './commerce-policy-definitions.js';
import { createConsumerRouter } from './consumers.js';

/** What the worker composed Commerce with; the real composition runs unchanged. */
type CommerceDeps = Parameters<(typeof CommerceApplicationModule)['composeCommerceApplication']>[0];
const composedWith = vi.hoisted(
  (): {
    commerce: unknown[];
    /** What the payout evaluation answers instead of running, for the job's own reading of it. */
    evaluated: unknown;
    /** The same for the step that tells of pay that waits for a rule (FIX-COM-005 box 4). */
    undecided: unknown;
    /** The same for the request half of the run. */
    reconciled: unknown;
    /** And for the two halves of the provider job. */
    reported: unknown;
    created: unknown;
    /** What the comparison of payouts answers instead of running (G-COM-005-55). */
    compared: unknown;
    /** The question about waiting companies (G-COM-002-7): fails instead of running. */
    asking: boolean;
    /** The comparison of payouts (FIX-COM-005 box 4): never ends instead of running. */
    comparing: boolean;
    /** What the look at the card holds answers instead of running (G-COM-006-1); an error is thrown. */
    watched: unknown;
  } => ({
    commerce: [],
    evaluated: undefined,
    undecided: undefined,
    reconciled: undefined,
    reported: undefined,
    compared: undefined,
    created: undefined,
    asking: true,
    comparing: true,
    watched: undefined,
  }),
);
vi.mock('@fixora/domain-commerce/application', async (original) => {
  const real = await original<typeof CommerceApplicationModule>();
  return {
    ...real,
    composeCommerceApplication: (deps: CommerceDeps) => {
      composedWith.commerce.push(deps);
      const app = real.composeCommerceApplication(deps);
      const { evaluated, undecided, reconciled, reported, created, asking, comparing, compared } =
        composedWith;
      const answers = <T>(value: unknown, job: T): T =>
        value === undefined ? job : ((() => Promise.resolve(value)) as T);
      const { watched } = composedWith;
      const watchCardHolds =
        watched instanceof Error
          ? () => Promise.reject(watched)
          : answers(watched, app.jobs.watchCardHolds);
      const evaluatePayouts = answers(evaluated, app.jobs.evaluatePayouts);
      const tellOfUndecidedPay = answers(undecided, app.jobs.tellOfUndecidedPay);
      const reconcilePayments = answers(reconciled, app.jobs.reconcilePayments);
      const reconcileProviderFacts = answers(reported, app.jobs.reconcileProviderFacts);
      const createCapturePayouts = answers(created, app.jobs.createCapturePayouts);
      return {
        ...app,
        jobs: {
          ...app.jobs,
          evaluatePayouts,
          tellOfUndecidedPay,
          reconcilePayments,
          reconcileProviderFacts,
          createCapturePayouts,
          watchCardHolds,
          ...(asking
            ? {}
            : { readPayeeStatuses: () => Promise.reject(new Error('the read is broken')) }),
          ...(compared === undefined
            ? {}
            : {
                comparePayouts: () =>
                  compared instanceof Error ? Promise.reject(compared) : Promise.resolve(compared),
              }),
          ...(comparing ? {} : { comparePayouts: () => new Promise<never>(() => undefined) }),
        },
      };
    },
  };
});

/**
 * FIX-COM-004 Part 1 through the worker's consumer router (the FIX-ID-004 runner) on a real
 * PostgreSQL, with no queue (the FIX-RISK-006 pattern): `CLAIM_OPENED` and `CLAIM_CLOSED`, appended to
 * the real outbox as Trust & Risk appends them, are applied by the Commerce consumers exactly as the
 * runner applies them (the envelope validated against the registered contract, one transaction under
 * `consumeOnce`). A duplicate delivery changes nothing; an open claim holds its work order and its
 * close lifts only that hold. The record-only sweep runs as a scheduled job and, with nothing
 * stranded, examines nothing.
 */
const IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};

function databaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === '') throw new Error('DATABASE_URL must be set');
  return value;
}

describe('FIX-COM-004 Part 1: the Commerce consumers and the sweep in fixora-worker', () => {
  const sink = createMemorySink();
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const contracts = loadEventContracts({ repositoryRoot: findRepositoryRoot(process.cwd()) ?? '' });
  const outbox = createOutbox({ contracts });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('not initialised');
    return database;
  };
  const ta = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('not initialised');
    return admin;
  };
  const worker = () =>
    createCommerceWorker({ database: db(), logger, telemetry: NOOP_TELEMETRY, outbox });
  const router = () =>
    createConsumerRouter({
      database: db(),
      contracts,
      consumers: worker().consumers,
      logger,
      telemetry: NOOP_TELEMETRY,
      statementTimeoutMs: 5_000,
    });

  /** A claim event as Trust & Risk appends it; returns it as a dispatched job. */
  async function claimEvent(
    which: 'claim_opened' | 'claim_closed',
    claim: { claimId: string; workOrderId: string; serviceRequestId: string },
    closedAs?: 'DECIDED' | 'WITHDRAWN_IN_ERROR',
  ) {
    const version = closedAs === undefined ? 1 : 2;
    const payload =
      closedAs !== undefined
        ? {
            claim_id: claim.claimId,
            work_order_id: claim.workOrderId,
            service_request_id: claim.serviceRequestId,
            outcome_code: closedAs === 'DECIDED' ? 'TEST_OUTCOME_A' : null,
            policy_version_id: closedAs === 'DECIDED' ? randomUUID() : null,
            closed_reason: closedAs,
            status: 'CLOSED',
          }
        : which === 'claim_opened'
          ? {
              claim_id: claim.claimId,
              work_order_id: claim.workOrderId,
              service_request_id: claim.serviceRequestId,
              incident_id: null,
              status: 'OPEN',
            }
          : {
              claim_id: claim.claimId,
              work_order_id: claim.workOrderId,
              service_request_id: claim.serviceRequestId,
              outcome_code: 'TEST_OUTCOME_A',
              policy_version_id: randomUUID(),
              status: 'CLOSED',
            };
    const envelope = await runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        outbox.append(tx, {
          event_type: `fixora.trust_risk.${which}`,
          event_version: version,
          producer: 'trust-risk',
          aggregate_type: 'Claim',
          aggregate_id: claim.claimId,
          occurred_at: new Date(),
          actor_type: 'user',
          actor_id: randomUUID(),
          market_id: null,
          causation_id: null,
          payload,
        }),
      ),
    );
    return (attempt = 1): EventJob => ({
      id: envelope.event_id,
      name: EVENT_DISPATCH_JOB,
      data: envelope,
      attempt,
      final: false,
    });
  }

  const holds = (workOrderId: string) =>
    ta().rows<{ claim_id: string; released_at: Date | null }>(
      'SELECT claim_id, released_at FROM commerce.payout_claim_holds WHERE work_order_id = $1 ORDER BY claim_id',
      [workOrderId],
    );

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(databaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('the router routes each section 10 event to its Commerce consumer', () => {
    expect(router().routes).toEqual({
      'fixora.service_execution.scope_confirmed': ['commerce.scope-confirmed'],
      'fixora.service_execution.scope_change_approved': ['commerce.scope-change-approved'],
      'fixora.service_execution.work_completed': ['commerce.work-completed'],
      'fixora.service_execution.customer_signed_off': ['commerce.customer-signed-off'],
      'fixora.trust_risk.claim_opened': ['commerce.claim-opened'],
      'fixora.trust_risk.claim_closed': ['commerce.claim-closed'],
      'fixora.trust_risk.eligibility_block_created': ['commerce.eligibility-block-created'],
      // G-COM-004-1 step 3
      'fixora.service_execution.work_order_cancelled': ['commerce.work-order-cancelled'],
      // G-COM-DEL-1 (reporting half)
      'fixora.customer_identity.account_erasure_requested': ['commerce.erasure-held-report'],
    });
  });

  test('a claim holds its work order once however often it is delivered; its close lifts only that hold', async () => {
    const workOrderId = randomUUID();
    const serviceRequestId = randomUUID();
    const first = { claimId: randomUUID(), workOrderId, serviceRequestId };
    const second = { claimId: randomUUID(), workOrderId, serviceRequestId };
    const openFirst = await claimEvent('claim_opened', first);
    const openSecond = await claimEvent('claim_opened', second);
    const r = router();
    await r.process(openFirst());
    await r.process(openFirst(2));
    await r.process(openSecond());
    expect((await holds(workOrderId)).map((h) => [h.claim_id, h.released_at])).toEqual(
      [
        [first.claimId, null],
        [second.claimId, null],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    const closeFirst = await claimEvent('claim_closed', first);
    await r.process(closeFirst());
    await r.process(closeFirst(2));
    const after = await holds(workOrderId);
    expect(after.find((h) => h.claim_id === first.claimId)?.released_at).toEqual(expect.any(Date));
    expect(after.find((h) => h.claim_id === second.claimId)?.released_at).toBeNull();
    // one placement and one release audited per claim, never one per delivery
    const audits = await ta().rows<{ action: string }>(
      "SELECT action FROM platform.audit_events WHERE resource_type = 'claim' AND resource_id = $1 ORDER BY occurred_at",
      [first.claimId],
    );
    expect(audits.map((a) => a.action)).toEqual([
      'payout.claim-hold.place',
      'payout.claim-hold.release',
    ]);
  });

  /*
   * FIX-RISK-009 withdrawal plan, Part A (founder round 31, OD-RISK-009-05 option A): CLAIM_CLOSED
   * version 2, appended through the real outbox (validated against the registered schema) and run
   * through the router, releases the hold through the same path for DECIDED and WITHDRAWN_IN_ERROR,
   * also when it arrives before the placement; version 1 is still applied.
   */
  const placedAndReleased = (workOrderId: string) =>
    ta().rows<{ placed: boolean; released: boolean }>(
      'SELECT placed_event_id IS NOT NULL AS placed, released_event_id IS NOT NULL AS released FROM commerce.payout_claim_holds WHERE work_order_id = $1',
      [workOrderId],
    );
  const auditsOf = async (claimId: string) =>
    (
      await ta().rows<{ action: string }>(
        "SELECT action FROM platform.audit_events WHERE resource_type = 'claim' AND resource_id = $1 ORDER BY occurred_at",
        [claimId],
      )
    ).map((a) => a.action);

  test.each(['DECIDED', 'WITHDRAWN_IN_ERROR'] as const)(
    'withdrawal Part A: a version 2 %s close releases the placed hold once, however often delivered',
    async (reason) => {
      const claim = {
        claimId: randomUUID(),
        workOrderId: randomUUID(),
        serviceRequestId: randomUUID(),
      };
      const r = router();
      await r.process((await claimEvent('claim_opened', claim))());
      const close = await claimEvent('claim_closed', claim, reason);
      await r.process(close());
      await r.process(close(2));
      expect(await placedAndReleased(claim.workOrderId)).toEqual([
        { placed: true, released: true },
      ]);
      expect(await auditsOf(claim.claimId)).toEqual([
        'payout.claim-hold.place',
        'payout.claim-hold.release',
      ]);
    },
  );

  test.each(['DECIDED', 'WITHDRAWN_IN_ERROR'] as const)(
    'withdrawal Part A: a version 2 %s close delivered before the placement leaves nothing held',
    async (reason) => {
      const claim = {
        claimId: randomUUID(),
        workOrderId: randomUUID(),
        serviceRequestId: randomUUID(),
      };
      const r = router();
      const open = await claimEvent('claim_opened', claim);
      const close = await claimEvent('claim_closed', claim, reason);
      await r.process(close());
      expect(await placedAndReleased(claim.workOrderId)).toEqual([
        { placed: false, released: true },
      ]);
      await r.process(open());
      await r.process(open(2));
      expect(await placedAndReleased(claim.workOrderId)).toEqual([
        { placed: true, released: true },
      ]);
      expect(await holds(claim.workOrderId)).toEqual([
        { claim_id: claim.claimId, released_at: expect.any(Date) as unknown },
      ]);
    },
  );

  test('withdrawal Part A: a version 2 withdrawal and the placement delivered at once, either order, leave nothing held', async () => {
    for (let round = 0; round < 4; round += 1) {
      const claim = {
        claimId: randomUUID(),
        workOrderId: randomUUID(),
        serviceRequestId: randomUUID(),
      };
      const open = await claimEvent('claim_opened', claim);
      const close = await claimEvent('claim_closed', claim, 'WITHDRAWN_IN_ERROR');
      const jobs = round % 2 === 0 ? [open(), close()] : [close(), open()];
      await Promise.all(jobs.map((job) => router().process(job)));
      expect(await placedAndReleased(claim.workOrderId), String(round)).toEqual([
        { placed: true, released: true },
      ]);
    }
  });

  test('withdrawal Part A: a version 1 close (published before the producer moves) is still applied', async () => {
    const claim = {
      claimId: randomUUID(),
      workOrderId: randomUUID(),
      serviceRequestId: randomUUID(),
    };
    const r = router();
    await r.process((await claimEvent('claim_opened', claim))());
    await r.process((await claimEvent('claim_closed', claim))());
    expect(await placedAndReleased(claim.workOrderId)).toEqual([{ placed: true, released: true }]);
  });

  test('the sweep job runs record-only: with nothing stranded it examines nothing', async () => {
    const job = worker().reconcilePaymentsJob;
    expect(job.name).toBe('commerce-reconcile-payments');
    const ran = await job.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: job.runBoundMs,
      boundReached: () => false,
    });
    // FIX-COM-002 Part 9: the same run then evaluates the payouts still NOT_ELIGIBLE (none here)
    expect(ran).toEqual({
      outcome: 'succeeded',
      summary: { examined: 0, evaluation_examined: 0, undecided_pay_examined: 0 },
    });
  });

  test('G-COM-002-13: saved answers that cannot be read make the run partial; the rest of it still runs', async () => {
    const failing = Object.freeze({
      ...db(),
      transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
        db().transaction((tx) =>
          work({
            ...tx,
            query: (sql: string, params?: readonly unknown[]) =>
              sql.includes('platform.payment_call_answers')
                ? Promise.reject(new Error('the database failed'))
                : tx.query(sql, params as never),
          } as Transaction),
        ),
    });
    const job = createCommerceWorker({
      database: failing,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    }).reconcilePaymentsJob;
    const ran = await job.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: job.runBoundMs,
      boundReached: () => false,
    });
    expect(ran).toMatchObject({
      outcome: 'partial',
      // one list each: payments, payouts, customer records and company accounts (G-COM-002-28)
      summary: { answer_failed: 4, evaluation_examined: 0, undecided_pay_examined: 0 },
    });
  });

  test('FIX-COM-002 Part 9: with the Trust & Risk reads composed on the decision pool the job still runs and releases nothing', async () => {
    const composed = createCommerceWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      payoutEvaluation: {
        decisionDatabase: db(),
        declared: createDeclaredPolicies([...COMMERCE_POLICY_DEFINITIONS]),
        serviceVersion: 'test',
      },
    });
    const job = composed.reconcilePaymentsJob;
    const ran = await job.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: job.runBoundMs,
      boundReached: () => false,
    });
    expect(ran).toEqual({
      outcome: 'succeeded',
      summary: { examined: 0, evaluation_examined: 0, undecided_pay_examined: 0 },
    });
    // a run asked to stop before it begins evaluates nothing
    const stopped = await job.run({
      signal: AbortSignal.abort(),
      correlationId: randomUUID(),
      runBoundMs: job.runBoundMs,
      boundReached: () => false,
    });
    expect(stopped.outcome).toBe('interrupted');
    expect(stopped.summary).toMatchObject({ evaluation_examined: 0 });
  });

  describe('FIX-COM-004: what makes a run partial', () => {
    type Counts = Readonly<Record<string, number>>;
    const runWith = async (evaluated: Counts, reconciled?: Counts) => {
      composedWith.evaluated = { examined: 1, outcomes: evaluated, interrupted: false };
      if (reconciled !== undefined) {
        composedWith.reconciled = { examined: 1, outcomes: reconciled, interrupted: false };
      }
      try {
        const job = worker().reconcilePaymentsJob;
        return await job.run({
          signal: new AbortController().signal,
          correlationId: randomUUID(),
          runBoundMs: job.runBoundMs,
          boundReached: () => false,
        });
      } finally {
        composedWith.evaluated = undefined;
        composedWith.reconciled = undefined;
      }
    };

    test('an alert about a payout that could not be written; an unanswered look alone does not', async () => {
      expect(await runWith({ evaluation_unanswered: 1, evaluation_handoff_failed: 1 })).toEqual({
        outcome: 'partial',
        summary: {
          examined: 0,
          evaluation_examined: 1,
          evaluation_unanswered: 1,
          evaluation_handoff_failed: 1,
          undecided_pay_examined: 0,
        },
      });
      expect((await runWith({ evaluation_unanswered: 1 })).outcome).toBe('succeeded');
    });

    test('FIX-COM-005 box 4: pay that waits for a rule, and nobody could be told of it', async () => {
      composedWith.undecided = {
        examined: 1,
        outcomes: { undecided_pay_failed: 1 },
        interrupted: false,
      };
      try {
        expect(await runWith({})).toEqual({
          outcome: 'partial',
          summary: {
            examined: 0,
            evaluation_examined: 1,
            undecided_pay_examined: 1,
            undecided_pay_failed: 1,
          },
        });
      } finally {
        composedWith.undecided = undefined;
      }
    });

    test.each(['failed', 'handoff_failed', 'payout_failed', 'payout_handoff_failed'])(
      'a request that could not be finished, or its item not written: %s alone',
      async (count) => {
        expect(await runWith({}, { [count]: 1 })).toMatchObject({
          outcome: 'partial',
          summary: { examined: 1, [count]: 1 },
        });
      },
    );

    test('not a run in which everything was done, with an item for a person', async () => {
      const done = { applied: 2, payout_item_sweep_advance_failed: 1 };
      expect((await runWith({}, done)).outcome).toBe('succeeded');
    });
  });

  describe('G-COM-002-31: a check that keeps failing tells staff once', () => {
    type Counts = Readonly<Record<string, number>>;
    const START = Date.parse('2026-12-25T10:00:00.000Z');
    const PAYMENTS = 'commerce-check-payment-requests';
    const REPORTS = 'commerce-check-provider-reports';
    const ANSWERS = 'commerce-check-provider-answers';

    /** A database on which every statement that mentions `broken` fails. */
    const failingOn = (broken: string): Database =>
      Object.freeze({
        ...db(),
        transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
          db().transaction((tx) =>
            work({
              ...tx,
              query: (sql: string, params?: readonly unknown[]) =>
                sql.includes(broken)
                  ? Promise.reject(new Error('the database failed'))
                  : tx.query(sql, params as never),
            } as Transaction),
          ),
      });
    /** A worker as a restart leaves it: composed anew, `minutes` after the start. */
    const at = (minutes: number, database: Database = db(), signal?: AbortSignal) =>
      createCommerceWorker({
        ...(signal === undefined ? {} : { signal }),
        database,
        logger,
        telemetry: NOOP_TELEMETRY,
        outbox,
        clock: () => new Date(START + minutes * 60_000),
      });
    const context = (signal = new AbortController().signal, boundReached = false) => ({
      signal,
      correlationId: randomUUID(),
      runBoundMs: 1_000,
      boundReached: () => boundReached,
    });
    const providerJob: EventJob = {
      id: 'x',
      name: RECONCILE_PROVIDER_FACTS_JOB,
      data: {},
      attempt: 1,
      final: true,
    };
    /** One run of the provider job whose sweep answers these counts. */
    const providerRun = async (
      minutes: number,
      facts: Counts,
      captures: Counts = {},
      /** The run was cut short: by its time bound, or by the worker's stop once this has aborted. */
      cut?: AbortSignal,
    ) => {
      const composed = { facts: 0, intents: 0, captures: 0, providerComposed: true };
      composedWith.reported = { ...composed, outcomes: facts, interrupted: false };
      composedWith.created = { ...composed, outcomes: captures, interrupted: cut !== undefined };
      try {
        await at(minutes, db(), cut).paymentsRunner.process(providerJob);
      } finally {
        composedWith.reported = undefined;
        composedWith.created = undefined;
      }
    };
    /** What staff read: the list the Operations app shows. */
    const told = async () =>
      (await db().transaction((tx) => listJobFailurePage(tx, {}))).rows
        .filter((row) => row.jobType?.startsWith('commerce-check-'))
        .map((row) => [row.jobType, row.status, row.attemptCount, row.lastErrorCode, row.withheld]);

    beforeEach(async () => {
      await ta().rows(
        "UPDATE commerce.check_failures SET failures = 0, counted_at = NULL, last_error_code = NULL WHERE check_name <> 'PAYOUT_ELIGIBILITY'",
      );
      await ta().rows("DELETE FROM platform.job_failures WHERE job_type LIKE 'commerce-check-%'");
    });

    test('G-COM-002-7: the provider job also asks about waiting companies; a failure there stops nothing', async () => {
      const lines = () => sink.records.map((line) => JSON.stringify(line));
      const before = lines().length;
      await providerRun(0, {});
      expect(lines().slice(before).join()).toContain('commerce read-payee-statuses run');
      composedWith.asking = false;
      try {
        await providerRun(30, {});
      } finally {
        composedWith.asking = true;
      }
      expect(lines().slice(before).join()).toContain('commerce read-payee-statuses failed');
      expect(await told()).toEqual([]);
    });

    test('the payment check breaks on every run, with a restart before each: one record at the fifth, closed when it works', async () => {
      const broken = failingOn('FROM commerce.provider_call_intents');
      for (const minutes of [0, 30, 60, 90]) {
        const ran = await at(minutes, broken).reconcilePaymentsJob.run(context());
        expect(ran.outcome).toBe('failed');
      }
      expect(await told()).toEqual([]);
      await at(120, broken).reconcilePaymentsJob.run(context());
      expect(await told()).toEqual([[PAYMENTS, 'open', 5, 'INTERNAL', []]]);
      // it still fails: the same record, not a second one
      await at(125, broken).reconcilePaymentsJob.run(context());
      await at(150, broken).reconcilePaymentsJob.run(context());
      expect(await told()).toEqual([[PAYMENTS, 'open', 6, 'INTERNAL', []]]);
      // it works again
      expect((await at(155).reconcilePaymentsJob.run(context())).outcome).toBe('succeeded');
      expect(await told()).toEqual([[PAYMENTS, 'resolved', 6, 'INTERNAL', []]]);
      // and one later failure is one failure, not an alert
      await at(185, broken).reconcilePaymentsJob.run(context());
      expect(await told()).toEqual([[PAYMENTS, 'resolved', 6, 'INTERNAL', []]]);
    });

    test('an outage of minutes counts once, and a run that works in between starts the count again', async () => {
      const broken = failingOn('FROM commerce.provider_call_intents');
      for (let minutes = 0; minutes < 30; minutes += 5) {
        await at(minutes, broken).reconcilePaymentsJob.run(context());
      }
      for (const minutes of [30, 60, 90]) {
        await at(minutes, broken).reconcilePaymentsJob.run(context());
      }
      expect(await told()).toEqual([]);
      await at(95).reconcilePaymentsJob.run(context());
      for (const minutes of [120, 150, 180, 210]) {
        await at(minutes, broken).reconcilePaymentsJob.run(context());
      }
      expect(await told()).toEqual([]);
      await at(240, broken).reconcilePaymentsJob.run(context());
      expect(await told()).toEqual([[PAYMENTS, 'open', 5, 'INTERNAL', []]]);
    });

    test('the provider job: it breaks, or the queue does not take it; both are the same check', async () => {
      const failed = new Error('the job took too long');
      await at(0).paymentsRunner.onExhausted(providerJob, failed);
      await at(30).paymentsRunner.onExhausted(providerJob, failed);
      const trigger = (minutes: number) =>
        at(minutes)
          .reconcileProviderFactsTrigger(() => Promise.reject(new Error('queue down')))
          .run(context());
      await trigger(60);
      await trigger(90);
      expect(await told()).toEqual([]);
      await trigger(120);
      expect(await told()).toEqual([[REPORTS, 'open', 5, 'INTERNAL', []]]);
      // the queue takes the job again: that alone does not show that the check works
      await at(125)
        .reconcileProviderFactsTrigger(() => Promise.resolve())
        .run(context());
      expect(await told()).toEqual([[REPORTS, 'open', 5, 'INTERNAL', []]]);
      await at(126).paymentsRunner.process(providerJob);
      expect(await told()).toEqual([[REPORTS, 'resolved', 5, 'INTERNAL', []]]);
    });

    test('the provider answers nothing, over and over: one record; the reports are still handled', async () => {
      const silent: Counts = { failed: 1, fee_read_failed: 1 };
      for (const minutes of [0, 30, 60, 90]) await providerRun(minutes, {}, silent);
      // a run with nothing to ask neither counts nor starts the count again
      await providerRun(100, {});
      expect(await told()).toEqual([]);
      await providerRun(120, { read_read_failed: 1 }, silent);
      expect(await told()).toEqual([[ANSWERS, 'open', 5, 'PROVIDER_NOT_ANSWERING', []]]);
      await providerRun(125, {}, { created: 1 });
      expect(await told()).toEqual([[ANSWERS, 'resolved', 5, 'PROVIDER_NOT_ANSWERING', []]]);
    });

    test('a report nobody could be told of counts; one that a person has does not', async () => {
      for (const minutes of [0, 30, 60, 90, 120, 150]) {
        await providerRun(minutes, { fact_failed: 1, fact_awaiting_sweep_failed: 1 });
      }
      expect(await told()).toEqual([]);
      for (const minutes of [180, 210, 240, 270, 300]) {
        await providerRun(minutes, { fact_failed: 1, fact_handoff_failed: 1 });
      }
      expect(await told()).toEqual([[REPORTS, 'open', 5, 'CHECK_STEP_FAILED', []]]);
    });

    test('FIX-COM-005 box 4: a list of payouts that never ends keeps nobody from being told of the rest', async () => {
      composedWith.comparing = false;
      try {
        for (const minutes of [0, 30, 60, 90, 120]) {
          void providerRun(minutes, { fact_handoff_failed: 1 });
          await vi.waitFor(async () => {
            const [row] = await ta().rows<{ failures: number }>(
              "SELECT failures FROM commerce.check_failures WHERE check_name = 'PROVIDER_REPORTS'",
            );
            expect(Number(row?.failures)).toBe(minutes / 30 + 1);
          });
        }
      } finally {
        composedWith.comparing = true;
        composedWith.reported = undefined;
        composedWith.created = undefined;
      }
      expect(await told()).toEqual([[REPORTS, 'open', 5, 'CHECK_STEP_FAILED', []]]);
    });

    test('G-COM-006-1: a card hold not shown for days, or a look that breaks: one record, closed when all were shown', async () => {
      const HOLDS = 'commerce-check-card-holds';
      const runs = (outcomes: Counts) => ({ examined: 1, outcomes, interrupted: false });
      const silent = runs({ hold_not_shown: 1, holds_not_shown: 1 });
      try {
        composedWith.watched = silent;
        for (const minutes of [0, 30, 60, 90]) await providerRun(minutes, {});
        expect(await told()).toEqual([]);
        await providerRun(120, {});
        expect(await told()).toEqual([[HOLDS, 'open', 5, 'CARD_HOLDS_NOT_SHOWN', []]]);
        composedWith.watched = runs({ hold_held: 1 });
        await providerRun(125, {});
        expect(await told()).toEqual([[HOLDS, 'resolved', 5, 'CARD_HOLDS_NOT_SHOWN', []]]);
        composedWith.watched = new Error('the look is broken');
        for (const minutes of [150, 180, 210, 240, 270]) await providerRun(minutes, {});
        expect(await told()).toContainEqual([HOLDS, 'open', 5, 'INTERNAL', []]);
      } finally {
        composedWith.watched = undefined;
      }
    });

    /** One run of the payment check whose payout half answers this. */
    const payoutRun = async (minutes: number, outcomes: Counts, walkedClean: boolean) => {
      composedWith.evaluated = { examined: 1, outcomes, interrupted: false, walkedClean };
      try {
        return await at(minutes).reconcilePaymentsJob.run(context());
      } finally {
        composedWith.evaluated = undefined;
      }
    };

    test('G-COM-005-55: a second company whose payouts are not compared shows beside the first, and each record closes alone', async () => {
      const LISTS = 'commerce-check-payout-lists';
      const [first, second] = [randomUUID(), randomUUID()].sort() as [string, string];
      const OTHER = 'commerce-refused-reports';
      const runs = async (minutes: number, run: unknown) => {
        composedWith.compared = run;
        try {
          await providerRun(minutes, {});
        } finally {
          composedWith.compared = undefined;
        }
        const { rows } = await db().transaction((tx) => listJobFailurePage(tx, {}));
        return rows
          .filter((row) => row.jobType === LISTS)
          .map((row) => [row.jobId, row.status, row.withheld])
          .sort();
      };
      const listed = (recordIds: readonly string[], more = false) => ({
        examined: 1,
        outcomes: recordIds.length === 0 ? {} : { payouts_not_compared: recordIds.length },
        interrupted: false,
        recordIds,
        more,
      });
      const compared = (minutes: number, ...recordIds: readonly string[]) =>
        runs(minutes, listed(recordIds));
      const ofType = (type: string) =>
        ta().rows<{ id: string; status: string; code: string; since: Date }>(
          `SELECT job_id AS id, status, last_error_code AS code, first_failed_at AS since
             FROM platform.job_failures WHERE job_type = $1 ORDER BY job_id`,
          [type],
        );
      // what was opened before: the one record for all companies
      await db().transaction((tx) =>
        recordJobFailure(tx, {
          jobType: LISTS,
          jobId: CHECK_ALERT_JOB_ID,
          entityType: null,
          entityId: null,
          code: 'PAYOUTS_NOT_COMPARED',
          attemptCount: 5,
          failedAt: new Date(START),
          correlationId: randomUUID(),
        }),
      );
      // and a record of another kind, which is none of this check's business
      await db().transaction((tx) =>
        recordJobFailure(tx, {
          jobType: OTHER,
          jobId: first,
          entityType: null,
          entityId: null,
          code: 'PAYMENT_REPORTS_REFUSED',
          attemptCount: 1,
          failedAt: new Date(START),
          correlationId: randomUUID(),
        }),
      );
      for (const minutes of [0, 30, 60, 90]) await compared(minutes, first);
      const before = [CHECK_ALERT_JOB_ID, 'resolved', []];
      expect(await compared(120, first)).toEqual([before, [first, 'open', []]]);
      // not within half an hour of the last counted one; then it shows, and the first is still there
      expect(await compared(125, first, second)).toHaveLength(2);
      expect(await compared(150, first, second)).toEqual([
        before,
        [first, 'open', []],
        [second, 'open', []],
      ]);
      const since = (await ofType(LISTS)).filter(({ id }) => id !== CHECK_ALERT_JOB_ID);
      // a run that breaks off says nothing about them: the record of the check opens, and theirs stay as they are
      expect(await runs(180, new Error('the run broke off'))).toEqual([
        [CHECK_ALERT_JOB_ID, 'open', []],
        [first, 'open', []],
        [second, 'open', []],
      ]);
      expect((await ofType(LISTS))[0]).toMatchObject({ id: CHECK_ALERT_JOB_ID, code: 'INTERNAL' });
      // the next one that names them closes it, and each has failed since when it first did
      expect(await compared(210, first, second)).toEqual([
        before,
        [first, 'open', []],
        [second, 'open', []],
      ]);
      expect((await ofType(LISTS)).filter(({ id }) => id !== CHECK_ALERT_JOB_ID)).toEqual(since);
      // more than have a record of their own: the record of the check says so, for as long as it is so
      await runs(240, listed([first, second], true));
      expect((await ofType(LISTS)).map(({ status, code }) => [status, code])).toEqual([
        ['open', 'MORE_PAYOUTS_NOT_COMPARED'],
        ['open', 'PAYOUTS_NOT_COMPARED'],
        ['open', 'PAYOUTS_NOT_COMPARED'],
      ]);
      // the first was read: only its record closes
      expect(await compared(270, second)).toEqual([
        before,
        [first, 'resolved', []],
        [second, 'open', []],
      ]);
      expect(await compared(275)).toEqual([
        before,
        [first, 'resolved', []],
        [second, 'resolved', []],
      ]);
      expect(await ofType(OTHER)).toMatchObject([{ id: first, status: 'open' }]);
    });

    test('a payout nobody could be told of counts, and a good page of other payouts neither ends the count nor closes the record', async () => {
      const lost: Counts = { evaluation_failed: 1, evaluation_handoff_failed: 1 };
      for (const minutes of [0, 30, 60, 90]) {
        await payoutRun(minutes, lost, false);
        await payoutRun(minutes + 5, {}, false);
      }
      expect(await told()).toEqual([]);
      await payoutRun(120, lost, false);
      const open = [[PAYMENTS, 'open', 5, 'CHECK_STEP_FAILED', []]];
      expect(await told()).toEqual(open);
      await payoutRun(125, {}, false);
      expect(await told()).toEqual(open);
      await payoutRun(130, {}, true);
      expect(await told()).toEqual([[PAYMENTS, 'resolved', 5, 'CHECK_STEP_FAILED', []]]);
    });

    test('a check that its time bound ends every time is told of; one the worker stops is not', async () => {
      const stopped = AbortSignal.abort();
      const running = new AbortController().signal;
      for (const minutes of [0, 30, 60, 90, 120, 150]) {
        const run = await at(minutes).reconcilePaymentsJob.run(context(stopped, true));
        expect(run.outcome).toBe('interrupted');
        await providerRun(minutes, {}, {}, stopped);
      }
      expect(await told()).toEqual([]);
      for (const minutes of [180, 210, 240, 270, 300]) {
        expect(await told()).toEqual([]);
        const run = await at(minutes).reconcilePaymentsJob.run(context(running, true));
        expect(run.outcome).toBe('interrupted');
        await providerRun(minutes, {}, {}, running);
      }
      const all = await told();
      expect(all).toHaveLength(2);
      expect(all).toEqual(
        expect.arrayContaining([
          [PAYMENTS, 'open', 5, 'CHECK_OUT_OF_TIME', []],
          [REPORTS, 'open', 5, 'CHECK_OUT_OF_TIME', []],
        ]),
      );
    });

    test('a record that cannot be written changes nothing about the run, and the next one writes it', async () => {
      const broken = failingOn('FROM commerce.provider_call_intents');
      for (const minutes of [0, 30, 60, 90]) {
        await at(minutes, broken).reconcilePaymentsJob.run(context());
      }
      sink.clear();
      // the check fails and its count cannot be written either
      const worse = failingOn('commerce.');
      expect((await at(120, worse).reconcilePaymentsJob.run(context())).outcome).toBe('failed');
      expect(
        sink.records.some((r) => r.message === 'commerce check: how it ended could not be noted'),
      ).toBe(true);
      // the list cannot be written: the count of this failure is not kept without its record
      const noList = failingOn('platform.job_failures');
      composedWith.reconciled = { examined: 1, outcomes: { failed: 1 }, interrupted: false };
      try {
        expect((await at(125, noList).reconcilePaymentsJob.run(context())).outcome).toBe('partial');
      } finally {
        composedWith.reconciled = undefined;
      }
      expect(await told()).toEqual([]);
      await at(130, broken).reconcilePaymentsJob.run(context());
      expect(await told()).toEqual([[PAYMENTS, 'open', 5, 'INTERNAL', []]]);
    });
  });

  test('G-COM-004-3: the payout evaluation asks Trust & Risk itself for the open claims of a work order', async () => {
    const [claimed, unclaimed] = [randomUUID(), randomUUID()];
    await ta().rows(
      "INSERT INTO risk.claims (work_order_id, service_request_id, opened_by_actor_type, opened_by_actor_id, operation_id) VALUES ($1, $2, 'user', $3, $4)",
      [claimed, randomUUID(), randomUUID(), randomUUID()],
    );
    createCommerceWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      payoutEvaluation: {
        decisionDatabase: db(),
        declared: createDeclaredPolicies([...COMMERCE_POLICY_DEFINITIONS]),
        serviceVersion: 'test',
      },
    });
    const { workOrderClaims } = composedWith.commerce.at(-1) as CommerceDeps;
    expect(await workOrderClaims?.openClaimState(claimed)).toBe('OPEN');
    expect(await workOrderClaims?.openClaimState(unclaimed)).toBe('NONE');
  });

  test('Part 3 (P3-D11): the trigger adds one payments job per slot; a failing queue is a failed run', async () => {
    const added: [string, string][] = [];
    const at = new Date('2026-12-01T10:02:30.000Z');
    const trigger = createCommerceWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      clock: () => at,
    }).reconcileProviderFactsTrigger(async (name, jobId) => {
      await Promise.resolve();
      added.push([name, jobId]);
    });
    expect(trigger).toMatchObject({
      name: 'commerce-reconcile-provider-facts',
      intervalMs: 5 * 60 * 1000,
    });
    const context = {
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: trigger.runBoundMs,
      boundReached: () => false,
    };
    expect(await trigger.run(context)).toEqual({ outcome: 'succeeded', summary: { enqueued: 1 } });
    expect(added).toEqual([
      [
        'commerce.reconcile-provider-facts',
        `commerce.reconcile-provider-facts.${String(Date.parse('2026-12-01T10:00:00.000Z'))}`,
      ],
    ]);
    // the same slot, the same id: the queue adds nothing for a repeated trigger
    expect(reconcileProviderFactsJobId(new Date('2026-12-01T10:04:59.999Z'))).toBe(added[0]?.[1]);
    expect(reconcileProviderFactsJobId(new Date('2026-12-01T10:05:00.000Z'))).not.toBe(
      added[0]?.[1],
    );
    expect(added[0]?.[1]).not.toContain(':');
    const failing = worker().reconcileProviderFactsTrigger(() =>
      Promise.reject(new Error('queue down')),
    );
    expect(await failing.run(context)).toEqual({
      outcome: 'failed',
      summary: { enqueued: 0, error_code: 'INTERNAL' },
    });
  });

  test('Part 3 (P3-D11): the payments runner runs the sweep with no provider and refuses another job', async () => {
    sink.clear();
    const runner = worker().paymentsRunner;
    await runner.process({
      id: 'x',
      name: RECONCILE_PROVIDER_FACTS_JOB,
      data: {},
      attempt: 1,
      final: true,
    });
    expect(
      sink.records.find((r) => r.message === 'commerce reconcile-provider-facts run'),
    ).toMatchObject({ facts: 0, intents: 0, provider_composed: false, interrupted: false });
    // G-COM-002-6: the same job then runs the payout creation sweep; with no provider it reads nothing
    expect(
      sink.records.find((r) => r.message === 'commerce create-capture-payouts run'),
    ).toMatchObject({ captures: 0, provider_composed: false, interrupted: false });
    await expect(
      runner.process({ id: 'y', name: 'other', data: {}, attempt: 1, final: true }),
    ).rejects.toThrow(TypeError);
    // review m-5: the worker closing stops the sweep (here before it begins)
    const stopping = new AbortController();
    stopping.abort();
    sink.clear();
    await createCommerceWorker({
      database: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
      signal: stopping.signal,
    }).paymentsRunner.process({
      id: 'z',
      name: RECONCILE_PROVIDER_FACTS_JOB,
      data: {},
      attempt: 1,
      final: true,
    });
    expect(
      sink.records.find((r) => r.message === 'commerce reconcile-provider-facts run'),
    ).toMatchObject({ facts: 0, interrupted: true });
    await runner.onExhausted(
      { id: 'y', name: 'other', data: {}, attempt: 1, final: true },
      new TypeError('x'),
    );
    expect(
      sink.records.find(
        (r) => r.message === 'commerce payments job failed; the next slot runs again',
      ),
    ).toMatchObject({ job_name: 'other', error_code: 'INTERNAL' });
  });

  test('Part 3 (P3-D11): through Redis, two triggers in one slot give one payments job and one sweep', async () => {
    const redisUrl = process.env.REDIS_URL;
    if (redisUrl === undefined || redisUrl === '') throw new Error('REDIS_URL must be set');
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl) },
      logger,
    });
    const harness = createTestQueueHarness({
      connection,
      environment: 'development',
      logger,
      run: `com004p3-${randomUUID().slice(0, 8)}`,
    });
    try {
      sink.clear();
      const queue = harness.createQueue(PAYMENTS_QUEUE, {
        connection: connection.client,
        prefix: harness.prefix,
      });
      const composed = worker();
      const trigger = composed.reconcileProviderFactsTrigger(async (name, jobId) => {
        await queue.add(name, {}, { jobId });
      });
      const context = {
        signal: new AbortController().signal,
        correlationId: randomUUID(),
        runBoundMs: trigger.runBoundMs,
        boundReached: () => false,
      };
      await trigger.run(context);
      await trigger.run(context);
      expect(await harness.counts(PAYMENTS_QUEUE)).toMatchObject({ waiting: 1 });
      const controller = new AbortController();
      const runner = createEventJobWorker({
        connection,
        environment: 'development',
        logger,
        settings: PAYMENTS_RUNNER_SETTINGS,
        queue: PAYMENTS_QUEUE,
        prefix: harness.prefix,
        process: (job) => composed.paymentsRunner.process(job),
        onExhausted: (job, error) => composed.paymentsRunner.onExhausted(job, error),
      });
      const running = runner.run(controller.signal);
      const ran = () =>
        sink.records.filter((r) => r.message === 'commerce reconcile-provider-facts run');
      const deadline = Date.now() + 10_000;
      while (ran().length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      controller.abort();
      await running;
      expect(ran()).toHaveLength(1);
      expect(await harness.counts(PAYMENTS_QUEUE)).toMatchObject({ waiting: 0, completed: 1 });
      await queue.close();
    } finally {
      await harness.close();
      await connection.close();
    }
  });
});
