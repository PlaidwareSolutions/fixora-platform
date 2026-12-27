import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { RECIPIENT_STATES } from '../../domain/value-objects/vocabulary.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  REGION_ID,
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  DENY,
  type Harness,
  PERMIT,
  REASON,
  type Scheduled,
  type Staff,
  TEST_FRESHNESS,
  TEST_JOB_ACTOR_ID,
  UNDECIDED,
  composeFor,
  job,
  newStaff,
  running,
  scheduled,
  staff,
  withContext,
} from './application.test-support.js';

/**
 * FIX-GROW-002 recipient commands on a real PostgreSQL (plan D-10 to D-13): every fact is read live
 * through a port in the command; any failure or unknown answer suppresses (specification section
 * 17); a consent withdrawn between the evaluation and the send request suppresses (invariant 2);
 * with no freshness bound (G-GROW-003-1) no send is requested and the recipient stays ELIGIBLE;
 * while OD-W9-05 is undecided every recipient that reaches the frequency step is suppressed.
 */
describe('FIX-GROW-002: the recipient commands', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let h: Harness;
  let people: Staff;

  const setUp = (options: Parameters<typeof composeFor>[1] = {}) => {
    h = composeFor(handle.db(), options);
    people = newStaff(h.scripted);
  };
  beforeEach(() => {
    setUp();
  });

  async function recipientOf(run: Scheduled, reachable = true) {
    const userId = randomUUID();
    const propertyId = randomUUID();
    if (reachable) h.scripted.reachable(userId, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.runId,
        recipientUserId: userId,
        propertyId,
      }),
    );
    return { id: recipient.id, userId, propertyId };
  }

  const evaluate = (recipientId: string, actor: unknown = job) =>
    inTx((tx) =>
      h.app.commands.evaluateRecipient(tx, { actor, recipientId, operationId: randomUUID() }),
    );
  const send = (recipientId: string) =>
    inTx((tx) =>
      h.app.commands.requestCampaignSend(tx, {
        actor: job,
        recipientId,
        operationId: randomUUID(),
      }),
    );

  describe('EvaluateRecipient', () => {
    test('review m-7: a campaign that is not RUNNING decides nobody; no port is read', async () => {
      const r = await recipientOf(await scheduled(h.app, inTx, people));
      h.scripted.calls.length = 0;
      const error = await appRejection(evaluate(r.id));
      expect(error.code).toBe('GROWTH_CAMPAIGN_NOT_RUNNING');
      expect(error.details).toEqual({ state: 'SCHEDULED' });
      expect(h.scripted.calls).toEqual([]);
      expect((await h.app.queries.getRecipientStatus(r.id)).state).toBe('CANDIDATE');
    });

    test('review m-7: a paused campaign decides nobody', async () => {
      const run = await running(h.app, inTx, people);
      const r = await recipientOf(run);
      await inTx((tx) =>
        h.app.commands.pauseCampaign(tx, {
          actor: staff(people.approver),
          campaignId: run.campaignId,
          expectedVersion: run.version,
          reason: REASON,
        }),
      );
      h.scripted.calls.length = 0;
      expect((await appRejection(evaluate(r.id))).code).toBe('GROWTH_CAMPAIGN_NOT_RUNNING');
      expect(h.scripted.calls).toEqual([]);
      expect((await h.app.queries.getRecipientStatus(r.id)).state).toBe('CANDIDATE');
    });

    test('OD-W9-05 undecided: a reachable recipient is SUPPRESSED, frequency policy undecided', async () => {
      const r = await recipientOf(await running(h.app, inTx, people));
      h.scripted.frequency = UNDECIDED;
      const result = await evaluate(r.id);
      expect(result.data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: 'FREQUENCY_POLICY_UNDECIDED',
      });
      const [row] = await readAuditEvents(handle.db(), { actorId: TEST_JOB_ACTOR_ID }).then((a) =>
        a.filter((e) => e.resource_id === r.id),
      );
      expect(row).toMatchObject({
        actor_type: 'system',
        action: 'growth.recipient.suppress_recipient',
        resource_type: 'campaign_recipient',
      });
      expect(row?.after_summary).toMatchObject({
        state: 'SUPPRESSED',
        frequency_policy: { policy_name: 'growth.promotional-frequency', decision: 'UNDECIDED' },
      });
      // the person and the property are not in the audit row or any log line
      const text = JSON.stringify([row, h.sink.records]);
      expect(text).not.toContain(r.userId);
      expect(text).not.toContain(r.propertyId);
      expect(text).not.toContain(REGION_ID);
    });

    test('with a test PERMIT decision the recipient is ELIGIBLE; the reads go through every port', async () => {
      const r = await recipientOf(await running(h.app, inTx, people));
      h.scripted.frequency = PERMIT;
      h.scripted.calls.length = 0;
      expect((await evaluate(r.id)).data.state).toBe('ELIGIBLE');
      expect(h.scripted.calls).toEqual(['region', 'contact:in_app', 'frequency']);
      expect(h.scripted.frequencyRequests[0]).toMatchObject({
        subject: { type: 'campaign_recipient', id: r.id },
        actor: { type: 'system', id: TEST_JOB_ACTOR_ID },
      });
    });

    test('a DENY decision suppresses (frequency limit reached)', async () => {
      const r = await recipientOf(await running(h.app, inTx, people));
      h.scripted.frequency = DENY;
      expect((await evaluate(r.id)).data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: 'FREQUENCY_LIMIT_REACHED',
      });
    });

    test('a property outside the region is INELIGIBLE; consent is then not read', async () => {
      const r = await recipientOf(await running(h.app, inTx, people));
      h.scripted.region.set(r.propertyId, {
        serviceRegionId: randomUUID(),
        regionOpen: true,
        archived: false,
      });
      h.scripted.calls.length = 0;
      expect((await evaluate(r.id)).data).toMatchObject({
        state: 'INELIGIBLE',
        reason_code: 'OUTSIDE_AUDIENCE',
      });
      expect(h.scripted.calls).toEqual(['region']);
    });

    const failures: readonly [
      string,
      (r: { userId: string; propertyId: string }) => void,
      string,
    ][] = [
      [
        'the region read fails',
        (r) => h.scripted.region.set(r.propertyId, new Error('home down')),
        'ELIGIBILITY_UNKNOWN',
      ],
      [
        'the property is unknown',
        (r) => h.scripted.region.delete(r.propertyId),
        'ELIGIBILITY_UNKNOWN',
      ],
      [
        'the contact read fails',
        (r) => h.scripted.contact.set(`${r.userId}/in_app`, new Error('identity down')),
        'CONSENT_UNKNOWN',
      ],
      [
        'the contact answer has an unknown shape',
        (r) =>
          h.scripted.contact.set(`${r.userId}/in_app`, {
            consent: 'MAYBE',
            preference: 'ENABLED',
          } as never),
        'CONSENT_UNKNOWN',
      ],
      [
        'consent is not granted',
        (r) =>
          h.scripted.contact.set(`${r.userId}/in_app`, {
            consent: 'NOT_GRANTED',
            preference: 'ENABLED',
          }),
        'CONSENT_NOT_GRANTED',
      ],
      [
        'the preference is not set (OD-W7-12: off)',
        (r) =>
          h.scripted.contact.set(`${r.userId}/in_app`, {
            consent: 'GRANTED',
            preference: 'NOT_SET',
          }),
        'PREFERENCE_OPTED_OUT',
      ],
      [
        'the frequency evaluation fails',
        () => {
          h.scripted.frequency = new Error('risk down');
        },
        'FREQUENCY_DECISION_UNKNOWN',
      ],
    ];
    for (const [label, breakIt, reason] of failures) {
      test(`fail closed: ${label} -> SUPPRESSED ${reason}`, async () => {
        const r = await recipientOf(await running(h.app, inTx, people));
        h.scripted.frequency = PERMIT;
        breakIt(r);
        expect((await evaluate(r.id)).data).toMatchObject({
          state: 'SUPPRESSED',
          reason_code: reason,
        });
      });
    }

    test('a retried evaluation answers the committed result and writes nothing', async () => {
      const r = await recipientOf(await running(h.app, inTx, people));
      const first = await evaluate(r.id);
      const again = await evaluate(r.id);
      expect(again.outcome).toBe('unchanged');
      expect(again.data).toEqual(first.data);
      const rows = (await readAuditEvents(handle.db(), { actorId: TEST_JOB_ACTOR_ID })).filter(
        (e) => e.resource_id === r.id,
      );
      expect(rows).toHaveLength(1);
    });

    test('a staff user may run it too; an unregistered system actor is refused by the audit writer', async () => {
      const r = await recipientOf(await running(h.app, inTx, people));
      expect((await evaluate(r.id, staff(people.approver))).data.state).toBe('SUPPRESSED');
      const other = await recipientOf(await running(h.app, inTx, people));
      await expect(evaluate(other.id, { type: 'system', actorId: randomUUID() })).rejects.toThrow();
      expect((await h.app.queries.getRecipientStatus(other.id)).state).toBe('CANDIDATE');
    });
  });

  describe('RequestCampaignSend (invariant 2)', () => {
    async function eligible() {
      const run = await running(h.app, inTx, people);
      const r = await recipientOf(run);
      h.scripted.frequency = PERMIT;
      expect((await evaluate(r.id)).data.state).toBe('ELIGIBLE');
      h.scripted.calls.length = 0;
      return { run, r };
    }

    test('G-GROW-003-1 undecided: no send is requested and the recipient stays ELIGIBLE', async () => {
      const { r } = await eligible();
      const error = await appRejection(send(r.id));
      expect(error.code).toBe('GROWTH_SEND_NOT_PERMITTED');
      expect(error.details).toEqual({ reason: 'CONSENT_FRESHNESS_UNDECIDED' });
      // review m-7: refused before any port read
      expect(h.scripted.calls).toEqual([]);
      expect((await h.app.queries.getRecipientStatus(r.id)).state).toBe('ELIGIBLE');
    });

    test('with a test bound: the send is requested after a fresh read; consent checked recorded', async () => {
      setUp({ consentFreshness: TEST_FRESHNESS });
      const { r } = await eligible();
      const result = await send(r.id);
      expect(result.data.state).toBe('SEND_REQUESTED');
      expect(result.data.consent_checked_at).not.toBeNull();
      expect(h.scripted.calls).toEqual(['contact:in_app', 'frequency']);
    });

    test('a consent withdrawn after the evaluation suppresses at the send', async () => {
      setUp({ consentFreshness: TEST_FRESHNESS });
      const { r } = await eligible();
      h.scripted.contact.set(`${r.userId}/in_app`, {
        consent: 'NOT_GRANTED',
        preference: 'ENABLED',
      });
      expect((await send(r.id)).data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: 'CONSENT_NOT_GRANTED',
      });
    });

    test('a contact read that fails at the send suppresses', async () => {
      setUp({ consentFreshness: TEST_FRESHNESS });
      const { r } = await eligible();
      h.scripted.contact.set(`${r.userId}/in_app`, new Error('identity down'));
      expect((await send(r.id)).data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: 'CONSENT_UNKNOWN',
      });
    });

    describe('FIX-VS-011: the reads take longer than the freshness bound allows', () => {
      /** The policy read takes longer than the bound: the first time, or every time. */
      async function slowPolicy(slowReads: number, onSlow: (userId: string) => void) {
        let ahead = 0;
        setUp({
          consentFreshness: TEST_FRESHNESS,
          clock: () => new Date(Date.now() + ahead),
        });
        const { r } = await eligible();
        let reads = 0;
        Object.defineProperty(h.scripted, 'frequency', {
          get: () => {
            reads += 1;
            if (reads <= slowReads) {
              ahead += TEST_FRESHNESS.maxReadAgeMs + 1;
              onSlow(r.userId);
            }
            return PERMIT;
          },
        });
        return r;
      }

      test('the consent is read again, and a withdrawal in between suppresses', async () => {
        const r = await slowPolicy(1, (userId) => {
          h.scripted.contact.set(`${userId}/in_app`, {
            consent: 'NOT_GRANTED',
            preference: 'ENABLED',
          });
        });
        expect((await send(r.id)).data).toMatchObject({
          state: 'SUPPRESSED',
          reason_code: 'CONSENT_NOT_GRANTED',
        });
        expect(h.scripted.calls.filter((c) => c === 'contact:in_app')).toHaveLength(2);
      });

      test('a second read that is too old as well sends nothing: refused, still ELIGIBLE', async () => {
        const r = await slowPolicy(9, () => undefined);
        expect((await appRejection(send(r.id))).details).toMatchObject({
          precondition: 'CONSENT_READ_STALE',
        });
        expect((await h.app.queries.getRecipientStatus(r.id)).state).toBe('ELIGIBLE');
      });
    });

    test('review m-3: a pause started during the port reads waits for the send request to commit', async () => {
      setUp({ consentFreshness: TEST_FRESHNESS });
      const { run, r } = await eligible();
      let pause: Promise<unknown> | undefined;
      let pauseSettled = false;
      h.scripted.onContactRead = () => {
        h.scripted.onContactRead = undefined;
        pause = inTx((tx) =>
          h.app.commands.pauseCampaign(tx, {
            actor: staff(people.approver),
            campaignId: run.campaignId,
            expectedVersion: run.version,
            reason: REASON,
          }),
        ).finally(() => {
          pauseSettled = true;
        });
      };
      // the pause gets every chance to run while the send's port reads are in flight
      h.scripted.frequency = new Promise((resolve) => {
        setTimeout(() => {
          resolve(PERMIT);
        }, 300);
      });
      const result = await send(r.id);
      expect(pauseSettled).toBe(false);
      expect(result.data.state).toBe('SEND_REQUESTED');
      await pause;
      expect((await h.app.queries.getCampaign(run.campaignId)).state).toBe('PAUSED');
    });

    test('no send is requested once the campaign is paused', async () => {
      setUp({ consentFreshness: TEST_FRESHNESS });
      const { run, r } = await eligible();
      await inTx((tx) =>
        h.app.commands.pauseCampaign(tx, {
          actor: staff(people.approver),
          campaignId: run.campaignId,
          expectedVersion: run.version,
          reason: REASON,
        }),
      );
      await expect(send(r.id)).rejects.toThrow();
      expect((await h.app.queries.getRecipientStatus(r.id)).state).toBe('ELIGIBLE');
    });
  });

  test('RecordCampaignConversion is refused under OD-W9-10 and writes nothing', async () => {
    const r = await recipientOf(await running(h.app, inTx, people));
    const error = await appRejection(
      inTx((tx) =>
        h.app.commands.recordCampaignConversion(tx, {
          actor: job,
          recipientId: r.id,
          operationId: randomUUID(),
          sourceEventId: randomUUID(),
          sourceEventType: 'WORK_COMPLETED',
          occurredAt: new Date(),
        }),
      ),
    );
    expect(['GROWTH_ATTRIBUTION_RULE_UNDECIDED', 'GROWTH_INVALID_STATE_TRANSITION']).toContain(
      error.code,
    );
    expect((await h.app.queries.getAttribution(r.id)).attributions).toEqual([]);
  });

  test('GetCampaignRun counts every recipient state', async () => {
    const run = await running(h.app, inTx, people);
    const a = await recipientOf(run);
    await recipientOf(run);
    await evaluate(a.id);
    const view = await h.app.queries.getCampaignRun(run.runId);
    expect(view.recipient_counts).toMatchObject({ CANDIDATE: 1, SUPPRESSED: 1, ELIGIBLE: 0 });
    expect(Object.keys(view.recipient_counts).sort()).toEqual([...RECIPIENT_STATES].sort());
  });

  test('the queries refuse a malformed id and answer not found for an unknown one', async () => {
    const q = h.app.queries;
    expect((await appRejection(q.getCampaign('x'))).code).toBe('GROWTH_REQUEST_INVALID');
    expect((await appRejection(q.getCampaign(randomUUID()))).code).toBe(
      'GROWTH_CAMPAIGN_NOT_FOUND',
    );
    expect((await appRejection(q.getCampaignRun(randomUUID()))).code).toBe(
      'GROWTH_CAMPAIGN_RUN_NOT_FOUND',
    );
    expect((await appRejection(q.getRecipientStatus(randomUUID()))).code).toBe(
      'GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND',
    );
    expect((await appRejection(q.getSegment(randomUUID()))).code).toBe('GROWTH_SEGMENT_NOT_FOUND');
    expect((await appRejection(q.getLifecycleState(randomUUID()))).code).toBe(
      'GROWTH_LIFECYCLE_STATE_NOT_FOUND',
    );
  });
});
