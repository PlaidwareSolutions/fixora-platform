import { randomUUID } from 'node:crypto';

import { basisPoints } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import type { PayoutState } from '../../domain/value-objects/vocabulary.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  appRejection,
  createCapturedPayment,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { payoutRepository } from '../../infrastructure/repositories/payout-repository.js';
import {
  TEST_FEE_BPS,
  type World,
  composeFor,
  newWorld,
  usd,
} from '../commands/application.test-support.js';
import type { TechnicianCompletedWork } from '../ports/ports.js';

/** Masks UUIDs so a word check over a JSON body never matches random hex ("fee" is valid hex). */
const withoutIds = (json: string): string =>
  json.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>');

/**
 * FIX-TECH-013 (`GetTechnicianEarnings`, plan D-2 to D-8; section 3) on a real PostgreSQL. No
 * command creates a payout yet (G-COM-002-6), so payouts are seeded through Commerce's repositories
 * and walked along the section 5 machine to each state. The technician's completed work is the
 * port's answer (Supply and Service Execution in `fixora-api`), stubbed here per user and company.
 * Every amount is a test value; none is ever answered.
 */
const PATH: Record<PayoutState, readonly PayoutState[]> = {
  NOT_ELIGIBLE: [],
  ELIGIBLE: ['ELIGIBLE'],
  HOLD: ['ELIGIBLE', 'HOLD'],
  RELEASE_PENDING: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING'],
  RELEASED: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING', 'RELEASED'],
  PAID: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING', 'RELEASED', 'PAID'],
  FAILED: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING', 'FAILED'],
};

