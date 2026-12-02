import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  REGION_ID,
  deferred,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import type {
  FrequencyPolicyAnswer,
  MarketingContactFacts,
  PropertyRegionFacts,
} from '../ports/ports.js';
import {
  DENY,
  type Harness,
  PERMIT,
  type Scheduled,
  type Staff,
  TEST_FRESHNESS,
  TEST_JOB_ACTOR_ID,
  UNDECIDED,
  composeFor,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelope,
  job,
  newStaff,
  running,
  withContext,
} from './application.test-support.js';

/**
 * FIX-GROW-005 plan D-5 to D-8 (requirement steps 2 to 4) on a real PostgreSQL: every path to
 * `SEND_REQUESTED` passes a live consent, preference, suppression and frequency read.
 *
 * - Step 2: a withdrawn consent, a preference switched off or never set, and a suppression (the
 *   FIX-GROW-004 consumers of `CONSENT_WITHDRAWN` and the marketing-off preference change), each
 *   at every point between the evaluation and the send request (before the evaluation, between
 *   the evaluation and the send, and, for a suppression, while the send is between its read and
 *   its commit), ends `SUPPRESSED` with no
 *   `CAMPAIGN_SEND_REQUESTED`.
 * - Step 3: each port's failure (a timeout, an error, a malformed answer) suppresses, at the
 *   evaluation and at the send.
 * - Step 4: no active frequency policy suppresses everyone; a version change applies to the next
 *   evaluation only; every decision's audit row carries the section 14 record.
 *
 * The policy versions are fixtures (`PERMIT`, `DENY`, `TEST_FRESHNESS`), never a founder value.
 */
/** The send's compare-and-set refusal when the recipient moved under it (FIX-GROW-002). */
const CAS_REFUSAL = 'GROWTH_WRITE_CONFLICT';

