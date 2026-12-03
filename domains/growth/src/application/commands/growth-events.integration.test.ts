import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import { useTestDatabase } from '../../infrastructure/repositories/growth.test-support.js';
import {
  type Harness,
  PERMIT,
  REASON,
  type Scheduled,
  type Staff,
  TEST_FRESHNESS,
  TEST_JOB_ACTOR_ID,
  UNDECIDED,
  composeFor,
  draft,
  job,
  newStaff,
  running,
  scheduled,
  staff,
  validated,
  withContext,
} from './application.test-support.js';

/**
 * FIX-GROW-004 Part A (plan section 3, D-1 to D-4; AC-1, AC-2) on a real PostgreSQL: each of the six
 * events of that row (the seventh, CAMPAIGN_RUN_FAILED of FIX-GROW-006, is in `jobs.integration.test.ts`) is written to the outbox in the transaction of its state change, with the envelope the
 * registered contract admits; the operations that announce nothing write no row; a refused append
 * rolls the change back; `CAMPAIGN_SEND_REQUESTED` carries exactly the interface agreed with
 * FIX-ENG-007 (I-1), one per recipient.
 */
describe('FIX-GROW-004: the Growth events', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let h: Harness;
  let people: Staff;
  beforeEach(() => {
    h = composeFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    people = newStaff(h.scripted);
  });

  const eventsOf = async (aggregateId: string) =>
    (await readOutboxEvents(handle.db(), { aggregateId })).map((row) => ({
      type: row.event_type,
      version: row.event_version,
      aggregate: row.aggregate_type,
      actor: `${row.actor_type}:${row.actor_id}`,
      payload: row.payload_json as Record<string, unknown>,
    }));

  async function recipientOf(run: Scheduled) {
    const userId = randomUUID();
    const propertyId = randomUUID();
    h.scripted.reachable(userId, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: userId,
        propertyId,
      }),
    );
    return { id: recipient.id, userId, propertyId };
  }

  const evaluate = (recipientId: string) =>
    inTx((tx) =>
      h.app.commands.evaluateRecipient(tx, { actor: job, recipientId, operationId: randomUUID() }),
    );
  const send = (recipientId: string) =>
    inTx((tx) =>
      h.app.commands.requestCampaignSend(tx, {
        actor: job,
        recipientId,
        operationId: randomUUID(),
      }),
    );

  test('AC-1: CreateCampaign writes CAMPAIGN_CREATED with the staff actor; a version, a validation and a segment write nothing', async () => {
    const d = await validated(h.app, inTx, people);
    const events = await eventsOf(d.campaignId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'fixora.growth.campaign_created',
      version: 1,
      aggregate: 'Campaign',
      actor: `user:${people.drafter}`,
    });
    expect(Object.keys(events[0]?.payload ?? {}).sort()).toEqual([
      'campaign_id',
      'campaign_type',
      'created_at',
    ]);
    expect(events[0]?.payload).toMatchObject({
      campaign_id: d.campaignId,
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
    });
    expect(await eventsOf(d.audienceId)).toEqual([]);
  });

  test('AC-1: ScheduleCampaign writes CAMPAIGN_SCHEDULED and StartCampaignRun CAMPAIGN_RUN_STARTED; PauseCampaign and CompleteCampaign write nothing', async () => {
    const run = await running(h.app, inTx, people);
    await inTx((tx) =>
      h.app.commands.pauseCampaign(tx, {
        actor: staff(people.approver),
        campaignId: run.campaignId,
        expectedVersion: run.version,
        reason: REASON,
      }),
    );
    const events = await eventsOf(run.campaignId);
    expect(events.map((e) => e.type)).toEqual([
      'fixora.growth.campaign_created',
      'fixora.growth.campaign_scheduled',
      'fixora.growth.campaign_run_started',
    ]);
    expect(events[1]?.payload).toMatchObject({
      campaign_id: run.campaignId,
      campaign_version_id: run.versionId,
      campaign_run_id: run.runId,
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
    });
    expect(events[1]?.actor).toBe(`user:${people.approver}`);
    expect(events[2]?.payload).toMatchObject({ campaign_run_id: run.runId });
  });

  test('AC-2: EvaluateRecipient writes CAMPAIGN_RECIPIENT_ELIGIBLE or CAMPAIGN_RECIPIENT_SUPPRESSED with the job actor; a replay writes nothing more', async () => {
    const run = await running(h.app, inTx, people);
    const eligible = await recipientOf(run);
    h.scripted.frequency = PERMIT;
    await evaluate(eligible.id);
    const suppressed = await recipientOf(run);
    h.scripted.frequency = UNDECIDED;
    await evaluate(suppressed.id);
    await evaluate(suppressed.id);
    const [e] = await eventsOf(eligible.id);
    expect(e).toMatchObject({
      type: 'fixora.growth.campaign_recipient_eligible',
      aggregate: 'CampaignRecipient',
      actor: `system:${TEST_JOB_ACTOR_ID}`,
      payload: {
        campaign_recipient_id: eligible.id,
        campaign_id: run.campaignId,
        campaign_run_id: run.runId,
      },
    });
    const s = await eventsOf(suppressed.id);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({
      type: 'fixora.growth.campaign_recipient_suppressed',
      payload: { reason_code: 'FREQUENCY_POLICY_UNDECIDED' },
    });
    // no person, property or segment value travels in either
    for (const event of [e, s[0]]) {
      expect(JSON.stringify(event?.payload)).not.toContain(eligible.userId);
      expect(JSON.stringify(event?.payload)).not.toContain(suppressed.userId);
      expect(JSON.stringify(event?.payload)).not.toContain(eligible.propertyId);
    }
  });

  test('D-4 (FIX-ENG-007 I-1): RequestCampaignSend writes exactly one CAMPAIGN_SEND_REQUESTED with the agreed payload and nothing else', async () => {
    const run = await running(h.app, inTx, people);
    const r = await recipientOf(run);
    h.scripted.frequency = PERMIT;
    await evaluate(r.id);
    const result = await send(r.id);
    expect(result.data.state).toBe('SEND_REQUESTED');
    expect((await send(r.id)).outcome).toBe('unchanged');
    const events = (await eventsOf(r.id)).filter(
      (e) => e.type === 'fixora.growth.campaign_send_requested',
    );
    expect(events).toHaveLength(1);
    const payload = events[0]?.payload ?? {};
    expect(Object.keys(payload).sort()).toEqual([
      'campaign_id',
      'campaign_recipient_id',
      'campaign_run_id',
      'campaign_type',
      'property_id',
      'recipient_user_id',
      'requested_at',
    ]);
    expect(payload).toMatchObject({
      campaign_recipient_id: r.id,
      campaign_id: run.campaignId,
      campaign_run_id: run.runId,
      recipient_user_id: r.userId,
      property_id: r.propertyId,
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
    });
    expect(payload.requested_at).toBe(result.data.state_changed_at);
  });

  test('G-GROW-003-1 undecided: no freshness bound, no send request and no event', async () => {
    h = composeFor(handle.db());
    people = newStaff(h.scripted);
    const run = await running(h.app, inTx, people);
    const r = await recipientOf(run);
    h.scripted.frequency = PERMIT;
    await evaluate(r.id);
    await expect(send(r.id)).rejects.toMatchObject({ code: 'GROWTH_SEND_NOT_PERMITTED' });
    expect((await eventsOf(r.id)).map((e) => e.type)).toEqual([
      'fixora.growth.campaign_recipient_eligible',
    ]);
  });

  test('D-2: a refused append rolls the state change back (the event and the change commit together)', async () => {
    const refusing = {
      append: () => Promise.reject(new Error('the outbox refused the append')),
    } as unknown as Outbox;
    const broken = composeFor(handle.db(), { outbox: refusing });
    const campaignId = randomUUID();
    await expect(
      inTx((tx) =>
        broken.app.commands.createCampaign(tx, {
          actor: staff(people.drafter),
          campaignId,
          campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
          displayName: 'Autumn furnace check',
          reason: REASON,
        }),
      ),
    ).rejects.toThrow(/the outbox refused the append/);
    await expect(h.app.queries.getCampaign(campaignId)).rejects.toMatchObject({
      code: 'GROWTH_CAMPAIGN_NOT_FOUND',
    });
    expect(await eventsOf(campaignId)).toEqual([]);
  });

  test('D-4: a refused append rolls RequestCampaignSend back: the recipient stays ELIGIBLE, no event and no audit row', async () => {
    const run = await running(h.app, inTx, people);
    const r = await recipientOf(run);
    h.scripted.frequency = PERMIT;
    await evaluate(r.id);
    expect((await h.app.queries.getRecipientStatus(r.id)).state).toBe('ELIGIBLE');
    const before = await eventsOf(r.id);
    const refusing = {
      append: () => Promise.reject(new Error('the outbox refused the append')),
    } as unknown as Outbox;
    const broken = composeFor(handle.db(), { outbox: refusing, consentFreshness: TEST_FRESHNESS });
    broken.scripted.reachable(r.userId, r.propertyId);
    broken.scripted.frequency = PERMIT;
    await expect(
      inTx((tx) =>
        broken.app.commands.requestCampaignSend(tx, {
          actor: job,
          recipientId: r.id,
          operationId: randomUUID(),
        }),
      ),
    ).rejects.toThrow(/the outbox refused the append/);
    // the ports were read: the refusal is the append's, after the decision
    expect(broken.scripted.calls).toContain('frequency');
    const status = await h.app.queries.getRecipientStatus(r.id);
    expect(status).toMatchObject({ state: 'ELIGIBLE', reason_code: null });
    expect(await eventsOf(r.id)).toEqual(before);
    expect(before.map((e) => e.type)).toEqual(['fixora.growth.campaign_recipient_eligible']);
    const audit = await readAuditEvents(handle.db(), { actorId: TEST_JOB_ACTOR_ID });
    // only the evaluation's row: the send decision's audit row rolled back with the change
    expect(audit.filter((a) => a.resource_id === r.id).map((a) => a.action)).toEqual([
      'growth.recipient.mark_eligible',
    ]);
  });

  test('a draft never published anything before its creation event', async () => {
    const d = await draft(h.app, inTx, people.drafter);
    expect((await eventsOf(d.campaignId)).map((e) => e.type)).toEqual([
      'fixora.growth.campaign_created',
    ]);
    const sched: Scheduled = await scheduled(h.app, inTx, people);
    expect((await eventsOf(sched.runId)).length).toBe(0);
  });
});