describe('FIX-TECH-013: GetTechnicianEarnings', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  /** userId -> contractorId -> the caller's completed work (absent: no ACTIVE row there). */
  let work: Map<string, Map<string, TechnicianCompletedWork[]>>;
  let asked: { userId: string; contractorId: string; limit: number }[];
  let failWork: boolean;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    work = new Map();
    asked = [];
    failWork = false;
    app = composeFor(handle.db(), world, undefined, {
      technicianWork: {
        completedWorkOf: (userId, contractorId, limit) => {
          asked.push({ userId, contractorId, limit });
          if (failWork) return Promise.reject(new Error('supply down'));
          const rows = work.get(userId)?.get(contractorId);
          return Promise.resolve(rows === undefined ? null : rows.slice(0, limit));
        },
      },
    });
  });

  const completed = (userId: string, contractorId: string, ...jobs: TechnicianCompletedWork[]) => {
    const byCompany = work.get(userId) ?? new Map<string, TechnicianCompletedWork[]>();
    byCompany.set(contractorId, [...(byCompany.get(contractorId) ?? []), ...jobs]);
    work.set(userId, byCompany);
  };
  const job = (minutesAgo: number): TechnicianCompletedWork => ({
    workOrderId: randomUUID(),
    completedAt: new Date(world.now.getTime() - minutesAgo * 60_000),
  });

  /**
   * One captured payment of the work order paid to `payee` and, per state, a capture with its fee
   * split, its processing fee and a payout walked along the machine to that state.
   */
  async function seedPayout(
    workOrderId: string,
    payee: string,
    ...states: PayoutState[]
  ): Promise<void> {
    await inTx(async (tx) => {
      const amount = usd(10_000n);
      const first = await createCapturedPayment(tx, amount, {
        workOrderId,
        payeeOrganizationId: payee,
      });
      const { payment, authorization } = first;
      let version = payment.version;
      for (const [index, state] of states.entries()) {
        let capture = first.capture;
        if (index > 0) {
          const again = await paymentRepository.recordCapture(tx, payment.id, version, {
            amount,
            capturedAt: world.now,
          });
          capture = again.capture;
          version = again.rootVersion;
        }
        const { split, rootVersion } = await paymentRepository.recordFeeSplit(
          tx,
          payment.id,
          version,
          {
            paymentCaptureId: capture.id,
            paymentAuthorizationId: authorization.id,
            scopeVersionId: authorization.scopeVersionId,
            basis: authorization.amount,
            rate: basisPoints(TEST_FEE_BPS),
            policyName: 'commerce.platform-fee',
            policyVersion: 1,
            computedAt: world.now,
          },
        );
        const fee = await paymentRepository.recordProcessingFee(tx, payment.id, rootVersion, {
          paymentCaptureId: capture.id,
          amount: usd(300n),
          recordedAt: world.now,
        });
        version = fee.rootVersion;
        let payout = await payoutRepository.createPayout(tx, {
          payeeAmountId: split.payeeAmount.id,
          processingFeeId: fee.processingFee.id,
          paymentId: payment.id,
          paymentCaptureId: capture.id,
          payeeOrganizationId: payee,
          payeeShare: split.payeeAmount.amount,
          processingFee: fee.processingFee.amount,
          provider: payment.provider,
        });
        for (const next of PATH[state]) {
          payout = await payoutRepository.savePayout(
            tx,
            testChange({
              id: payout.id,
              version: payout.version,
              from: payout.state,
              state: next,
              ...(next === 'RELEASED' ? { providerPayoutReference: `po_${randomUUID()}` } : {}),
            }),
          );
        }
      }
    });
  }

  test('every payout state of my completed jobs, as Commerce records it; none recorded is an empty list', async () => {
    const me = randomUUID();
    const company = randomUUID();
    const states = Object.keys(PATH) as PayoutState[];
    const jobs = states.map((_, index) => job(index + 1));
    const bare = job(100);
    completed(me, company, ...jobs, bare);
    for (const [index, state] of states.entries()) {
      await seedPayout(jobs[index]?.workOrderId ?? '', company, state);
    }
    const answer = await app.queries.getTechnicianEarnings({ userId: me }, company);
    expect(answer.contractor_id).toBe(company);
    expect(answer.as_of).toBe(world.now.toISOString());
    expect(answer.has_more).toBe(false);
    expect(answer.jobs.map((j) => j.work_order_id)).toEqual([
      ...jobs.map((j) => j.workOrderId),
      bare.workOrderId,
    ]);
    expect(answer.jobs.map((j) => j.payouts.map((p) => p.status))).toEqual([
      ...states.map((s) => [s]),
      [],
    ]);
    expect(answer.jobs[0]?.completed_at).toBe(jobs[0]?.completedAt.toISOString());
    // the port is asked for the caller in the path's company, one more than the page
    expect(asked).toEqual([{ userId: me, contractorId: company, limit: 51 }]);
  });

  test('D-2: status only; no amount, fee, share, currency, payment, payout id or reference at any level', async () => {
    const me = randomUUID();
    const company = randomUUID();
    const mine = job(5);
    completed(me, company, mine);
    await seedPayout(mine.workOrderId, company, 'RELEASED', 'HOLD');
    const answer = await app.queries.getTechnicianEarnings({ userId: me }, company);
    expect(Object.keys(answer).sort()).toEqual(['as_of', 'contractor_id', 'has_more', 'jobs']);
    expect(Object.keys(answer.jobs[0] ?? {}).sort()).toEqual([
      'completed_at',
      'payouts',
      'work_order_id',
    ]);
    // two payouts on one job (created in one transaction, so their order is by id), each exactly
    // its status and time
    expect(answer.jobs[0]?.payouts.map((p) => p.status).sort()).toEqual(['HOLD', 'RELEASED']);
    for (const payout of answer.jobs[0]?.payouts ?? []) {
      expect(Object.keys(payout).sort()).toEqual(['status', 'status_changed_at']);
    }
    expect(withoutIds(JSON.stringify(answer))).not.toMatch(
      /amount|minor|USD|fee|share|po_|payment|payee/i,
    );
  });

  test("another company's payout on my work order is never listed; another technician's job is never mine", async () => {
    const me = randomUUID();
    const colleague = randomUUID();
    const company = randomUUID();
    const otherCompany = randomUUID();
    const mine = job(5);
    const theirs = job(6);
    completed(me, company, mine);
    completed(colleague, company, theirs);
    // a payout of the same work order to another company (a reassignment), and the colleague's payout
    await seedPayout(mine.workOrderId, otherCompany, 'PAID');
    await seedPayout(theirs.workOrderId, company, 'PAID');
    const answer = await app.queries.getTechnicianEarnings({ userId: me }, company);
    expect(answer.jobs).toEqual([
      {
        work_order_id: mine.workOrderId,
        completed_at: mine.completedAt.toISOString(),
        payouts: [],
      },
    ]);
    // reading the other company as me: I hold no active row there, so I am refused
    expect(
      (await appRejection(app.queries.getTechnicianEarnings({ userId: me }, otherCompany))).code,
    ).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
  });

  test('no ACTIVE technician row of mine in the company: the non-participant refusal, never an empty list', async () => {
    const error = await appRejection(
      app.queries.getTechnicianEarnings({ userId: randomUUID() }, randomUUID()),
    );
    expect(error.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
  });

  test('a failed or absent port is unavailable, never "no jobs" (ADR-0011 S6)', async () => {
    failWork = true;
    expect(
      (
        await appRejection(
          app.queries.getTechnicianEarnings({ userId: randomUUID() }, randomUUID()),
        )
      ).code,
    ).toBe('COMMERCE_PORT_UNAVAILABLE');
    const bare = composeFor(handle.db(), world, undefined);
    expect(
      (
        await appRejection(
          bare.queries.getTechnicianEarnings({ userId: randomUUID() }, randomUUID()),
        )
      ).code,
    ).toBe('COMMERCE_PORT_UNAVAILABLE');
  });

  test('the newest 50 jobs, and has_more when there are older ones', async () => {
    const me = randomUUID();
    const company = randomUUID();
    const many = Array.from({ length: 52 }, (_, index) => job(index));
    completed(me, company, ...many);
    const answer = await app.queries.getTechnicianEarnings({ userId: me }, company);
    expect(answer.jobs).toHaveLength(50);
    expect(answer.has_more).toBe(true);
    expect(answer.jobs.at(-1)?.work_order_id).toBe(many[49]?.workOrderId);
  });

  test('a path id that is not a uuid is refused before any read', async () => {
    const error = await appRejection(
      app.queries.getTechnicianEarnings({ userId: randomUUID() }, 'not-a-uuid'),
    );
    expect(error.code).toBe('COMMERCE_REQUEST_INVALID');
    expect(asked).toEqual([]);
  });
});
