import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { attributionRepository } from '../../infrastructure/repositories/attribution-repository.js';
import { campaignRepository } from '../../infrastructure/repositories/campaign-repository.js';
import { erasureRepository } from '../../infrastructure/repositories/erasure-repository.js';
import { lifecycleRepository } from '../../infrastructure/repositories/lifecycle-repository.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  appRejection,
  refusal,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  PERMIT,
  type Staff,
  TEST_FRESHNESS,
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelope,
  job,
  newStaff,
  running,
  withContext,
} from '../commands/application.test-support.js';
import { ERASURE_CONSUMERS } from '../events/consumers.js';
import { ERASURE_HARD_DELETE_ACTOR } from './erasure-pass.js';

const APPLIED = { outcome: 'applied', result: 'applied' };
const SKIPPED = { outcome: 'applied', result: 'skipped' };
const PAST = '2026-01-01T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';

/**
 * FIX-GROW-004 Part A plan D-7, D-8 (ADR-0017; FD-14 statements 2 and 3) on a real PostgreSQL: the
 * Growth tombstone follows the account's intent and Trust & Risk's answer; on `USER_DELETION_DUE`
 * the person's pending recipients are suppressed at once; the pass deletes the person's recipients,
 * attributions and lifecycle state only for a CLEARED tombstone past its window, and the database
 * refuses those deletes otherwise; the staff columns of the campaign are kept.
 */
