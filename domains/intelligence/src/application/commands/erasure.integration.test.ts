import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES, OPERATIONAL_EVENT_COUNTS } from '../../contracts/events.js';
import type { ErasureIntent } from '../../domain/aggregates/model.js';
import { erasureRepository } from '../../infrastructure/repositories/erasure-repository.js';
import { evaluationLinkRepository } from '../../infrastructure/repositories/evaluation-link-repository.js';
import { evaluationRepository } from '../../infrastructure/repositories/evaluation-repository.js';
import { projectionRepository } from '../../infrastructure/repositories/projection-repository.js';
import {
  connectTestDatabase,
  newId,
  newPrediction,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/intelligence.test-support.js';
import {
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  deliver,
  envelopeOf,
  withContext,
} from './application.test-support.js';
import { ACCOUNT_SOURCE_DOMAIN, ERASURE_CONSUMERS } from './erasure-consumers.js';
import { ERASURE_HARD_DELETE_ACTOR, resweepHorizonMs } from './erasure-pass.js';
import { EVALUATION_CONSUMERS } from './evaluation-consumers.js';

/**
 * FIX-INT-004 against a real PostgreSQL (plan D-13; ADR-0017; OD-W9-21 A): the four erasure
 * consumers and the hard-delete pass over the composed worker. Each test uses a fresh person and
 * account intent; the pass is global, so a test asserts over its own person only.
 */
const T = CONSUMED_EVENT_TYPES;
const C = ERASURE_CONSUMERS;
const START = new Date('2026-12-10T12:00:00.000Z');
const WINDOW_ENDS = new Date('2026-12-20T00:00:00.000Z');
const DECIDED = new Date('2026-12-10T13:00:00.000Z');

describe('FIX-INT-004: the ADR-0017 erasure participant', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let h: WorkerHarness;
  beforeAll(() => {
    h = composeWorkerFor(db(), { now: START });
  });

  const run = <R>(work: (tx: Transaction) => Promise<R>) => withContext(() => inTx(work));
  const send = async (
    list: 'erasureConsumers' | 'evaluationConsumers',
    name: string,
    envelope: ReturnType<typeof envelopeOf>,
  ) => {
    const outcome = await deliver(db(), consumerNamed(h.worker[list], name), envelope);
    return outcome.outcome === 'applied' ? outcome.result : 'duplicate';
  };
  const erase = (name: string, envelope: ReturnType<typeof envelopeOf>) =>
    send('erasureConsumers', name, envelope);
  const pass = () => withContext(() => h.worker.runErasureHardDeletePass({ batchSize: 100 }));

  /** A person, their account intent and the protocol's events. */
  function person() {
    const userId = newId();
    const accountIntentId = newId();
    return {
      userId,
      accountIntentId,
      due: () =>
        envelopeOf({
          eventType: T.USER_DELETION_DUE,
          payload: { user_id: userId, effective_at: START.toISOString() },
        }),
      requested: (generation = 1, user = userId) =>
        envelopeOf({
          eventType: T.ACCOUNT_ERASURE_REQUESTED,
          payload: {
            intent_id: accountIntentId,
            generation,
            user_id: user,
            requested_at: START.toISOString(),
          },
        }),
      cleared: (generation = 1, sourceDomain = ACCOUNT_SOURCE_DOMAIN) =>
        envelopeOf({
          eventType: T.TRUST_RISK_DELETION_CLEARED,
          payload: {
            intent_id: accountIntentId,
            generation,
            source_domain: sourceDomain,
            decided_at: DECIDED.toISOString(),
            window_ends_at: WINDOW_ENDS.toISOString(),
          },
        }),
      vetoed: (generation = 1, sourceDomain = ACCOUNT_SOURCE_DOMAIN) =>
        envelopeOf({
          eventType: T.TRUST_RISK_DELETION_VETOED,
          payload: {
            intent_id: accountIntentId,
            generation,
            source_domain: sourceDomain,
            decided_at: DECIDED.toISOString(),
          },
        }),
    };
  }
  type Person = ReturnType<typeof person>;
  const intentOf = async (p: Person): Promise<ErasureIntent> => {
    const found = await run((tx) =>
      erasureRepository.findIntentByAccountIntent(tx, p.accountIntentId),
    );
    if (found === undefined) throw new Error('no tombstone');
    return found;
  };
  const tombstoned = (p: Person) => run((tx) => erasureRepository.hasErasureIntent(tx, p.userId));
  const auditsOf = async (key: string, intentId: string) =>
    (await readAuditEvents(db(), { actorId: systemActorId(key) }))
      .filter((a) => a.resource_id === intentId)
      .map((a) => [a.action, a.before_summary, a.after_summary]);
  /** An evaluation record and its case link of the person, written as the consumers write them. */
  async function records(p: Person) {
    const diagnosticCaseId = newId();
    const prediction = newPrediction({ diagnosticCaseId, subjectUserId: p.userId });
    await run(async (tx) => {
      await evaluationRepository.recordPrediction(tx, prediction);
      await evaluationLinkRepository.recordLink(tx, {
        linkKind: 'DIAGNOSTIC_CASE',
        referenceId: diagnosticCaseId,
        diagnosticCaseId,
        subjectUserId: p.userId,
        sourceEventId: newId(),
        consentCheckedAt: START,
      });
    });
    return {
      count: () =>
        run(async (tx) => ({
          evaluations: (await evaluationRepository.listEvaluationsOfCase(tx, diagnosticCaseId))
            .length,
          link:
            (await evaluationLinkRepository.findLink(tx, 'DIAGNOSTIC_CASE', diagnosticCaseId)) !==
            undefined,
        })),
    };
  }
  const outOfOrder = async (promise: Promise<unknown>) => {
    const error = await rejection(promise);
    return isAppError(error) ? [error.code, error.retryable] : String(error);
  };

  test('the four consumers, each with its registered event type', () => {
    expect(h.worker.erasureConsumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      [C.deletionDue, T.USER_DELETION_DUE, [1]],
      [C.erasureRequested, T.ACCOUNT_ERASURE_REQUESTED, [1]],
      [C.cleared, T.TRUST_RISK_DELETION_CLEARED, [1]],
      [C.vetoed, T.TRUST_RISK_DELETION_VETOED, [1]],
    ]);
  });

  test('the whole protocol: due, linked, cleared, then deleted only once the window has passed; every step audited without the person', async () => {
    h.now = START;
    const p = person();
    const held = await records(p);
    expect(await erase(C.deletionDue, p.due())).toBe('applied');
    expect(await tombstoned(p)).toBe(true);
    // a second USER_DELETION_DUE finds the open tombstone
    expect(await erase(C.deletionDue, p.due())).toBe('skipped');
    expect(await erase(C.erasureRequested, p.requested())).toBe('applied');
    expect(await erase(C.erasureRequested, p.requested())).toBe('skipped');
    const linked = await intentOf(p);
    expect(linked).toMatchObject({
      userId: p.userId,
      phase: 'REQUESTED',
      generation: 1,
      requestedAt: START,
      erasableFrom: null,
    });

    // nothing is deleted before Trust & Risk has answered
    await pass();
    expect(await held.count()).toEqual({ evaluations: 1, link: true });

    expect(await erase(C.cleared, p.cleared())).toBe('applied');
    expect(await erase(C.cleared, p.cleared())).toBe('skipped');
    expect(await intentOf(p)).toMatchObject({
      phase: 'CLEARED',
      erasableFrom: WINDOW_ENDS,
      decidedAt: DECIDED,
      deletedAt: null,
    });
    // cleared, but the window has not passed
    await pass();
    expect(await held.count()).toEqual({ evaluations: 1, link: true });
    expect((await intentOf(p)).phase).toBe('CLEARED');

    h.now = new Date(WINDOW_ENDS.getTime() + 1);
    expect(await pass()).toMatchObject({ erased: 1, retained: 0 });
    expect(await held.count()).toEqual({ evaluations: 0, link: false });
    expect(await intentOf(p)).toMatchObject({ phase: 'DELETED', deletedAt: h.now });
    // done once
    expect(await pass()).toEqual({ erased: 0, retained: 0, swept: 0, resweepFailed: 0 });

    const id = linked.id;
    const audits = [
      ...(await auditsOf(C.deletionDue, id)),
      ...(await auditsOf(C.erasureRequested, id)),
      ...(await auditsOf(C.cleared, id)),
      ...(await auditsOf(ERASURE_HARD_DELETE_ACTOR, id)),
    ];
    expect(audits).toEqual([
      ['intelligence.erasure.requested', null, { phase: 'REQUESTED', generation: 1 }],
      [
        'intelligence.erasure.linked',
        { phase: 'REQUESTED' },
        { phase: 'REQUESTED', generation: 1 },
      ],
      ['intelligence.erasure.cleared', { phase: 'REQUESTED' }, { phase: 'CLEARED', generation: 1 }],
      [
        'intelligence.erasure.deleted',
        { phase: 'CLEARED' },
        {
          phase: 'DELETED',
          model_evaluations: 1,
          evaluation_links: 1,
          analytics_facts: 0,
          metric_value_sources: 0,
          experiment_assignments: 0,
        },
      ],
    ]);
    expect(JSON.stringify(audits)).not.toContain(p.userId);
    // a late event of the protocol for a deleted tombstone changes nothing
    expect([
      await erase(C.erasureRequested, p.requested(2)),
      await erase(C.vetoed, p.vetoed()),
      await erase(C.cleared, { ...p.cleared(), event_id: newId() }),
    ]).toEqual(['skipped', 'skipped', 'skipped']);
    expect((await intentOf(p)).phase).toBe('DELETED');
  });

  test('G-COM-005-62: a pass that waits too long for the projection counts the person as kept, and the next pass deletes', async () => {
    h.now = START;
    const p = person();
    const held = await records(p);
    await erase(C.erasureRequested, p.requested());
    await erase(C.cleared, p.cleared());
    const limited = connectTestDatabase(undefined, 200);
    const job = composeWorkerFor(limited, { now: new Date(WINDOW_ENDS.getTime() + 1) });
    const limitedPass = () =>
      withContext(() => job.worker.runErasureHardDeletePass({ batchSize: 100 }));
    try {
      const projection = await run(
        async (tx) =>
          (await projectionRepository.findProjection(tx, OPERATIONAL_EVENT_COUNTS)) ??
          (await projectionRepository.createProjection(tx, {
            projectionKey: OPERATIONAL_EVENT_COUNTS,
          })),
      );
      // as `ComputeMetrics` and a rebuild hold it
      await run(async (tx) => {
        await projectionRepository.lockProjection(tx, projection.id, 'UPDATE');
        expect(await limitedPass()).toMatchObject({ erased: 0, retained: 1 });
      });
      expect(await held.count()).toEqual({ evaluations: 1, link: true });
      expect((await intentOf(p)).phase).toBe('CLEARED');
      expect(await limitedPass()).toMatchObject({ erased: 1, retained: 0 });
      expect(await held.count()).toEqual({ evaluations: 0, link: false });
    } finally {
      await limited.close();
    }
  });

  test('the account request may arrive first: it opens the tombstone and the later due event finds it', async () => {
    h.now = START;
    const p = person();
    expect(await erase(C.erasureRequested, p.requested())).toBe('applied');
    expect(await erase(C.deletionDue, p.due())).toBe('skipped');
    const intent = await intentOf(p);
    expect(intent).toMatchObject({ phase: 'REQUESTED', generation: 1, userId: p.userId });
    expect(await auditsOf(C.erasureRequested, intent.id)).toEqual([
      ['intelligence.erasure.requested', null, { phase: 'REQUESTED', generation: 1 }],
    ]);
    expect(await auditsOf(C.deletionDue, intent.id)).toEqual([]);
  });

  test('from the tombstone on, nothing more is written about the person, even with the consent granted', async () => {
    h.now = START;
    const p = person();
    await erase(C.deletionDue, p.due());
    h.consent.grant(p.userId);
    const diagnosticCaseId = newId();
    const analysisId = newId();
    expect([
      await send(
        'evaluationConsumers',
        EVALUATION_CONSUMERS.caseCreated,
        envelopeOf({
          eventType: T.DIAGNOSTIC_CASE_CREATED,
          payload: { diagnostic_case_id: diagnosticCaseId, created_by_user_id: p.userId },
        }),
      ),
      await send(
        'evaluationConsumers',
        EVALUATION_CONSUMERS.prediction,
        envelopeOf({
          eventType: T.AI_ANALYSIS_COMPLETED,
          payload: {
            diagnostic_case_id: diagnosticCaseId,
            analysis_id: analysisId,
            outcome: 'RESULT_READY',
            model_version_id: null,
            prompt_version_id: null,
            rule_version_id: null,
          },
        }),
      ),
    ]).toEqual(['skipped', 'skipped']);
    expect(
      await run(async (tx) => [
        await evaluationLinkRepository.findLink(tx, 'DIAGNOSTIC_CASE', diagnosticCaseId),
        await evaluationLinkRepository.findLink(tx, 'ANALYSIS', analysisId),
        await evaluationRepository.listEvaluationsOfCase(tx, diagnosticCaseId),
      ]),
    ).toEqual([undefined, undefined, []]);
  });

  test('a decision before its request is retried (out of order) and writes nothing; another domain’s decision is not followed', async () => {
    h.now = START;
    const p = person();
    for (const [name, envelope] of [
      [C.cleared, p.cleared()],
      [C.vetoed, p.vetoed()],
    ] as const) {
      expect(await outOfOrder(erase(name, envelope))).toEqual([
        'INTELLIGENCE_ERASURE_OUT_OF_ORDER',
        true,
      ]);
    }
    expect(await tombstoned(p)).toBe(false);
    // the retry, once the request has arrived: the same event is applied
    const cleared = p.cleared();
    await erase(C.erasureRequested, p.requested());
    expect(await outOfOrder(erase(C.cleared, p.cleared(2)))).toEqual([
      'INTELLIGENCE_ERASURE_OUT_OF_ORDER',
      true,
    ]);
    expect([
      await erase(C.cleared, p.cleared(1, 'engagement')),
      await erase(C.vetoed, p.vetoed(1, 'growth')),
    ]).toEqual(['skipped', 'skipped']);
    expect((await intentOf(p)).phase).toBe('REQUESTED');
    expect(await erase(C.cleared, cleared)).toBe('applied');
    expect((await intentOf(p)).phase).toBe('CLEARED');
  });

  test('a hold always wins: a veto stops the deletion, before or after a clearance; only a higher generation re-opens it', async () => {
    h.now = START;
    const p = person();
    const held = await records(p);
    await erase(C.erasureRequested, p.requested());
    expect(await erase(C.vetoed, p.vetoed())).toBe('applied');
    expect(await erase(C.vetoed, { ...p.vetoed(), event_id: newId() })).toBe('skipped');
    // a clearance that arrives after the veto of the same generation does not undo it
    expect(await erase(C.cleared, p.cleared())).toBe('skipped');
    const vetoed = await intentOf(p);
    expect(vetoed).toMatchObject({ phase: 'VETOED', decidedAt: DECIDED, erasableFrom: null });

    h.now = new Date(WINDOW_ENDS.getTime() + 1);
    await pass();
    expect(await held.count()).toEqual({ evaluations: 1, link: true });

    // the hold was released: the account re-opens its intent with the next generation
    expect(await erase(C.erasureRequested, p.requested(2))).toBe('applied');
    expect(await intentOf(p)).toMatchObject({
      phase: 'REQUESTED',
      generation: 2,
      requestedAt: h.now,
      erasableFrom: null,
      decidedAt: null,
    });
    // a decision of the earlier generation is stale
    expect([await erase(C.cleared, p.cleared(1)), await erase(C.vetoed, p.vetoed(1))]).toEqual([
      'skipped',
      'skipped',
    ]);
    expect(await erase(C.cleared, p.cleared(2))).toBe('applied');
    // cleared and past its window, then vetoed before the pass ran: retained
    expect(await erase(C.vetoed, p.vetoed(2))).toBe('applied');
    await pass();
    expect(await held.count()).toEqual({ evaluations: 1, link: true });
    expect((await intentOf(p)).phase).toBe('VETOED');

    expect((await auditsOf(C.erasureRequested, vetoed.id)).at(-1)).toEqual([
      'intelligence.erasure.reopened',
      { phase: 'VETOED' },
      { phase: 'REQUESTED', generation: 2 },
    ]);
    expect((await auditsOf(C.vetoed, vetoed.id)).map((a) => a[0])).toEqual([
      'intelligence.erasure.vetoed',
      'intelligence.erasure.vetoed',
    ]);
  });

  test('producer faults: a higher generation without a veto, an intent naming another user, a malformed payload', async () => {
    h.now = START;
    const p = person();
    await erase(C.erasureRequested, p.requested());
    expect(await outOfOrder(erase(C.erasureRequested, p.requested(2)))).toEqual([
      'INTELLIGENCE_ERASURE_OUT_OF_ORDER',
      true,
    ]);
    await expect(erase(C.erasureRequested, p.requested(1, newId()))).rejects.toThrow(TypeError);
    for (const [name, envelope, patch] of [
      [C.erasureRequested, p.requested(), { generation: 0 }],
      [C.erasureRequested, p.requested(), { generation: '1' }],
      [C.erasureRequested, p.requested(), { intent_id: 'nope' }],
      [C.deletionDue, p.due(), { user_id: 7 }],
      [C.cleared, p.cleared(), { window_ends_at: 'soon' }],
      [C.vetoed, p.vetoed(), { decided_at: 12 }],
    ] as const) {
      await expect(
        erase(name, { ...envelope, payload: { ...(envelope.payload as object), ...patch } }),
        `${name} ${JSON.stringify(patch)}`,
      ).rejects.toThrow(TypeError);
    }
    expect(await intentOf(p)).toMatchObject({ phase: 'REQUESTED', generation: 1 });
  });

  test('the re-sweep removes a row that landed for a person already erased, within the redelivery horizon only', async () => {
    h.now = START;
    const p = person();
    await erase(C.erasureRequested, p.requested());
    await erase(C.cleared, p.cleared());
    h.now = new Date(WINDOW_ENDS.getTime() + 1);
    expect(await pass()).toMatchObject({ erased: 1 });
    // a delivery that was already running writes after the deletion
    const late = await records(p);
    expect(await pass()).toMatchObject({ erased: 0, swept: 1 });
    expect(await late.count()).toEqual({ evaluations: 0, link: false });
    // the late delete is audited like the first, with counts and never the person
    const intent = await intentOf(p);
    const reswept = (await auditsOf(ERASURE_HARD_DELETE_ACTOR, intent.id)).at(-1);
    expect(reswept).toEqual([
      'intelligence.erasure.reswept',
      null,
      {
        phase: 'DELETED',
        model_evaluations: 1,
        evaluation_links: 1,
        analytics_facts: 0,
        metric_value_sources: 0,
        experiment_assignments: 0,
      },
    ]);
    expect(JSON.stringify(reswept)).not.toContain(p.userId);
    expect(await pass()).toMatchObject({ erased: 0, swept: 0 });

    // past the horizon the person is no longer swept (no delivery can still be running)
    expect(resweepHorizonMs()).toBeGreaterThan(0);
    const stray = await records(p);
    h.now = new Date(h.now.getTime() + resweepHorizonMs() + 86_400_000);
    expect(await pass()).toMatchObject({ swept: 0 });
    expect(await stray.count()).toEqual({ evaluations: 1, link: true });
  });

  test('the pass refuses a batch size it cannot run with', async () => {
    for (const batchSize of [0, 501, 1.5, Number.NaN]) {
      await expect(
        withContext(() => h.worker.runErasureHardDeletePass({ batchSize })),
      ).rejects.toThrow(TypeError);
    }
  });
});
