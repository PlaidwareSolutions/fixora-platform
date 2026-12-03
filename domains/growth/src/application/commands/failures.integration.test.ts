import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  appRejection,
  deferred,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  PERMIT,
  REASON,
  SCHEDULED_FOR,
  type Scheduled,
  type Staff,
  TEST_FRESHNESS,
  TEST_REGISTRY,
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelope,
  job,
  jobContext,
  newStaff,
  running,
  scheduled,
  staff,
  validated,
  withContext,
} from './application.test-support.js';
import { growthFingerprint } from './battery.test-support.js';
import { CONTACT_CONSUMERS, ERASURE_CONSUMERS } from './consumers.js';

/**
 * FIX-GROW-005 plan D-10 to D-12 (requirement sections "Events Consumed", "Background Jobs" and
 * "Idempotency, Concurrency") on a real PostgreSQL:
 *
 * - concurrency of the exclusive transitions: two approvals of one version, a pause racing a
 *   completion, a staff pause racing the job's run-failure pause (a pause is legal only from
 *   `RUNNING`, so a start cannot race a pause), three send requests for one recipient forced to
 *   overlap: exactly one commits, with one event and one audit row;
 * - a stale `expected_version` on every command that takes one: `VERSION_CONFLICT`, nothing
 *   written; a retried recipient decision answers the committed result and writes nothing;
 * - the duplicate-delivery battery over all six FIX-GROW-004 consumers: delivered twice (the second
 *   `duplicate`), a concurrent pair (one applies), and the handler called again with no marker (a
 *   delivery past the marker horizon): after the first application nothing Growth can write
 *   changes (the D-4 fingerprint).
 */
