import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { erasureRepository } from '../../infrastructure/repositories/erasure-repository.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  REGION_ID,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  PERMIT,
  REASON,
  type Scheduled,
  TEST_FRESHNESS,
  UNDECIDED,
  type WorkerHarness,
  composeWorkerFor,
  jobContext,
  job,
  newStaff,
  staff,
  running,
  withContext,
} from './application.test-support.js';
import type { AudienceCandidate, AudienceCandidatesPort } from '../ports/ports.js';
import { EVALUATE_AUDIENCE_JOB, PROCESS_RECIPIENTS_JOB, derivedOperationId } from './jobs.js';

/**
 * FIX-GROW-004 Part A plan D-9, D-10 and section 5 on a real PostgreSQL: with no candidate source
 * (every composition on `main`) the audience job pauses each running campaign with
 * `AUDIENCE_SOURCE_UNAVAILABLE` and one `growth.campaign.run_failed` audit row; with a scripted
 * source it creates the candidates (none for a person with an erasure tombstone) and evaluates
 * them under derived, recorded operation keys; the send job holds while the freshness bound is
 * undecided and requests the send (with its event) when a test bound is passed; a contract fault
 * pauses the campaign; a reached run bound interrupts.
 */
describe('FIX-GROW-004: the Growth jobs', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));

  /** Pages of candidates, each page answered in turn; a string answer is a malformed page. */
  function scriptedSource(
    pages: readonly (readonly AudienceCandidate[])[],
  ): AudienceCandidatesPort & {
    readonly requests: { serviceRegionId: string; after: string | null }[];
  } {
    const requests: { serviceRegionId: string; after: string | null }[] = [];
    return {
      requests,
      listCandidates: (request) => {
        requests.push({ serviceRegionId: request.serviceRegionId, after: request.after });
        const index = request.after === null ? 0 : Number(request.after);
        const next = index + 1 < pages.length ? String(index + 1) : null;
        return Promise.resolve({ candidates: pages[index] ?? [], next });
      },
    };
  }

  const runJob = (w: WorkerHarness, which: 'evaluate' | 'process', bound = false) =>
    withContext(() =>
      (which === 'evaluate'
        ? w.worker.evaluateCampaignAudienceJob
        : w.worker.processCampaignRecipientsJob
      ).run(jobContext(bound)),
    );
  const campaignState = async (w: WorkerHarness, run: Scheduled) =>
    (await w.app.queries.getCampaign(run.campaignId)).state;
  const recipientsOf = (run: Scheduled) =>
    inTx((tx) =>
      tx.query<{ id: string; recipient_user_id: string; state: string }>(
        'SELECT id, recipient_user_id, state FROM growth.campaign_recipients WHERE campaign_run_id = $1',
        [run.runId],
      ),
    ).then((r) => r.rows);

  test('D-9: with no candidate source the audience job pauses the running campaign (RUN_FAILED) with its audit row; nothing is created', async () => {
    const w = composeWorkerFor(handle.db());
    const run = await running(w.app, inTx, newStaff(w.scripted));
    const result = await runJob(w, 'evaluate');
    expect(result.outcome).toBe('succeeded');
    expect(result.summary).toMatchObject({ paused: expect.any(Number) as number });
    expect(await campaignState(w, run)).toBe('PAUSED');
    expect(await recipientsOf(run)).toEqual([]);
    const audit = await readAuditEvents(handle.db(), {
      actorId: systemActorId(EVALUATE_AUDIENCE_JOB, SYSTEM_ACTORS),
    });
    const row = audit.find((a) => a.resource_id === run.campaignId);
    expect(row).toMatchObject({
      action: 'growth.campaign.run_failed',
      reason: 'AUDIENCE_SOURCE_UNAVAILABLE',
    });
    // FIX-GROW-006 AC-1: the pause wrote exactly one CAMPAIGN_RUN_FAILED, with the job as its actor
    const failed = async () =>
      (await readOutboxEvents(handle.db(), { aggregateId: run.campaignId })).filter(
        (e) => e.event_type === 'fixora.growth.campaign_run_failed',
      );
    const events = await failed();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_version: 1,
      aggregate_type: 'Campaign',
      actor_type: 'system',
      actor_id: systemActorId(EVALUATE_AUDIENCE_JOB, SYSTEM_ACTORS),
    });
    const payload = events[0]?.payload_json as Record<string, unknown>;
    // AC-4: identifiers, the closed code and the instant; no person, recipient or content
    expect(Object.keys(payload).sort()).toEqual([
      'campaign_id',
      'campaign_run_id',
      'campaign_type',
      'campaign_version_id',
      'failed_at',
      'failure_code',
    ]);
    expect(payload).toMatchObject({
      campaign_id: run.campaignId,
      campaign_run_id: run.runId,
      campaign_version_id: run.versionId,
      failure_code: 'AUDIENCE_SOURCE_UNAVAILABLE',
    });
    // a paused campaign is not run again, and announces nothing more
    expect((await runJob(w, 'evaluate')).summary).toMatchObject({ paused: 0 });
    expect(await failed()).toHaveLength(1);
  });

  test('FIX-GROW-006 AC-1: a refused append rolls the run-failure pause back: the campaign stays RUNNING, no audit row and no event', async () => {
    const good = composeWorkerFor(handle.db());
    const run = await running(good.app, inTx, newStaff(good.scripted));
    const refusing = {
      append: () => Promise.reject(new Error('the outbox refused the append')),
    } as unknown as Outbox;
    const broken = composeWorkerFor(handle.db(), { outbox: refusing });
    // the run is partial: it does not report a pause it could not announce
    const result = await runJob(broken, 'evaluate');
    expect(result.outcome).toBe('partial');
    expect(result.summary).toMatchObject({ paused: 0 });
    expect(await campaignState(good, run)).toBe('RUNNING');
    const audit = await readAuditEvents(handle.db(), {
      actorId: systemActorId(EVALUATE_AUDIENCE_JOB, SYSTEM_ACTORS),
    });
    expect(audit.filter((a) => a.resource_id === run.campaignId)).toEqual([]);
    expect(
      (await readOutboxEvents(handle.db(), { aggregateId: run.campaignId })).map(
        (e) => e.event_type,
      ),
    ).not.toContain('fixora.growth.campaign_run_failed');
    // the next run, with the outbox back, pauses and announces it once
    await runJob(good, 'evaluate');
    expect(await campaignState(good, run)).toBe('PAUSED');
    expect(
      (await readOutboxEvents(handle.db(), { aggregateId: run.campaignId })).filter(
        (e) => e.event_type === 'fixora.growth.campaign_run_failed',
      ),
    ).toHaveLength(1);
    const after = await readAuditEvents(handle.db(), {
      actorId: systemActorId(EVALUATE_AUDIENCE_JOB, SYSTEM_ACTORS),
    });
    expect(after.filter((a) => a.resource_id === run.campaignId).map((a) => a.action)).toEqual([
      'growth.campaign.run_failed',
    ]);
  });

  test("FIX-GROW-006 AC-1: a campaign a staff member paused first is not the job's to fail: no event, no run-failure audit row", async () => {
    const w = composeWorkerFor(handle.db());
    const people = newStaff(w.scripted);
    const run = await running(w.app, inTx, people);
    await inTx((tx) =>
      w.app.commands.pauseCampaign(tx, {
        actor: staff(people.approver),
        campaignId: run.campaignId,
        expectedVersion: run.version,
        reason: REASON,
      }),
    );
    await runJob(w, 'evaluate');
    await runJob(w, 'process');
    expect(
      (await readOutboxEvents(handle.db(), { aggregateId: run.campaignId })).map(
        (e) => e.event_type,
      ),
    ).not.toContain('fixora.growth.campaign_run_failed');
    const audit = await readAuditEvents(handle.db(), {
      actorId: systemActorId(EVALUATE_AUDIENCE_JOB, SYSTEM_ACTORS),
    });
    expect(audit.filter((a) => a.resource_id === run.campaignId)).toEqual([]);
  });

  test('D-10: a scripted source creates the candidates of the region page by page, skips a tombstoned person, and evaluates under recorded derived keys', async () => {
    const reachable = { userId: randomUUID(), propertyId: randomUUID() };
    const erased = { userId: randomUUID(), propertyId: randomUUID() };
    const source = scriptedSource([[reachable], [erased]]);
    const w = composeWorkerFor(handle.db(), { audienceCandidates: source });
    const run = await running(w.app, inTx, newStaff(w.scripted));
    w.scripted.reachable(reachable.userId, reachable.propertyId);
    w.scripted.frequency = UNDECIDED;
    await inTx((tx) =>
      erasureRepository.openIntent(tx, {
        userId: erased.userId,
        accountIntentId: null,
        generation: 1,
        requestedAt: new Date(),
      }),
    );
    const result = await runJob(w, 'evaluate');
    expect(result.outcome).toBe('succeeded');
    expect(
      source.requests.filter((r) => r.serviceRegionId === REGION_ID).length,
    ).toBeGreaterThanOrEqual(2);
    const rows = await recipientsOf(run);
    expect(rows.map((r) => r.recipient_user_id)).toEqual([reachable.userId]);
    // OD-W9-05 undecided: suppressed, with its event
    expect(rows[0]?.state).toBe('SUPPRESSED');
    const id = rows[0]?.id ?? '';
    const events = await readOutboxEvents(handle.db(), { aggregateId: id });
    expect(events.map((e) => e.event_type)).toEqual([
      'fixora.growth.campaign_recipient_suppressed',
    ]);
    expect(events[0]?.actor_id).toBe(systemActorId(EVALUATE_AUDIENCE_JOB, SYSTEM_ACTORS));
    const key = await inTx((tx) =>
      tx.query<{ command: string }>(
        'SELECT command FROM growth.aggregate_operations WHERE aggregate_id = $1 AND operation_id = $2',
        [id, derivedOperationId(EVALUATE_AUDIENCE_JOB, id, 'CANDIDATE')],
      ),
    );
    expect(key.rows).toEqual([{ command: 'EvaluateRecipient' }]);
    // a second run finds the person again and creates nothing new
    await runJob(w, 'evaluate');
    expect(await recipientsOf(run)).toHaveLength(1);
  });

  async function eligibleRecipient(w: WorkerHarness, run: Scheduled) {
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
    w.scripted.frequency = PERMIT;
    await inTx((tx) =>
      w.app.commands.evaluateRecipient(tx, {
        actor: job,
        recipientId: recipient.id,
        operationId: randomUUID(),
      }),
    );
    return recipient.id;
  }

  test('G-GROW-003-1 undecided: the send job holds; nothing moves and no event is written', async () => {
    const w = composeWorkerFor(handle.db());
    const run = await running(w.app, inTx, newStaff(w.scripted));
    const id = await eligibleRecipient(w, run);
    const result = await runJob(w, 'process');
    expect(result.summary).toMatchObject({ held: expect.any(Number) as number });
    expect((result.summary as { held: number }).held).toBeGreaterThanOrEqual(1);
    expect((await w.app.queries.getRecipientStatus(id)).state).toBe('ELIGIBLE');
    const events = await readOutboxEvents(handle.db(), { aggregateId: id });
    expect(events.map((e) => e.event_type)).toEqual(['fixora.growth.campaign_recipient_eligible']);
  });

  test('FIX-GROW-006 AC-1: the send job pausing a run on a contract fault writes one CAMPAIGN_RUN_FAILED under its own actor', async () => {
    // a step that breaks its contract (a TypeError, here from the send request's append) is a
    // terminal failure of the run (FIX-GROW-004 D-10); every other append goes through
    const real = composeWorkerFor(handle.db()).outbox;
    const faulty = {
      append: (tx: Transaction, event: Parameters<Outbox['append']>[1]) =>
        event.event_type === 'fixora.growth.campaign_send_requested'
          ? Promise.reject(new TypeError('the send request is not a send request'))
          : real.append(tx, event),
    };
    const w = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS, outbox: faulty });
    const run = await running(w.app, inTx, newStaff(w.scripted));
    const id = await eligibleRecipient(w, run);
    await runJob(w, 'process');
    expect(await campaignState(w, run)).toBe('PAUSED');
    expect((await w.app.queries.getRecipientStatus(id)).state).toBe('ELIGIBLE');
    const failed = (await readOutboxEvents(handle.db(), { aggregateId: run.campaignId })).filter(
      (e) => e.event_type === 'fixora.growth.campaign_run_failed',
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      actor_type: 'system',
      actor_id: systemActorId(PROCESS_RECIPIENTS_JOB, SYSTEM_ACTORS),
    });
    expect(failed[0]?.payload_json).toMatchObject({
      campaign_run_id: run.runId,
      failure_code: 'STEP_CONTRACT_FAULT',
    });
  });

  test('with a test freshness bound the send job requests the send with CAMPAIGN_SEND_REQUESTED, under its own actor', async () => {
    const w = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    const run = await running(w.app, inTx, newStaff(w.scripted));
    const id = await eligibleRecipient(w, run);
    await runJob(w, 'process');
    expect((await w.app.queries.getRecipientStatus(id)).state).toBe('SEND_REQUESTED');
    const sent = (await readOutboxEvents(handle.db(), { aggregateId: id })).filter(
      (e) => e.event_type === 'fixora.growth.campaign_send_requested',
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.actor_id).toBe(systemActorId(PROCESS_RECIPIENTS_JOB, SYSTEM_ACTORS));
  });

  /**
   * Review finding 1: the audience job's tombstone check and its `createRecipient` can interleave
   * with the erasure consumer, which suppresses only the recipients it can already see; the race
   * leaves a `CANDIDATE` (or, evaluated before the consumer ran, an `ELIGIBLE`) for a person whose
   * tombstone is committed. That end state is set up here directly: the tombstone, then the row.
   */
  async function tombstonedRecipient(w: WorkerHarness, run: Scheduled, evaluate: boolean) {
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
    if (evaluate) {
      w.scripted.frequency = PERMIT;
      await inTx((tx) =>
        w.app.commands.evaluateRecipient(tx, {
          actor: job,
          recipientId: recipient.id,
          operationId: randomUUID(),
        }),
      );
      expect((await w.app.queries.getRecipientStatus(recipient.id)).state).toBe('ELIGIBLE');
    }
    await inTx((tx) =>
      erasureRepository.openIntent(tx, {
        userId,
        accountIntentId: null,
        generation: 1,
        requestedAt: new Date(),
      }),
    );
    return recipient.id;
  }

  const eventTypes = async (id: string) =>
    (await readOutboxEvents(handle.db(), { aggregateId: id })).map((e) => e.event_type);

  test('review race: a CANDIDATE left for a person mid-erasure is suppressed by EvaluateRecipient (ERASURE_REQUESTED) before any port is read, and by the audience job', async () => {
    const w = composeWorkerFor(handle.db(), { audienceCandidates: scriptedSource([[]]) });
    const run = await running(w.app, inTx, newStaff(w.scripted));
    const direct = await tombstonedRecipient(w, run, false);
    w.scripted.frequency = PERMIT;
    w.scripted.calls.length = 0;
    const answer = await inTx((tx) =>
      w.app.commands.evaluateRecipient(tx, {
        actor: job,
        recipientId: direct,
        operationId: randomUUID(),
      }),
    );
    expect(answer.outcome).toBe('changed');
    expect(answer.data).toMatchObject({ state: 'SUPPRESSED', reason_code: 'ERASURE_REQUESTED' });
    expect(w.scripted.calls).toEqual([]);
    expect(await eventTypes(direct)).toEqual(['fixora.growth.campaign_recipient_suppressed']);

    const byJob = await tombstonedRecipient(w, run, false);
    w.scripted.calls.length = 0;
    expect((await runJob(w, 'evaluate')).outcome).toBe('succeeded');
    expect(await w.app.queries.getRecipientStatus(byJob)).toMatchObject({
      state: 'SUPPRESSED',
      reason_code: 'ERASURE_REQUESTED',
    });
    expect(w.scripted.calls).toEqual([]);
    expect(await eventTypes(byJob)).toEqual(['fixora.growth.campaign_recipient_suppressed']);
  });

  test('review race: an ELIGIBLE recipient of a person mid-erasure is suppressed by RequestCampaignSend, with or without a freshness bound; no send is requested', async () => {
    const bound = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    const run = await running(bound.app, inTx, newStaff(bound.scripted));
    const id = await tombstonedRecipient(bound, run, true);
    bound.scripted.calls.length = 0;
    const answer = await inTx((tx) =>
      bound.app.commands.requestCampaignSend(tx, {
        actor: job,
        recipientId: id,
        operationId: randomUUID(),
      }),
    );
    expect(answer.data).toMatchObject({ state: 'SUPPRESSED', reason_code: 'ERASURE_REQUESTED' });
    expect(bound.scripted.calls).toEqual([]);
    expect(await eventTypes(id)).toEqual([
      'fixora.growth.campaign_recipient_eligible',
      'fixora.growth.campaign_recipient_suppressed',
    ]);

    // G-GROW-003-1 undecided: the send job holds everybody else, but the erased person is suppressed
    const held = composeWorkerFor(handle.db());
    const heldRun = await running(held.app, inTx, newStaff(held.scripted));
    const erased = await tombstonedRecipient(held, heldRun, true);
    await runJob(held, 'process');
    expect(await held.app.queries.getRecipientStatus(erased)).toMatchObject({
      state: 'SUPPRESSED',
      reason_code: 'ERASURE_REQUESTED',
    });
    expect(await eventTypes(erased)).not.toContain('fixora.growth.campaign_send_requested');
  });

  test('a malformed candidate is a contract fault: the campaign is paused with STEP_CONTRACT_FAULT; a reached bound interrupts', async () => {
    const source = scriptedSource([[{ userId: 'not-a-uuid', propertyId: null }]]);
    const w = composeWorkerFor(handle.db(), { audienceCandidates: source });
    const run = await running(w.app, inTx, newStaff(w.scripted));
    await runJob(w, 'evaluate');
    expect(await campaignState(w, run)).toBe('PAUSED');
    const audit = await readAuditEvents(handle.db(), {
      actorId: systemActorId(EVALUATE_AUDIENCE_JOB, SYSTEM_ACTORS),
    });
    expect(audit.find((a) => a.resource_id === run.campaignId)).toMatchObject({
      reason: 'STEP_CONTRACT_FAULT',
    });
    // FIX-GROW-006: the event carries the same closed code as the audit row
    const failed = (await readOutboxEvents(handle.db(), { aggregateId: run.campaignId })).filter(
      (e) => e.event_type === 'fixora.growth.campaign_run_failed',
    );
    expect(failed.map((e) => (e.payload_json as Record<string, unknown>).failure_code)).toEqual([
      'STEP_CONTRACT_FAULT',
    ]);
    const next = composeWorkerFor(handle.db(), { audienceCandidates: scriptedSource([[]]) });
    await running(next.app, inTx, newStaff(next.scripted));
    expect((await runJob(next, 'evaluate', true)).outcome).toBe('interrupted');
  });
  // review finding 4: paging past recipients that keep failing, and per-campaign isolation ------

  /**
   * A test-only trigger: a write to `growth.campaign_recipients` whose person or run is listed
   * (with the operation) fails in the database, as a real database error would. Dropped after.
   */
  async function withBlockedWrites(
    work: (block: (key: string, op: 'INSERT' | 'UPDATE') => Promise<void>) => Promise<void>,
  ) {
    await inTx(async (tx) => {
      await tx.query(
        'CREATE TABLE public.growth_test_blocked (key uuid NOT NULL, op text NOT NULL)',
      );
      await tx.query(`CREATE FUNCTION public.growth_test_block() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN
          IF EXISTS (SELECT 1 FROM public.growth_test_blocked b
                     WHERE b.op = TG_OP AND b.key IN (NEW.recipient_user_id, NEW.campaign_run_id)) THEN
            RAISE EXCEPTION 'growth test: the write is blocked';
          END IF;
          RETURN NEW;
        END $f$`);
      await tx.query(`CREATE TRIGGER growth_test_block BEFORE INSERT OR UPDATE
        ON growth.campaign_recipients FOR EACH ROW EXECUTE FUNCTION public.growth_test_block()`);
    });
    try {
      await work(async (key, op) => {
        await inTx((tx) =>
          tx.query('INSERT INTO public.growth_test_blocked (key, op) VALUES ($1, $2)', [key, op]),
        );
      });
    } finally {
      await inTx(async (tx) => {
        await tx.query('DROP TRIGGER growth_test_block ON growth.campaign_recipients');
        await tx.query('DROP FUNCTION public.growth_test_block()');
        await tx.query('DROP TABLE public.growth_test_blocked');
      });
    }
  }

  const PAGE_OF_TWO = { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 2 };

  test('review finding 4: a full page of recipients that keep failing does not starve the rest; campaigns are read past the first page', async () => {
    await withBlockedWrites(async (block) => {
      const w = composeWorkerFor(handle.db(), {
        audienceCandidates: scriptedSource([[]]),
        jobs: PAGE_OF_TWO,
      });
      const staffUsers = newStaff(w.scripted);
      // at least two RUNNING campaigns ahead of this one: the first campaign page never reaches it
      await running(w.app, inTx, staffUsers);
      await running(w.app, inTx, staffUsers);
      const run = await running(w.app, inTx, staffUsers);
      w.scripted.frequency = UNDECIDED;
      const make = async () => {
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
        return { id: recipient.id, userId };
      };
      // the two oldest CANDIDATEs fill the first page and fail every time
      const stuck = [await make(), await make()];
      const rest = await make();
      for (const r of stuck) await block(r.userId, 'UPDATE');

      const result = await runJob(w, 'evaluate');
      expect(result.outcome).toBe('partial');
      expect((result.summary as { failed: number }).failed).toBeGreaterThanOrEqual(2);
      expect((await w.app.queries.getRecipientStatus(rest.id)).state).toBe('SUPPRESSED');
      for (const r of stuck) {
        expect((await w.app.queries.getRecipientStatus(r.id)).state).toBe('CANDIDATE');
      }
      // the next run reads past them again and still writes nothing for them
      await runJob(w, 'evaluate');
      for (const r of stuck) {
        expect(await readOutboxEvents(handle.db(), { aggregateId: r.id })).toEqual([]);
      }
    });
  });

  test("review finding 4: a database error creating one campaign's candidates is recorded and the run goes on with the next campaign; nothing is paused", async () => {
    await withBlockedWrites(async (block) => {
      const person = { userId: randomUUID(), propertyId: randomUUID() };
      const w = composeWorkerFor(handle.db(), { audienceCandidates: scriptedSource([[person]]) });
      const staffUsers = newStaff(w.scripted);
      w.scripted.reachable(person.userId, person.propertyId);
      w.scripted.frequency = UNDECIDED;
      const failing = await running(w.app, inTx, staffUsers);
      const healthy = await running(w.app, inTx, staffUsers);
      await block(failing.runId, 'INSERT');

      const result = await runJob(w, 'evaluate');
      expect(result.outcome).toBe('partial');
      expect((result.summary as { error_codes: string[] }).error_codes.length).toBeGreaterThan(0);
      expect(await recipientsOf(failing)).toEqual([]);
      expect(await campaignState(w, failing)).toBe('RUNNING');
      const rows = await recipientsOf(healthy);
      expect(rows.map((r) => [r.recipient_user_id, r.state])).toEqual([
        [person.userId, 'SUPPRESSED'],
      ]);
      const warned = w.sink.records.filter((r) => r.message === 'growth job campaign failed');
      expect(warned.length).toBeGreaterThan(0);
      expect(JSON.stringify(warned)).not.toContain(person.userId);
    });
  });
});
