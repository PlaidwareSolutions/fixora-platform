import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  CONSUMED_EVENT_TYPES,
  MODEL_EVALUATION_RECORDED,
  OPERATIONAL_EVENT_COUNTS,
} from '../../contracts/events.js';
import { erasureRepository } from '../../infrastructure/repositories/erasure-repository.js';
import { evaluationLinkRepository } from '../../infrastructure/repositories/evaluation-link-repository.js';
import { evaluationRepository } from '../../infrastructure/repositories/evaluation-repository.js';
import { projectionRepository } from '../../infrastructure/repositories/projection-repository.js';
import { metricValueFor } from '../../domain/state-machines/invariant-rules.js';
import { metricRepository } from '../../infrastructure/repositories/metric-repository.js';
import {
  deferred,
  newId,
  projectionIn,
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
import {
  AI_TRAINING_EVALUATION,
  CONSENT_WITHDRAWN_CONSUMER,
  EVALUATION_CONSUMERS,
  TECHNICIAN_CONFIRMED,
} from './evaluation-consumers.js';
import { projectionConsumerName } from './projection-consumers.js';

/**
 * FIX-INT-004 against a real PostgreSQL (plan D-7 to D-12; invariant 5; OD-W9-14 A): the seven
 * `EvaluateModels` consumers and the consent withdrawal over the composed worker, with a scripted
 * live consent read and the real outbox. Each test uses a fresh person and case.
 */
const T = CONSUMED_EVENT_TYPES;
const C = EVALUATION_CONSUMERS;
const hour = (h: number): Date => new Date(Date.UTC(2026, 11, 8, h));

describe('FIX-INT-004: EvaluateModels and the consent withdrawal', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let h: WorkerHarness;
  beforeAll(() => {
    h = composeWorkerFor(db());
  });

  const run = <T2>(work: (tx: Transaction) => Promise<T2>) => withContext(() => inTx(work));
  const consumer = (name: string): EventConsumer =>
    consumerNamed(h.worker.evaluationConsumers, name);
  /** One delivery: the handler's effect, or `duplicate` when the marker answered. */
  const send = async (name: string, envelope: ReturnType<typeof envelopeOf>) => {
    const outcome = await deliver(db(), consumer(name), envelope);
    return outcome.outcome === 'applied' ? outcome.result : 'duplicate';
  };

  /** Every id a loop used: none may reach a log line. */
  const seen: string[] = [];
  /** The ids and the envelopes of one diagnostic case's loop. */
  function loop(options: { consented?: boolean } = {}) {
    const ids = {
      user: newId(),
      diagnosticCase: newId(),
      analysis: newId(),
      serviceRequest: newId(),
      workOrder: newId(),
      model: newId(),
      rule: newId(),
    };
    if (options.consented !== false) h.consent.grant(ids.user);
    const e = {
      caseCreated: envelopeOf({
        eventType: T.DIAGNOSTIC_CASE_CREATED,
        occurredAt: hour(1),
        payload: {
          diagnostic_case_id: ids.diagnosticCase,
          created_by_user_id: ids.user,
          property_id: newId(),
        },
      }),
      prediction: envelopeOf({
        eventType: T.AI_ANALYSIS_COMPLETED,
        occurredAt: hour(2),
        payload: {
          diagnostic_case_id: ids.diagnosticCase,
          analysis_id: ids.analysis,
          outcome: 'RESULT_READY',
          model_version_id: ids.model,
          prompt_version_id: null,
          rule_version_id: ids.rule,
        },
      }),
      humanReview: envelopeOf({
        eventType: T.HUMAN_REVIEW_COMPLETED,
        occurredAt: hour(3),
        payload: { analysis_id: ids.analysis, outcome: 'SAFETY_ESCALATION', reviewer: newId() },
      }),
      serviceRequested: envelopeOf({
        eventType: T.SERVICE_REQUESTED,
        occurredAt: hour(4),
        payload: {
          diagnostic_case_id: ids.diagnosticCase,
          service_request_id: ids.serviceRequest,
          requester_user_id: ids.user,
        },
      }),
      workOrderCreated: envelopeOf({
        eventType: T.WORK_ORDER_CREATED,
        occurredAt: hour(5),
        payload: { service_request_id: ids.serviceRequest, work_order_id: ids.workOrder },
      }),
      technicianFinding: envelopeOf({
        eventType: T.TECHNICIAN_FINDING_RECORDED,
        occurredAt: hour(6),
        payload: {
          work_order_id: ids.workOrder,
          supersedes_finding_id: null,
          source_type: TECHNICIAN_CONFIRMED,
        },
      }),
      serviceOutcome: envelopeOf({
        eventType: T.SERVICE_OUTCOME_RECORDED,
        occurredAt: hour(7),
        payload: {
          work_order_id: ids.workOrder,
          supersedes_outcome_id: null,
          outcome_code: 'REPAIRED',
        },
      }),
    };
    seen.push(...Object.values(ids));
    return { ids, e };
  }
  type Loop = ReturnType<typeof loop>;
  const withdrawal = (userId: string, consentType = AI_TRAINING_EVALUATION) =>
    envelopeOf({
      eventType: T.CONSENT_WITHDRAWN,
      payload: { user_id: userId, consent_type: consentType, scope: 'account' },
    });

  const stored = (l: Loop) =>
    run(async (tx) => ({
      caseLink: await evaluationLinkRepository.findLink(
        tx,
        'DIAGNOSTIC_CASE',
        l.ids.diagnosticCase,
      ),
      requestLink: await evaluationLinkRepository.findLink(
        tx,
        'SERVICE_REQUEST',
        l.ids.serviceRequest,
      ),
      orderLink: await evaluationLinkRepository.findLink(tx, 'WORK_ORDER', l.ids.workOrder),
      analysisLink: await evaluationLinkRepository.findLink(tx, 'ANALYSIS', l.ids.analysis),
      evaluations: await evaluationRepository.listEvaluationsOfCase(tx, l.ids.diagnosticCase),
    }));
  const nothingStored = async (l: Loop) => {
    expect(await stored(l)).toEqual({
      caseLink: undefined,
      requestLink: undefined,
      orderLink: undefined,
      analysisLink: undefined,
      evaluations: [],
    });
  };
  /** The announcements of the case's one evaluation (its id is random: review M-2). */
  const announcedOf = async (l: Loop) => {
    const id = (await stored(l)).evaluations[0]?.id;
    return id === undefined ? [] : readOutboxEvents(db(), { aggregateId: id });
  };
  const auditsOf = async (name: string, resourceId: string) =>
    (await readAuditEvents(db(), { actorId: systemActorId(name) })).filter(
      (a) => a.resource_id === resourceId,
    );
  /** Every step of the loop in order, as `[consumer, effect]`. */
  const whole = async (l: Loop) => [
    await send(C.caseCreated, l.e.caseCreated),
    await send(C.prediction, l.e.prediction),
    await send(C.humanReview, l.e.humanReview),
    await send(C.serviceRequested, l.e.serviceRequested),
    await send(C.workOrderCreated, l.e.workOrderCreated),
    await send(C.technicianFinding, l.e.technicianFinding),
    await send(C.serviceOutcome, l.e.serviceOutcome),
  ];

  test('the eight consumers, each with its registered event type and system actor', () => {
    expect(h.worker.evaluationConsumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      [C.caseCreated, T.DIAGNOSTIC_CASE_CREATED, [1]],
      [C.prediction, T.AI_ANALYSIS_COMPLETED, [1]],
      [C.humanReview, T.HUMAN_REVIEW_COMPLETED, [1]],
      [C.serviceRequested, T.SERVICE_REQUESTED, [1]],
      [C.workOrderCreated, T.WORK_ORDER_CREATED, [1]],
      [C.technicianFinding, T.TECHNICIAN_FINDING_RECORDED, [1]],
      [C.serviceOutcome, T.SERVICE_OUTCOME_RECORDED, [1]],
      [CONSENT_WITHDRAWN_CONSUMER, T.CONSENT_WITHDRAWN, [1]],
    ]);
    for (const c of h.worker.evaluationConsumers) {
      expect(systemActorId(c.name)).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  test('a consenting person: the loop builds one record, four stages never merged, each announced once and each link audited', async () => {
    const l = loop();
    expect(await whole(l)).toEqual(Array.from({ length: 7 }, () => 'applied'));

    const now = await stored(l);
    expect(now.caseLink).toMatchObject({
      diagnosticCaseId: l.ids.diagnosticCase,
      subjectUserId: l.ids.user,
      sourceEventId: l.e.caseCreated.event_id,
      consentCheckedAt: h.now,
    });
    expect(now.requestLink).toMatchObject({
      diagnosticCaseId: l.ids.diagnosticCase,
      subjectUserId: l.ids.user,
      sourceEventId: l.e.serviceRequested.event_id,
    });
    expect(now.orderLink).toMatchObject({
      diagnosticCaseId: l.ids.diagnosticCase,
      subjectUserId: l.ids.user,
      sourceEventId: l.e.workOrderCreated.event_id,
    });
    expect(now.evaluations).toHaveLength(1);
    expect(now.evaluations[0]).toMatchObject({
      diagnosticCaseId: l.ids.diagnosticCase,
      subjectUserId: l.ids.user,
      prediction: {
        outcome: 'RESULT_READY',
        classification: null,
        confidence: null,
        modelVersionId: l.ids.model,
        promptVersionId: null,
        ruleVersionId: l.ids.rule,
        sourceEventId: l.e.prediction.event_id,
        at: hour(2),
      },
      humanReview: {
        code: 'SAFETY_ESCALATION',
        sourceEventId: l.e.humanReview.event_id,
        at: hour(3),
      },
      technicianConfirmation: {
        code: TECHNICIAN_CONFIRMED,
        sourceEventId: l.e.technicianFinding.event_id,
        at: hour(6),
      },
      finalOutcome: { code: 'REPAIRED', sourceEventId: l.e.serviceOutcome.event_id, at: hour(7) },
    });

    // the analysis link names the prediction event, so a review naming the analysis finds it
    expect(now.analysisLink).toMatchObject({
      diagnosticCaseId: l.ids.diagnosticCase,
      subjectUserId: l.ids.user,
      sourceEventId: l.e.prediction.event_id,
    });
    const evaluationId = now.evaluations[0]?.id ?? '';
    const announced = await announcedOf(l);
    expect(
      announced.map((o) => [o.event_type, (o.payload_json as { stage: string }).stage, o.actor_id]),
    ).toEqual([
      [MODEL_EVALUATION_RECORDED.eventType, 'AI_PREDICTION', systemActorId(C.prediction)],
      [MODEL_EVALUATION_RECORDED.eventType, 'HUMAN_REVIEW', systemActorId(C.humanReview)],
      [
        MODEL_EVALUATION_RECORDED.eventType,
        'TECHNICIAN_CONFIRMATION',
        systemActorId(C.technicianFinding),
      ],
      [MODEL_EVALUATION_RECORDED.eventType, 'FINAL_OUTCOME', systemActorId(C.serviceOutcome)],
    ]);
    expect(announced[0]?.payload_json).toMatchObject({
      model_evaluation_id: evaluationId,
      model_version_id: l.ids.model,
      prompt_version_id: null,
      rule_version_id: l.ids.rule,
    });
    // an announcement names the record and the versions, never the person, the case or an outcome
    const text = JSON.stringify(announced);
    for (const needle of [
      l.ids.user,
      l.ids.diagnosticCase,
      l.ids.analysis,
      'SAFETY_ESCALATION',
      'REPAIRED',
    ]) {
      expect(text).not.toContain(needle);
    }

    for (const [name, link, kind] of [
      [C.caseCreated, now.caseLink, 'DIAGNOSTIC_CASE'],
      [C.serviceRequested, now.requestLink, 'SERVICE_REQUEST'],
      [C.workOrderCreated, now.orderLink, 'WORK_ORDER'],
    ] as const) {
      const audits = await auditsOf(name, link?.id ?? '');
      expect(audits.map((a) => [a.action, a.resource_type, a.after_summary])).toEqual([
        ['intelligence.evaluation.link-recorded', 'evaluation_link', { link_kind: kind }],
      ]);
      expect(JSON.stringify(audits)).not.toContain(l.ids.user);
      expect(JSON.stringify(audits)).not.toContain(l.ids.diagnosticCase);
    }
  });

  test('a redelivery, and the same fact from a second event, write nothing more', async () => {
    const l = loop();
    await whole(l);
    const before = await stored(l);
    // the platform marker
    expect(await whole(l)).toEqual(Array.from({ length: 7 }, () => 'duplicate'));
    // past the marker: each write's own key
    for (const [name, envelope] of [
      [C.caseCreated, l.e.caseCreated],
      [C.prediction, l.e.prediction],
      [C.humanReview, l.e.humanReview],
      [C.serviceRequested, l.e.serviceRequested],
      [C.workOrderCreated, l.e.workOrderCreated],
      [C.technicianFinding, l.e.technicianFinding],
      [C.serviceOutcome, l.e.serviceOutcome],
    ] as const) {
      expect(await run((tx) => consumer(name).handle(tx, envelope)), name).toBe('skipped');
      // a second event saying the same thing: a stage is written once
      expect(await send(name, { ...envelope, event_id: newId() }), name).toBe('skipped');
    }
    expect(await stored(l)).toEqual(before);
    expect(await announcedOf(l)).toHaveLength(4);
  });

  test('a person who did not consent: every event of the loop is skipped and nothing about them is stored', async () => {
    const l = loop({ consented: false });
    h.consent.asked.length = 0;
    expect(await whole(l)).toEqual(Array.from({ length: 7 }, () => 'skipped'));
    await nothingStored(l);
    // asked once, live, at the case; the later events find no link and never name the person
    expect(h.consent.asked).toEqual([l.ids.user]);
    // a consent granted later does not reach back: the case was not linked
    h.consent.grant(l.ids.user);
    expect(await send(C.prediction, { ...l.e.prediction, event_id: newId() })).toBe('skipped');
    await nothingStored(l);
  });

  test('a consent that cannot be verified is retried and writes nothing meanwhile', async () => {
    for (const answer of ['THROW', 'OTHER'] as const) {
      const l = loop({ consented: false });
      h.consent.answers.set(l.ids.user, answer);
      await expect(send(C.caseCreated, l.e.caseCreated)).rejects.toThrow();
      await nothingStored(l);
      // the runner's retry, once the read answers
      h.consent.grant(l.ids.user);
      expect(await send(C.caseCreated, l.e.caseCreated)).toBe('applied');
      // and at a later stage: the prediction is not written on an unverified consent
      h.consent.answers.set(l.ids.user, answer);
      await expect(send(C.prediction, l.e.prediction)).rejects.toThrow();
      expect((await stored(l)).evaluations).toEqual([]);
      h.consent.grant(l.ids.user);
      expect(await send(C.prediction, l.e.prediction)).toBe('applied');
    }
  });

  test('the consent is read live at every write: once it is no longer granted, no further link or stage is written', async () => {
    const l = loop();
    await send(C.caseCreated, l.e.caseCreated);
    await send(C.prediction, l.e.prediction);
    h.consent.answers.set(l.ids.user, 'NOT_GRANTED');
    expect([
      await send(C.humanReview, l.e.humanReview),
      await send(C.serviceRequested, l.e.serviceRequested),
    ]).toEqual(['skipped', 'skipped']);
    const now = await stored(l);
    expect(now.requestLink).toBeUndefined();
    expect(now.evaluations[0]).toMatchObject({ humanReview: null });
    // and a second prediction of the case is not recorded either
    const second = envelopeOf({
      eventType: T.AI_ANALYSIS_COMPLETED,
      occurredAt: hour(3),
      payload: { ...l.e.prediction.payload, analysis_id: newId() },
    });
    expect(await send(C.prediction, second)).toBe('skipped');
    expect((await stored(l)).evaluations).toHaveLength(1);
  });

  test('out of order: an event whose predecessor is absent is skipped, never misattributed', async () => {
    const l = loop();
    // everything before the case link exists
    expect([
      await send(C.prediction, l.e.prediction),
      await send(C.serviceRequested, l.e.serviceRequested),
      await send(C.workOrderCreated, l.e.workOrderCreated),
      await send(C.technicianFinding, l.e.technicianFinding),
      await send(C.humanReview, l.e.humanReview),
    ]).toEqual(['skipped', 'skipped', 'skipped', 'skipped', 'skipped']);
    await nothingStored(l);

    const m = loop();
    await send(C.caseCreated, m.e.caseCreated);
    await send(C.serviceRequested, m.e.serviceRequested);
    await send(C.workOrderCreated, m.e.workOrderCreated);
    // the links exist but no prediction does: a stage has nothing to attach to
    expect([
      await send(C.humanReview, m.e.humanReview),
      await send(C.technicianFinding, m.e.technicianFinding),
    ]).toEqual(['skipped', 'skipped']);
    // a prediction made after the finding is not the one the technician confirmed
    await send(C.prediction, { ...m.e.prediction, occurred_at: hour(9).toISOString() });
    expect(await send(C.serviceOutcome, m.e.serviceOutcome)).toBe('skipped');
    // nor is a review dated before the prediction it names (producer clocks may disagree)
    expect(await send(C.humanReview, { ...m.e.humanReview, event_id: newId() })).toBe('skipped');
    expect((await stored(m)).evaluations[0]).toMatchObject({
      humanReview: null,
      technicianConfirmation: null,
      finalOutcome: null,
    });
  });

  test('a service request another person made for the case is not linked: only the case’s own person consented', async () => {
    const l = loop();
    const requester = newId();
    h.consent.grant(requester);
    await send(C.caseCreated, l.e.caseCreated);
    const byAnother = {
      ...l.e.serviceRequested,
      payload: { ...(l.e.serviceRequested.payload as object), requester_user_id: requester },
    };
    expect(await send(C.serviceRequested, byAnother)).toBe('skipped');
    expect(await send(C.workOrderCreated, l.e.workOrderCreated)).toBe('skipped');
    expect(await stored(l)).toMatchObject({ requestLink: undefined, orderLink: undefined });
  });

  test('the person’s lock: a withdrawal waits for a writer that already read the consent, then deletes what it wrote', async () => {
    const l = loop();
    const hold = deferred();
    const locked = deferred();
    // a writer as the consumers run: the lock, the consent read, the write, then its commit
    const writer = run(async (tx) => {
      await evaluationLinkRepository.lockSubject(tx, l.ids.user);
      locked.resolve();
      await hold.promise;
      await evaluationLinkRepository.recordLink(tx, {
        linkKind: 'DIAGNOSTIC_CASE',
        referenceId: l.ids.diagnosticCase,
        diagnosticCaseId: l.ids.diagnosticCase,
        subjectUserId: l.ids.user,
        sourceEventId: newId(),
        consentCheckedAt: h.now,
      });
    });
    await locked.promise;
    let done = false;
    const withdrawn = send(CONSENT_WITHDRAWN_CONSUMER, withdrawal(l.ids.user)).then((effect) => {
      done = true;
      return effect;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    // the withdrawal is waiting on the person's lock, not deleting around the writer
    expect(done).toBe(false);
    hold.resolve();
    await writer;
    expect(await withdrawn).toBe('applied');
    await nothingStored(l);
  });

  test('two predictions of one case: a work order stage goes to the newest prediction not later than it', async () => {
    const l = loop();
    await send(C.caseCreated, l.e.caseCreated);
    await send(C.prediction, l.e.prediction);
    const laterAnalysis = newId();
    await send(
      C.prediction,
      envelopeOf({
        eventType: T.AI_ANALYSIS_COMPLETED,
        occurredAt: hour(3),
        payload: { ...l.e.prediction.payload, analysis_id: laterAnalysis },
      }),
    );
    await send(C.serviceRequested, l.e.serviceRequested);
    await send(C.workOrderCreated, l.e.workOrderCreated);
    expect(await send(C.technicianFinding, l.e.technicianFinding)).toBe('applied');
    const byHour = new Map(
      (await stored(l)).evaluations.map((e) => [e.prediction.at.getUTCHours(), e]),
    );
    expect(byHour.size).toBe(2);
    expect(byHour.get(3)?.technicianConfirmation).toMatchObject({ code: TECHNICIAN_CONFIRMED });
    expect(byHour.get(2)?.technicianConfirmation).toBeNull();
    // and a review goes to the evaluation of the analysis it names, whichever is newer
    expect(await send(C.humanReview, l.e.humanReview)).toBe('applied');
    const after = new Map(
      (await stored(l)).evaluations.map((e) => [e.prediction.at.getUTCHours(), e]),
    );
    expect(after.get(2)?.humanReview).toMatchObject({ code: 'SAFETY_ESCALATION' });
    expect(after.get(3)?.humanReview).toBeNull();
  });

  test('a correction, a review of no analysis and another consent type are skipped; a malformed event is refused and writes nothing', async () => {
    const l = loop();
    await send(C.caseCreated, l.e.caseCreated);
    await send(C.prediction, l.e.prediction);
    await send(C.serviceRequested, l.e.serviceRequested);
    await send(C.workOrderCreated, l.e.workOrderCreated);
    const withPayload = (envelope: ReturnType<typeof envelopeOf>, patch: object) => ({
      ...envelope,
      event_id: newId(),
      payload: { ...(envelope.payload as object), ...patch },
    });
    expect([
      await send(
        C.technicianFinding,
        withPayload(l.e.technicianFinding, { supersedes_finding_id: newId() }),
      ),
      await send(
        C.serviceOutcome,
        withPayload(l.e.serviceOutcome, { supersedes_outcome_id: newId() }),
      ),
      await send(C.humanReview, withPayload(l.e.humanReview, { analysis_id: null })),
      await send(CONSENT_WITHDRAWN_CONSUMER, withdrawal(l.ids.user, 'marketing')),
      // FIX-ID-010
      await send(CONSENT_WITHDRAWN_CONSUMER, withdrawal(l.ids.user, 'voice_input')),
    ]).toEqual(['skipped', 'skipped', 'skipped', 'skipped', 'skipped']);

    for (const [name, envelope] of [
      [C.prediction, withPayload(l.e.prediction, { analysis_id: newId(), outcome: 'FINE' })],
      [C.prediction, withPayload(l.e.prediction, { analysis_id: 'nope' })],
      [C.humanReview, withPayload(l.e.humanReview, { outcome: 7 })],
      [C.technicianFinding, withPayload(l.e.technicianFinding, { source_type: 'AI' })],
      [C.serviceOutcome, withPayload(l.e.serviceOutcome, { outcome_code: 'not a code' })],
      [C.caseCreated, { ...l.e.caseCreated, event_id: newId(), payload: {} }],
      [C.serviceRequested, { ...l.e.serviceRequested, event_id: newId(), payload: null }],
      [CONSENT_WITHDRAWN_CONSUMER, withPayload(withdrawal(l.ids.user), { user_id: 'nope' })],
    ] as const) {
      await expect(send(name, envelope as ReturnType<typeof envelopeOf>), name).rejects.toThrow(
        TypeError,
      );
    }
    const now = await stored(l);
    expect(now.evaluations).toHaveLength(1);
    expect(now.evaluations[0]).toMatchObject({
      humanReview: null,
      technicianConfirmation: null,
      finalOutcome: null,
    });
    expect(await announcedOf(l)).toHaveLength(1);
  });

  test('a withdrawal deletes the records, the links and the facts of the events they named; audited with counts and the event, never the person', async () => {
    const l = loop();
    const other = loop();
    await whole(l);
    await whole(other);
    // two of the loop's events are also counted by the metric list
    for (const [constant, envelope] of [
      ['AI_ANALYSIS_COMPLETED', l.e.prediction],
      ['SERVICE_REQUESTED', l.e.serviceRequested],
      ['AI_ANALYSIS_COMPLETED', other.e.prediction],
    ] as const) {
      await deliver(
        db(),
        consumerNamed(h.worker.projectionConsumers, projectionConsumerName(constant)),
        envelope,
      );
    }
    const factSources = async () => {
      const projection = await run((tx) =>
        projectionRepository.findProjection(tx, OPERATIONAL_EVENT_COUNTS),
      );
      const facts = await run((tx) =>
        projectionRepository.listFacts(tx, projection?.id ?? '', 1000),
      );
      return facts.map((f) => f.sourceEventId);
    };
    expect(await factSources()).toEqual(
      expect.arrayContaining([l.e.prediction.event_id, l.e.serviceRequested.event_id]),
    );

    // a stored metric value counted the person's prediction event and another person's
    const value = await run(async (tx) => {
      const projection = await projectionIn(tx, 'CURRENT');
      const definition = await metricRepository.defineMetricVersion(tx, {
        metricKey: 'SAFETY_ESCALATIONS',
        valueKind: 'COUNT',
      });
      return metricRepository.recordMetricValue(
        tx,
        metricValueFor(
          definition,
          { metricKey: 'SAFETY_ESCALATIONS', definitionVersion: 1 },
          {
            eventProjectionId: projection.id,
            periodStart: hour(0),
            periodEnd: new Date(hour(0).getTime() + 86_400_000),
            marketId: null,
            serviceRegionId: null,
            numerator: 2,
            denominator: null,
            computedAt: h.now,
            sourceEventIds: [l.e.prediction.event_id, other.e.prediction.event_id].sort(),
          },
        ),
      );
    });

    const event = withdrawal(l.ids.user);
    expect(await send(CONSENT_WITHDRAWN_CONSUMER, event)).toBe('applied');
    // the value stays as a de-identified count; only the person's source reference is gone
    expect(
      await run((tx) => metricRepository.loadMetricValue(tx, value.metricValue.id)),
    ).toMatchObject({
      numerator: 2,
      sourceEventIds: [other.e.prediction.event_id],
    });
    await nothingStored(l);
    const left = await factSources();
    expect(left).not.toContain(l.e.prediction.event_id);
    expect(left).not.toContain(l.e.serviceRequested.event_id);
    // another person's records and facts are untouched
    expect(left).toContain(other.e.prediction.event_id);
    expect((await stored(other)).evaluations).toHaveLength(1);

    const audits = await auditsOf(CONSENT_WITHDRAWN_CONSUMER, event.event_id);
    expect(audits.map((a) => [a.action, a.resource_type, a.after_summary])).toEqual([
      [
        'intelligence.evaluation.consent-withdrawn',
        'canonical_event',
        { model_evaluations: 1, evaluation_links: 4, analytics_facts: 2, metric_value_sources: 1 },
      ],
    ]);
    expect(JSON.stringify(audits)).not.toContain(l.ids.user);

    // a second withdrawal finds nothing and writes no audit row
    const again = withdrawal(l.ids.user);
    expect(await send(CONSENT_WITHDRAWN_CONSUMER, again)).toBe('skipped');
    expect(await auditsOf(CONSENT_WITHDRAWN_CONSUMER, again.event_id)).toEqual([]);
    // a late event of the withdrawn case finds no link, even if the consent read still says granted
    expect(await send(C.humanReview, { ...l.e.humanReview, event_id: newId() })).toBe('skipped');
    expect(await send(C.prediction, { ...l.e.prediction, event_id: newId() })).toBe('skipped');
    await nothingStored(l);
  });

  test('a person with an erasure tombstone is never evaluated, whatever the consent read says', async () => {
    const l = loop();
    await run((tx) =>
      erasureRepository.openIntent(tx, {
        userId: l.ids.user,
        accountIntentId: null,
        generation: 1,
        requestedAt: h.now,
      }),
    );
    expect(await whole(l)).toEqual(Array.from({ length: 7 }, () => 'skipped'));
    await nothingStored(l);
  });

  test('no log line carries a person, a case or an outcome code', () => {
    const text = JSON.stringify(h.sink.records);
    expect(seen.length).toBeGreaterThan(50);
    for (const id of new Set([...seen, ...h.consent.asked])) expect(text).not.toContain(id);
    // the skips are counted by consumer and reason only
    expect(
      h.sink.records.some(
        (r) =>
          r.message === 'intelligence evaluation event skipped' &&
          r.reason === 'predecessor_absent',
      ),
    ).toBe(true);
    expect(text).not.toContain('SAFETY_ESCALATION');
    expect(text).not.toContain('REPAIRED');
  });
});