describe('FIX-GROW-005: consent, port failure and policy batteries', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let h: Harness;
  let people: Staff;
  beforeEach(() => {
    h = composeFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    people = newStaff(h.scripted);
    h.scripted.frequency = PERMIT;
  });

  interface Person {
    readonly id: string;
    readonly userId: string;
    readonly propertyId: string;
  }
  async function recipientOf(run: Scheduled): Promise<Person> {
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
  const state = async (recipientId: string) => {
    const status = await h.app.queries.getRecipientStatus(recipientId);
    return { state: status.state, reason_code: status.reason_code };
  };
  const sendRequests = async (recipientId: string) =>
    (await readOutboxEvents(handle.db(), { aggregateId: recipientId })).filter(
      (row) => row.event_type === 'fixora.growth.campaign_send_requested',
    ).length;
  const contactAs = (p: Person, facts: Partial<MarketingContactFacts>) =>
    h.scripted.contact.set(`${p.userId}/in_app`, {
      consent: 'GRANTED',
      preference: 'ENABLED',
      ...facts,
    });

  test('control: with nothing changed the send is requested and counted (the counts below are live)', async () => {
    const p = await recipientOf(await running(h.app, inTx, people));
    expect((await evaluate(p.id)).data.state).toBe('ELIGIBLE');
    expect((await send(p.id)).data.state).toBe('SEND_REQUESTED');
    expect(await sendRequests(p.id)).toBe(1);
  });

  // Step 2 ----------------------------------------------------------------------------------------

  /** A change of a person's facts, through the port (the live read) or through a suppression. */
  interface Change {
    readonly label: string;
    /** Changes what the next live read answers (the scripted port). */
    readonly apply: (p: Person) => Promise<void>;
    /** The reason the recipient is suppressed under. */
    readonly reason: string;
    /** True when the change is a suppression written by a consumer, not a fact read later. */
    readonly writes: boolean;
  }

  const changes: readonly Change[] = [
    {
      label: 'marketing consent withdrawn (the live read)',
      apply: (p) => {
        contactAs(p, { consent: 'NOT_GRANTED' });
        return Promise.resolve();
      },
      reason: 'CONSENT_NOT_GRANTED',
      writes: false,
    },
    {
      label: 'the in-app preference switched off (the live read)',
      apply: (p) => {
        contactAs(p, { preference: 'DISABLED' });
        return Promise.resolve();
      },
      reason: 'PREFERENCE_OPTED_OUT',
      writes: false,
    },
    {
      label: 'the preference never set (OD-W7-12: off)',
      apply: (p) => {
        contactAs(p, { preference: 'NOT_SET' });
        return Promise.resolve();
      },
      reason: 'PREFERENCE_OPTED_OUT',
      writes: false,
    },
  ];

  for (const change of changes) {
    test(`step 2, before the evaluation: ${change.label} -> SUPPRESSED, no send request`, async () => {
      const p = await recipientOf(await running(h.app, inTx, people));
      await change.apply(p);
      expect((await evaluate(p.id)).data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: change.reason,
      });
      expect((await send(p.id)).outcome).toBe('unchanged');
      expect(await sendRequests(p.id)).toBe(0);
    });

    test(`step 2, between the evaluation and the send: ${change.label} -> SUPPRESSED at the send`, async () => {
      const p = await recipientOf(await running(h.app, inTx, people));
      expect((await evaluate(p.id)).data.state).toBe('ELIGIBLE');
      await change.apply(p);
      expect((await send(p.id)).data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: change.reason,
      });
      expect(await sendRequests(p.id)).toBe(0);
    });
  }

  describe('step 2: a suppression written by the FIX-GROW-004 consumers', () => {
    const suppressions = [
      {
        label: 'CONSENT_WITHDRAWN (marketing)',
        consumer: 'growth.consent-withdrawn',
        event: (p: Person) =>
          envelope('CONSENT_WITHDRAWN', {
            user_id: p.userId,
            household_id: null,
            consent_type: 'marketing',
            scope: 'marketing',
            status: 'withdrawn',
            policy_or_terms_version: 'v1',
            effective_at: '2026-12-01T12:00:00.000Z',
          }),
      },
      {
        label: 'COMMUNICATION_PREFERENCE_CHANGED (marketing switched off)',
        consumer: 'growth.preference-changed',
        event: (p: Person) =>
          envelope('COMMUNICATION_PREFERENCE_CHANGED', {
            user_id: p.userId,
            channel: 'in_app',
            topic: 'marketing',
            enabled: false,
          }),
      },
    ];

    for (const s of suppressions) {
      test(`${s.label} before the evaluation, between the evaluation and the send, and while the send waits on its frequency read: SUPPRESSED, no send request`, async () => {
        const w = composeWorkerFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
        w.scripted.frequency = PERMIT;
        h = w;
        people = newStaff(w.scripted);
        const consumer = consumerNamed(w.worker.consumers, s.consumer);
        const run = await running(w.app, inTx, people);

        // (a) before the evaluation: the CANDIDATE is suppressed by the consumer
        const a = await recipientOf(run);
        await deliver(handle.db(), consumer, s.event(a));
        expect((await state(a.id)).state).toBe('SUPPRESSED');
        expect((await evaluate(a.id)).outcome).toBe('unchanged');

        // (b) between the evaluation and the send: the ELIGIBLE recipient is suppressed
        const b = await recipientOf(run);
        expect((await evaluate(b.id)).data.state).toBe('ELIGIBLE');
        await deliver(handle.db(), consumer, s.event(b));
        expect((await state(b.id)).state).toBe('SUPPRESSED');
        expect((await send(b.id)).outcome).toBe('unchanged');

        // (c) during the send: the consumer commits while the send waits on Trust & Risk; the
        // send's compare-and-set then finds the recipient moved and commits nothing
        const c = await recipientOf(run);
        expect((await evaluate(c.id)).data.state).toBe('ELIGIBLE');
        const gate = deferred();
        const reached = deferred();
        // the send has loaded the recipient ELIGIBLE and reads the contact port: it then waits
        w.scripted.onContactRead = () => {
          reached.resolve();
        };
        w.scripted.frequency = gate.promise.then(() => PERMIT);
        const sending = rejection(send(c.id));
        await reached.promise;
        await deliver(handle.db(), consumer, s.event(c));
        gate.resolve();
        const outcome = (await sending) as { code?: string };
        w.scripted.onContactRead = undefined;
        expect(outcome.code).toBe(CAS_REFUSAL);
        expect((await state(c.id)).state).toBe('SUPPRESSED');

        for (const p of [a, b, c]) expect(await sendRequests(p.id)).toBe(0);
      });
    }
  });

  // Step 3 ----------------------------------------------------------------------------------------

  const timeout = () =>
    Object.assign(new Error('timeout exceeded when trying to connect'), { code: 'ETIMEDOUT' });
  type Break = (p: Person) => void;
  const portFailures: readonly {
    readonly port: string;
    readonly mode: string;
    readonly apply: Break;
    readonly reason: string;
    readonly atSend: boolean;
  }[] = [
    {
      port: 'contact',
      mode: 'timeout',
      apply: (p) => h.scripted.contact.set(`${p.userId}/in_app`, timeout()),
      reason: 'CONSENT_UNKNOWN',
      atSend: true,
    },
    {
      port: 'contact',
      mode: 'error',
      apply: (p) => h.scripted.contact.set(`${p.userId}/in_app`, new Error('identity down')),
      reason: 'CONSENT_UNKNOWN',
      atSend: true,
    },
    {
      port: 'contact',
      mode: 'malformed answer',
      apply: (p) =>
        h.scripted.contact.set(`${p.userId}/in_app`, {
          consent: 'GRANTED',
          preference: 'MAYBE',
        } as never),
      reason: 'CONSENT_UNKNOWN',
      atSend: true,
    },
    {
      port: 'contact',
      mode: 'an answer of undefined',
      apply: (p) =>
        h.scripted.contact.set(
          `${p.userId}/in_app`,
          Promise.resolve(undefined) as unknown as Promise<MarketingContactFacts>,
        ),
      reason: 'CONSENT_UNKNOWN',
      atSend: true,
    },
    {
      port: 'contact',
      mode: 'an answer of null',
      apply: (p) =>
        h.scripted.contact.set(
          `${p.userId}/in_app`,
          Promise.resolve(null) as unknown as Promise<MarketingContactFacts>,
        ),
      reason: 'CONSENT_UNKNOWN',
      atSend: true,
    },
    {
      port: 'contact',
      mode: 'an answer that is not an object',
      apply: (p) =>
        h.scripted.contact.set(
          `${p.userId}/in_app`,
          Promise.resolve('GRANTED') as unknown as Promise<MarketingContactFacts>,
        ),
      reason: 'CONSENT_UNKNOWN',
      atSend: true,
    },
    {
      port: 'region',
      mode: 'timeout',
      apply: (p) => h.scripted.region.set(p.propertyId, timeout()),
      reason: 'ELIGIBILITY_UNKNOWN',
      atSend: false,
    },
    {
      port: 'region',
      mode: 'error',
      apply: (p) => h.scripted.region.set(p.propertyId, new Error('home down')),
      reason: 'ELIGIBILITY_UNKNOWN',
      atSend: false,
    },
    {
      port: 'region',
      mode: 'malformed answer',
      apply: (p) =>
        h.scripted.region.set(p.propertyId, {
          serviceRegionId: REGION_ID,
          regionOpen: 'yes',
          archived: false,
        } as never),
      reason: 'ELIGIBILITY_UNKNOWN',
      atSend: false,
    },
    {
      port: 'region',
      mode: 'an answer of null',
      apply: (p) =>
        h.scripted.region.set(
          p.propertyId,
          Promise.resolve(null) as unknown as Promise<PropertyRegionFacts | undefined>,
        ),
      reason: 'ELIGIBILITY_UNKNOWN',
      atSend: false,
    },
    {
      port: 'frequency',
      mode: 'an answer of null',
      apply: () => {
        h.scripted.frequency = Promise.resolve(null) as unknown as Promise<FrequencyPolicyAnswer>;
      },
      reason: 'FREQUENCY_DECISION_UNKNOWN',
      atSend: true,
    },
    {
      port: 'frequency',
      mode: 'timeout',
      apply: () => {
        h.scripted.frequency = timeout();
      },
      reason: 'FREQUENCY_DECISION_UNKNOWN',
      atSend: true,
    },
    {
      port: 'frequency',
      mode: 'error',
      apply: () => {
        h.scripted.frequency = new Error('risk down');
      },
      reason: 'FREQUENCY_DECISION_UNKNOWN',
      atSend: true,
    },
    {
      port: 'frequency',
      mode: 'malformed answer',
      apply: () => {
        h.scripted.frequency = { ...PERMIT, decision: 'ALLOW' } as never;
      },
      reason: 'FREQUENCY_DECISION_UNKNOWN',
      atSend: true,
    },
    {
      port: 'frequency',
      mode: 'a version that is not a positive integer',
      apply: () => {
        h.scripted.frequency = { ...PERMIT, policyVersion: 0 } as never;
      },
      reason: 'FREQUENCY_DECISION_UNKNOWN',
      atSend: true,
    },
  ];

  for (const f of portFailures) {
    test(`step 3, at the evaluation: the ${f.port} port, ${f.mode} -> SUPPRESSED ${f.reason}`, async () => {
      const p = await recipientOf(await running(h.app, inTx, people));
      f.apply(p);
      expect((await evaluate(p.id)).data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: f.reason,
      });
      expect(await sendRequests(p.id)).toBe(0);
    });
    if (f.atSend) {
      test(`step 3, at the send: the ${f.port} port, ${f.mode} -> SUPPRESSED ${f.reason}`, async () => {
        const p = await recipientOf(await running(h.app, inTx, people));
        expect((await evaluate(p.id)).data.state).toBe('ELIGIBLE');
        f.apply(p);
        expect((await send(p.id)).data).toMatchObject({
          state: 'SUPPRESSED',
          reason_code: f.reason,
        });
        expect(await sendRequests(p.id)).toBe(0);
      });
    }
  }

  // Step 4 ----------------------------------------------------------------------------------------

  test('step 4: with no active frequency policy (OD-W9-05) everyone is suppressed and nothing is sent', async () => {
    h.scripted.frequency = UNDECIDED;
    const run = await running(h.app, inTx, people);
    const everyone = [await recipientOf(run), await recipientOf(run), await recipientOf(run)];
    for (const p of everyone) {
      expect((await evaluate(p.id)).data).toMatchObject({
        state: 'SUPPRESSED',
        reason_code: 'FREQUENCY_POLICY_UNDECIDED',
      });
      expect(await sendRequests(p.id)).toBe(0);
    }
  });

  test('step 4: no active frequency policy at the send suppresses an ELIGIBLE recipient', async () => {
    const p = await recipientOf(await running(h.app, inTx, people));
    expect((await evaluate(p.id)).data.state).toBe('ELIGIBLE');
    h.scripted.frequency = UNDECIDED;
    expect((await send(p.id)).data).toMatchObject({
      state: 'SUPPRESSED',
      reason_code: 'FREQUENCY_POLICY_UNDECIDED',
    });
    expect(await sendRequests(p.id)).toBe(0);
  });

  test('step 4: a DENY at the send suppresses an ELIGIBLE recipient', async () => {
    const p = await recipientOf(await running(h.app, inTx, people));
    expect((await evaluate(p.id)).data.state).toBe('ELIGIBLE');
    h.scripted.frequency = DENY;
    expect((await send(p.id)).data.state).toBe('SUPPRESSED');
    expect(await sendRequests(p.id)).toBe(0);
  });

  /** A test PERMIT under a fixture version (never a founder value). */
  const decided = (policyVersion: number, decisionId: string) =>
    Object.freeze({
      kind: 'DECIDED' as const,
      decision: 'PERMIT' as const,
      policyName: 'growth.promotional-frequency',
      policyVersion,
      decisionId,
    });

  const policyRecordOf = async (recipientId: string) =>
    (await readAuditEvents(handle.db(), { actorId: TEST_JOB_ACTOR_ID }))
      .filter((row) => row.resource_id === recipientId)
      .map((row) => ({
        action: row.action,
        resource: `${String(row.resource_type)}:${String(row.resource_id)}`,
        after: row.after_summary as Record<string, unknown>,
      }));

  test('step 4: a policy version change applies to the next decision only; earlier records keep their version', async () => {
    const run = await running(h.app, inTx, people);
    const first = await recipientOf(run);
    const second = await recipientOf(run);
    h.scripted.frequency = decided(1, randomUUID());
    expect((await evaluate(first.id)).data.state).toBe('ELIGIBLE');
    // the version changes after the first decision
    const v2 = decided(2, randomUUID());
    h.scripted.frequency = v2;
    expect((await evaluate(second.id)).data.state).toBe('ELIGIBLE');
    expect((await send(first.id)).data.state).toBe('SEND_REQUESTED');

    const firstRows = await policyRecordOf(first.id);
    const versions = (rows: typeof firstRows) =>
      rows.map((r) => [
        r.action,
        (r.after.frequency_policy as { policy_version: number }).policy_version,
      ]);
    // the evaluation kept version 1; the send, the next decision, used version 2
    expect(versions(firstRows)).toEqual([
      ['growth.recipient.mark_eligible', 1],
      ['growth.recipient.request_send', 2],
    ]);
    expect(versions(await policyRecordOf(second.id))).toEqual([
      ['growth.recipient.mark_eligible', 2],
    ]);
  });

  test('step 4: every decision record carries the section 14 fields (name, version, subject, decision, reason, evaluated at)', async () => {
    const run = await running(h.app, inTx, people);
    const permitted = await recipientOf(run);
    const denied = await recipientOf(run);
    expect((await evaluate(permitted.id)).data.state).toBe('ELIGIBLE');
    await send(permitted.id);
    h.scripted.frequency = DENY;
    await evaluate(denied.id);
    h.scripted.frequency = UNDECIDED;
    const undecided = await recipientOf(run);
    await evaluate(undecided.id);

    const rows = [
      ...(await policyRecordOf(permitted.id)),
      ...(await policyRecordOf(denied.id)),
      ...(await policyRecordOf(undecided.id)),
    ];
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      // subject: the audit resource is the recipient decided
      expect(row.resource).toMatch(/^campaign_recipient:/);
      const record = row.after.frequency_policy as Record<string, unknown>;
      expect(Object.keys(record).sort()).toEqual([
        'decision',
        'decision_id',
        'evaluated_at',
        'policy_name',
        'policy_version',
      ]);
      expect(record.policy_name).toBe('growth.promotional-frequency');
      expect(Number.isFinite(Date.parse(record.evaluated_at as string))).toBe(true);
      expect(['PERMIT', 'DENY', 'UNDECIDED']).toContain(record.decision);
      expect('reason_code' in row.after).toBe(true);
      expect(
        row.after.consent_checked_at === null || typeof row.after.consent_checked_at === 'string',
      ).toBe(true);
    }
    const decisions = rows.map((r) => [
      (r.after.frequency_policy as { decision: string }).decision,
      r.after.reason_code,
    ]);
    expect(decisions).toEqual([
      ['PERMIT', null],
      ['PERMIT', null],
      ['DENY', 'FREQUENCY_LIMIT_REACHED'],
      ['UNDECIDED', 'FREQUENCY_POLICY_UNDECIDED'],
    ]);
  });
});