describe('FIX-GROW-005: concurrency, stale versions and duplicate delivery', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let w: WorkerHarness;
  let people: Staff;
  beforeEach(() => {
    w = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    people = newStaff(w.scripted);
    w.scripted.frequency = PERMIT;
  });

  const settled = async (work: readonly Promise<unknown>[]) => {
    const results = await Promise.allSettled(work);
    return {
      fulfilled: results.filter((r) => r.status === 'fulfilled').length,
      codes: results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => (r.reason as { code?: string }).code ?? String(r.reason)),
    };
  };
  const eventsOf = async (aggregateId: string, type: string) =>
    (await readOutboxEvents(handle.db(), { aggregateId })).filter(
      (e) => e.event_type === `fixora.growth.${type.toLowerCase()}`,
    ).length;
  /** Audit rows of a resource and action, read through the platform reader per actor. */
  const auditCount = async (resourceId: string, action: string, actors: readonly string[]) => {
    let n = 0;
    for (const actorId of new Set(actors)) {
      n += (await readAuditEvents(handle.db(), { actorId })).filter(
        (row) => row.resource_id === resourceId && row.action === action,
      ).length;
    }
    return n;
  };
  /** Every Growth system actor of the test registry: the jobs, the consumers and the test job. */
  const JOB_ACTORS = TEST_REGISTRY.entries
    .filter((entry) => entry.key.startsWith('growth'))
    .map((entry) => entry.actor_id);
  const actors = () => [people.drafter, people.approver, people.other, ...JOB_ACTORS];

  const readAudit = (actorId: string) => readAuditEvents(handle.db(), { actorId });

  // Concurrency -------------------------------------------------------------------------------------

  test('two approvals of one version race: one run, one CAMPAIGN_SCHEDULED, one audit row', async () => {
    const second = randomUUID();
    w.scripted.approvers.add(second);
    const v = await validated(w.app, inTx, people);
    const approve = (by: string) =>
      inTx((tx) =>
        w.app.commands.scheduleCampaign(tx, {
          actor: staff(by),
          campaignId: v.campaignId,
          expectedVersion: v.version,
          reason: REASON,
          campaignVersionId: v.versionId,
          scheduledFor: SCHEDULED_FOR,
          campaignRunId: randomUUID(),
        }),
      );
    const outcome = await settled([approve(people.approver), approve(second)]);
    expect(outcome.fulfilled).toBe(1);
    expect(outcome.codes).toHaveLength(1);
    expect(['VERSION_CONFLICT', 'GROWTH_INVALID_STATE_TRANSITION']).toContain(outcome.codes[0]);
    expect((await w.app.queries.getCampaign(v.campaignId)).runs).toHaveLength(1);
    expect(await eventsOf(v.campaignId, 'CAMPAIGN_SCHEDULED')).toBe(1);
    expect(await auditCount(v.campaignId, 'growth.campaign.approved', [...actors(), second])).toBe(
      1,
    );
  });

  test("a staff pause racing the job's run-failure pause (OD-W9-24): one pause, one audit row", async () => {
    // no candidate source is composed: the audience job pauses every running campaign (RUN_FAILED)
    const r = await running(w.app, inTx, people);
    const outcome = await settled([
      inTx((tx) =>
        w.app.commands.pauseCampaign(tx, {
          actor: staff(people.approver),
          campaignId: r.campaignId,
          expectedVersion: r.version,
          reason: REASON,
        }),
      ),
      withContext(() => w.worker.evaluateCampaignAudienceJob.run(jobContext())),
    ]);
    expect(outcome.codes.every((code) => code === 'VERSION_CONFLICT')).toBe(true);
    expect((await w.app.queries.getCampaign(r.campaignId)).state).toBe('PAUSED');
    const staffPause = await auditCount(r.campaignId, 'growth.campaign.paused', actors());
    const jobPause = await auditCount(r.campaignId, 'growth.campaign.run_failed', actors());
    expect(staffPause + jobPause).toBe(1);
    // FIX-GROW-006 AC-1, AC-2: the event is the job's pause and only that: one when the job won, none
    // when the staff member did
    const failed = (await readOutboxEvents(handle.db(), { aggregateId: r.campaignId })).filter(
      (e) => e.event_type === 'fixora.growth.campaign_run_failed',
    );
    expect(failed).toHaveLength(jobPause);
  });

  test('a pause racing a completion of a running campaign: exactly one commits', async () => {
    const r = await running(w.app, inTx, people);
    const move = (op: 'pauseCampaign' | 'completeCampaign') =>
      inTx((tx) =>
        w.app.commands[op](tx, {
          actor: staff(people.approver),
          campaignId: r.campaignId,
          expectedVersion: r.version,
          reason: REASON,
        }),
      );
    const outcome = await settled([move('pauseCampaign'), move('completeCampaign')]);
    expect(outcome.fulfilled).toBe(1);
    expect(outcome.codes).toEqual(['VERSION_CONFLICT']);
    const paused = await auditCount(r.campaignId, 'growth.campaign.paused', actors());
    const completed = await auditCount(r.campaignId, 'growth.campaign.completed', actors());
    expect(paused + completed).toBe(1);
  });

  test('two send requests for one recipient race: one SEND_REQUESTED, one event, one audit row', async () => {
    const run = await running(w.app, inTx, people);
    const userId = randomUUID();
    const propertyId = randomUUID();
    w.scripted.reachable(userId, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: userId,
        propertyId,
      }),
    );
    await inTx((tx) =>
      w.app.commands.evaluateRecipient(tx, {
        actor: job,
        recipientId: recipient.id,
        operationId: randomUUID(),
      }),
    );
    const send = () =>
      inTx((tx) =>
        w.app.commands.requestCampaignSend(tx, {
          actor: job,
          recipientId: recipient.id,
          operationId: randomUUID(),
        }),
      );
    // force the overlap: every send has read the recipient ELIGIBLE before any may decide
    const gate = deferred();
    let waiting = 0;
    const allWaiting = deferred();
    w.scripted.onContactRead = () => {
      waiting += 1;
      if (waiting === 3) allWaiting.resolve();
    };
    w.scripted.frequency = gate.promise.then(() => PERMIT);
    const racing = Promise.allSettled([send(), send(), send()]);
    await allWaiting.promise;
    gate.resolve();
    await racing;
    w.scripted.onContactRead = undefined;
    w.scripted.frequency = PERMIT;
    expect((await w.app.queries.getRecipientStatus(recipient.id)).state).toBe('SEND_REQUESTED');
    expect(await eventsOf(recipient.id, 'CAMPAIGN_SEND_REQUESTED')).toBe(1);
    expect(await auditCount(recipient.id, 'growth.recipient.request_send', actors())).toBe(1);
    // and a retry afterwards answers the committed result and writes nothing
    const before = await growthFingerprint(handle.db(), actors(), readAudit);
    expect((await send()).outcome).toBe('unchanged');
    expect(await growthFingerprint(handle.db(), actors(), readAudit)).toBe(before);
  });

  // Stale versions ---------------------------------------------------------------------------------

  test('a stale expected_version on every versioned command is VERSION_CONFLICT and writes nothing', async () => {
    const v = await validated(w.app, inTx, people);
    const s = await scheduled(w.app, inTx, people);
    const r = await running(w.app, inTx, people);
    const before = await growthFingerprint(handle.db(), actors(), readAudit);
    const stale = [
      () =>
        inTx((tx) =>
          w.app.commands.createCampaignVersion(tx, {
            actor: staff(people.drafter),
            campaignId: v.campaignId,
            expectedVersion: v.version - 1,
            reason: REASON,
            campaignVersionId: randomUUID(),
            triggerId: randomUUID(),
            audienceDefinitionId: v.audienceId,
          }),
        ),
      () =>
        inTx((tx) =>
          w.app.commands.validateCampaign(tx, {
            actor: staff(people.drafter),
            campaignId: v.campaignId,
            expectedVersion: v.version - 1,
            reason: REASON,
            campaignVersionId: v.versionId,
          }),
        ),
      () =>
        inTx((tx) =>
          w.app.commands.scheduleCampaign(tx, {
            actor: staff(people.approver),
            campaignId: v.campaignId,
            expectedVersion: v.version - 1,
            reason: REASON,
            campaignVersionId: v.versionId,
            scheduledFor: SCHEDULED_FOR,
            campaignRunId: randomUUID(),
          }),
        ),
      ...(['startCampaignRun'] as const).map(
        (op) => () =>
          inTx((tx) =>
            w.app.commands[op](tx, {
              actor: staff(people.approver),
              campaignId: s.campaignId,
              expectedVersion: s.version - 1,
              reason: REASON,
            }),
          ),
      ),
      ...(['pauseCampaign', 'completeCampaign'] as const).map(
        (op) => () =>
          inTx((tx) =>
            w.app.commands[op](tx, {
              actor: staff(people.approver),
              campaignId: r.campaignId,
              expectedVersion: r.version - 1,
              reason: REASON,
            }),
          ),
      ),
    ];
    for (const attempt of stale) {
      const error = await appRejection(attempt());
      expect(error.code).toBe('VERSION_CONFLICT');
    }
    expect(await growthFingerprint(handle.db(), actors(), readAudit)).toBe(before);
  });

  // Duplicate delivery -----------------------------------------------------------------------------

  /** A person with a CANDIDATE in a running campaign. */
  async function personWithCandidate(run: Scheduled): Promise<string> {
    const userId = randomUUID();
    const propertyId = randomUUID();
    w.scripted.reachable(userId, propertyId);
    await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: userId,
        propertyId,
      }),
    );
    return userId;
  }

  const erasureRequested = (userId: string, intentId: string) =>
    envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
      intent_id: intentId,
      generation: 1,
      user_id: userId,
      requested_at: '2026-12-01T12:00:00.000Z',
    });

  /** Each consumer, the event it applies and what must exist before (D-10). */
  const battery: readonly {
    readonly consumer: string;
    readonly erasure: boolean;
    readonly event: (userId: string, intentId: string) => EventEnvelope;
    readonly needsIntent: boolean;
  }[] = [
    {
      consumer: CONTACT_CONSUMERS.consentWithdrawn,
      erasure: false,
      needsIntent: false,
      event: (userId) =>
        envelope(CONSUMED_EVENT_TYPES.CONSENT_WITHDRAWN, {
          user_id: userId,
          household_id: null,
          consent_type: 'marketing',
          scope: 'marketing',
          status: 'withdrawn',
          policy_or_terms_version: 'v1',
          effective_at: '2026-12-01T12:00:00.000Z',
        }),
    },
    {
      consumer: CONTACT_CONSUMERS.preferenceChanged,
      erasure: false,
      needsIntent: false,
      event: (userId) =>
        envelope(CONSUMED_EVENT_TYPES.COMMUNICATION_PREFERENCE_CHANGED, {
          user_id: userId,
          channel: 'in_app',
          topic: 'marketing',
          enabled: false,
        }),
    },
    {
      consumer: ERASURE_CONSUMERS.deletionDue,
      erasure: true,
      needsIntent: false,
      event: (userId) =>
        envelope(CONSUMED_EVENT_TYPES.USER_DELETION_DUE, {
          user_id: userId,
          effective_at: '2026-12-01T12:00:00.000Z',
        }),
    },
    {
      consumer: ERASURE_CONSUMERS.erasureRequested,
      erasure: true,
      needsIntent: false,
      event: (userId, intentId) => erasureRequested(userId, intentId),
    },
    {
      consumer: ERASURE_CONSUMERS.cleared,
      erasure: true,
      needsIntent: true,
      event: (_userId, intentId) =>
        envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED, {
          intent_id: intentId,
          generation: 1,
          source_domain: 'customer-identity',
          decided_at: '2026-12-01T12:00:00.000Z',
          window_ends_at: '2999-01-01T00:00:00.000Z',
        }),
    },
    {
      consumer: ERASURE_CONSUMERS.vetoed,
      erasure: true,
      needsIntent: true,
      event: (_userId, intentId) =>
        envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, {
          intent_id: intentId,
          generation: 1,
          source_domain: 'customer-identity',
          decided_at: '2026-12-01T12:00:00.000Z',
        }),
    },
  ];

  // the two send-outcome consumers of Part B have their own duplicate, concurrent and marker-less
  // tests beside their rules (`send-outcomes.integration.test.ts`)
  test('D-10: the battery covers every contact and erasure consumer the worker composes', () => {
    expect(battery.map((b) => b.consumer).sort()).toEqual(
      [...w.worker.consumers, ...w.worker.erasureConsumers].map((c) => c.name).sort(),
    );
  });

  for (const b of battery) {
    test(`D-10, ${b.consumer}: redelivered, delivered concurrently and re-run with no marker, it changes nothing after the first application`, async () => {
      const list = b.erasure ? w.worker.erasureConsumers : w.worker.consumers;
      const consumer = consumerNamed(list, b.consumer);
      const run = await running(w.app, inTx, people);
      const requested = consumerNamed(
        w.worker.erasureConsumers,
        ERASURE_CONSUMERS.erasureRequested,
      );

      // sequential: applied, then duplicate, then the handler again with no marker
      const userId = await personWithCandidate(run);
      const intentId = randomUUID();
      if (b.needsIntent) await deliver(handle.db(), requested, erasureRequested(userId, intentId));
      const event = b.event(userId, intentId);
      const first = await deliver(handle.db(), consumer, event);
      expect(first.outcome).toBe('applied');
      const afterFirst = await growthFingerprint(handle.db(), actors(), readAudit);
      expect(await deliver(handle.db(), consumer, event)).toEqual({ outcome: 'duplicate' });
      await withContext(() => handle.db().transaction((tx) => consumer.handle(tx, event)));
      expect(await growthFingerprint(handle.db(), actors(), readAudit)).toBe(afterFirst);

      // concurrent: one delivery applies, the other is a duplicate
      const other = await personWithCandidate(run);
      const otherIntent = randomUUID();
      if (b.needsIntent) {
        await deliver(handle.db(), requested, erasureRequested(other, otherIntent));
      }
      const pair = b.event(other, otherIntent);
      const results = await Promise.all([
        deliver(handle.db(), consumer, pair),
        deliver(handle.db(), consumer, pair),
      ]);
      expect(results.map((r) => r.outcome).sort()).toEqual(['applied', 'duplicate']);
      const afterPair = await growthFingerprint(handle.db(), actors(), readAudit);
      await withContext(() => handle.db().transaction((tx) => consumer.handle(tx, pair)));
      expect(await growthFingerprint(handle.db(), actors(), readAudit)).toBe(afterPair);
    });
  }
});