describe('FIX-GROW-004: the Growth erasure participant', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let w: WorkerHarness;
  let people: Staff;
  beforeEach(() => {
    w = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    people = newStaff(w.scripted);
  });

  // as the runbook runs it: inside a unit of work with a correlation id (the audit rows need one)
  const pass = () => withContext(() => w.worker.runErasureHardDeletePass({ batchSize: 50 }));
  const consumer = (name: string) => consumerNamed(w.worker.erasureConsumers, name);
  const deletionDue = (userId: string) =>
    envelope(CONSUMED_EVENT_TYPES.USER_DELETION_DUE, {
      user_id: userId,
      effective_at: '2026-12-01T12:00:00.000Z',
    });
  const erasureRequested = (userId: string, intentId: string, generation = 1) =>
    envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
      intent_id: intentId,
      generation,
      user_id: userId,
      requested_at: '2026-12-01T12:00:00.000Z',
    });
  const cleared = (intentId: string, windowEndsAt = PAST, generation = 1) =>
    envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED, {
      intent_id: intentId,
      generation,
      source_domain: 'customer-identity',
      decided_at: '2026-12-01T12:00:00.000Z',
      window_ends_at: windowEndsAt,
    });
  const vetoed = (intentId: string, generation = 1) =>
    envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, {
      intent_id: intentId,
      generation,
      source_domain: 'customer-identity',
      decided_at: '2026-12-01T12:00:00.000Z',
    });

  /** A person with a CANDIDATE, a SEND_REQUESTED with an attribution, and a lifecycle state. */
  async function personWithRecords() {
    const userId = randomUUID();
    const run = await running(w.app, inTx, people);
    const other = await running(w.app, inTx, people);
    const propertyId = randomUUID();
    w.scripted.reachable(userId, propertyId);
    const make = (runId: string) =>
      inTx((tx) =>
        recipientRepository.createRecipient(tx, {
          campaignRunId: runId,
          recipientUserId: userId,
          propertyId,
        }),
      );
    const candidate = (await make(run.runId)).recipient.id;
    const requested = (await make(other.runId)).recipient.id;
    w.scripted.frequency = PERMIT;
    const input = () => ({ actor: job, recipientId: requested, operationId: randomUUID() });
    await inTx((tx) => w.app.commands.evaluateRecipient(tx, input()));
    await inTx((tx) => w.app.commands.requestCampaignSend(tx, input()));
    await inTx((tx) =>
      attributionRepository.recordAttribution(tx, {
        campaignRecipientId: requested,
        sourceEventId: randomUUID(),
        sourceEventType: 'JOB_COMPLETED',
        occurredAt: new Date(),
      }),
    );
    await inTx((tx) =>
      lifecycleRepository.createLifecycleState(tx, { userId, state: 'REGISTERED' }),
    );
    return { userId, candidate, requested, campaignId: run.campaignId };
  }

  const counts = (userId: string) =>
    inTx(async (tx) => {
      const one = async (sql: string) =>
        Number((await tx.query<{ n: string }>(sql, [userId])).rows[0]?.n ?? 'NaN');
      return {
        recipients: await one(
          'SELECT count(*)::text AS n FROM growth.campaign_recipients WHERE recipient_user_id = $1',
        ),
        attributions: await one(
          `SELECT count(*)::text AS n FROM growth.attributions a JOIN growth.campaign_recipients r
             ON r.id = a.campaign_recipient_id WHERE r.recipient_user_id = $1`,
        ),
        lifecycle: await one(
          'SELECT count(*)::text AS n FROM growth.lifecycle_states WHERE user_id = $1',
        ),
      };
    });
  const state = async (id: string) => (await w.app.queries.getRecipientStatus(id)).state;

  test('D-7: the full run: deletion due suppresses at once; the cleared pass erases the person; the staff columns stay', async () => {
    const p = await personWithRecords();
    const decisionsBefore = await inTx((tx) =>
      campaignRepository.loadCampaignDecisions(tx, p.campaignId),
    );
    // before any tombstone the database refuses the delete by name
    expect(
      (
        await refusal(
          inTx((tx) =>
            tx.query('DELETE FROM growth.campaign_recipients WHERE id = $1', [p.candidate]),
          ),
        )
      ).constraint,
    ).toBe('campaign_recipients_no_delete');

    expect(
      await deliver(handle.db(), consumer(ERASURE_CONSUMERS.deletionDue), deletionDue(p.userId)),
    ).toEqual(APPLIED);
    const status = await w.app.queries.getRecipientStatus(p.candidate);
    expect(status).toMatchObject({ state: 'SUPPRESSED', reason_code: 'ERASURE_REQUESTED' });
    expect(await state(p.requested)).toBe('SEND_REQUESTED');
    // a redelivered or second deletion-due writes nothing
    expect(
      await deliver(handle.db(), consumer(ERASURE_CONSUMERS.deletionDue), deletionDue(p.userId)),
    ).toEqual(SKIPPED);

    const intentId = randomUUID();
    expect(
      await deliver(
        handle.db(),
        consumer(ERASURE_CONSUMERS.erasureRequested),
        erasureRequested(p.userId, intentId),
      ),
    ).toEqual(APPLIED);
    // REQUESTED, not cleared: the pass erases nothing and the guard still refuses
    expect(await pass()).toMatchObject({
      erased: 0,
    });
    expect(await counts(p.userId)).toEqual({ recipients: 2, attributions: 1, lifecycle: 1 });

    expect(
      await deliver(handle.db(), consumer(ERASURE_CONSUMERS.cleared), cleared(intentId)),
    ).toEqual(APPLIED);
    const result = await pass();
    expect(result.erased).toBeGreaterThanOrEqual(1);
    expect(await counts(p.userId)).toEqual({ recipients: 0, attributions: 0, lifecycle: 0 });
    const intent = await inTx((tx) => erasureRepository.findIntentByAccountIntent(tx, intentId));
    expect(intent?.phase).toBe('DELETED');
    // D-8: the staff evidence of the campaign is untouched
    expect(await inTx((tx) => campaignRepository.loadCampaignDecisions(tx, p.campaignId))).toEqual(
      decisionsBefore,
    );
    const audit = await readAuditEvents(handle.db(), {
      actorId: systemActorId(ERASURE_HARD_DELETE_ACTOR, SYSTEM_ACTORS),
    });
    const row = audit.find((a) => a.resource_id === intent?.id);
    expect(row?.action).toBe('growth.erasure.deleted');
    expect(JSON.stringify(row)).not.toContain(p.userId);
    // a cleared decision redelivered after the deletion is skipped
    expect(
      await deliver(handle.db(), consumer(ERASURE_CONSUMERS.cleared), cleared(intentId)),
    ).toEqual(SKIPPED);
  });

  test('a window not yet passed erases nothing; a veto wins and keeps every row', async () => {
    const waiting = await personWithRecords();
    const waitingIntent = randomUUID();
    await deliver(
      handle.db(),
      consumer(ERASURE_CONSUMERS.erasureRequested),
      erasureRequested(waiting.userId, waitingIntent),
    );
    await deliver(handle.db(), consumer(ERASURE_CONSUMERS.cleared), cleared(waitingIntent, FUTURE));
    await pass();
    expect(await counts(waiting.userId)).toEqual({ recipients: 2, attributions: 1, lifecycle: 1 });
    expect(
      (
        await refusal(
          inTx((tx) =>
            tx.query('DELETE FROM growth.lifecycle_states WHERE user_id = $1', [waiting.userId]),
          ),
        )
      ).constraint,
    ).toBe('lifecycle_states_no_delete');

    const kept = await personWithRecords();
    const keptIntent = randomUUID();
    // ACCOUNT_ERASURE_REQUESTED arriving first opens the tombstone and suppresses too
    expect(
      await deliver(
        handle.db(),
        consumer(ERASURE_CONSUMERS.erasureRequested),
        erasureRequested(kept.userId, keptIntent),
      ),
    ).toEqual(APPLIED);
    expect(await state(kept.candidate)).toBe('SUPPRESSED');
    expect(
      await deliver(handle.db(), consumer(ERASURE_CONSUMERS.vetoed), vetoed(keptIntent)),
    ).toEqual(APPLIED);
    // a clearance after the veto is skipped (ADR-0017: the veto wins)
    expect(
      await deliver(handle.db(), consumer(ERASURE_CONSUMERS.cleared), cleared(keptIntent)),
    ).toEqual(SKIPPED);
    await pass();
    expect(await counts(kept.userId)).toEqual({ recipients: 2, attributions: 1, lifecycle: 1 });
  });

  test("D-6: a decision ahead of its request is the retryable GROWTH_ERASURE_OUT_OF_ORDER; another domain's decision is skipped", async () => {
    const error = await appRejection(
      deliver(handle.db(), consumer(ERASURE_CONSUMERS.cleared), cleared(randomUUID())),
    );
    expect(error.code).toBe('GROWTH_ERASURE_OUT_OF_ORDER');
    expect(error.retryable).toBe(true);
    const other = envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, {
      intent_id: randomUUID(),
      generation: 1,
      source_domain: 'home-intelligence',
      decided_at: '2026-12-01T12:00:00.000Z',
    });
    expect(await deliver(handle.db(), consumer(ERASURE_CONSUMERS.vetoed), other)).toEqual(SKIPPED);
  });

  test('the pass refuses a batch size outside 1 to 500', async () => {
    await expect(w.worker.runErasureHardDeletePass({ batchSize: 0 })).rejects.toThrow(TypeError);
    await expect(w.worker.runErasureHardDeletePass({ batchSize: 501 })).rejects.toThrow(TypeError);
  });
});
