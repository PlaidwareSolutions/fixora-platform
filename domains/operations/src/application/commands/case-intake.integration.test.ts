import { readFileSync } from 'node:fs';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { recordAuditEvent } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  validateEvent,
} from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  continueCorrelation,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  OPERATIONS_SLA_JOBS,
  composeOperationsApplication,
  createOperationsCaseIntake,
} from '../../contracts/application.js';
import type { OpsCaseRepository } from '../../domain/aggregates/model.js';
import { manualActionRepository } from '../../infrastructure/repositories/manual-action-repository.js';
import { opsCaseRepository } from '../../infrastructure/repositories/ops-case-repository.js';
import { opsQueueRepository } from '../../infrastructure/repositories/queue-repository.js';
import {
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/operations.test-support.js';
import { type CaseIntakeRuntime, intakeSignal } from './case-intake.js';
import { CASE_SIGNALS, type SignalDefinition } from './case-signals.js';
import { OPERATIONS_COMMANDS_COUNTER, type OperationsRuntime } from './runtime.js';

/**
 * FIX-OPS-004 Part A1 against a real PostgreSQL (plan section 5): every signal delivered twice, as the
 * worker's router runs it (the event's correlation, one transaction, the platform marker), opens one
 * case in its kind's queue with one signal record, one `OPS_CASE_CREATED` and its audit rows; a
 * republished envelope (the marker gone) writes nothing more (inner idempotency, D-9); a second
 * signal links; after RESOLVED or CLOSED a new case opens (D-5); a skipped signal writes nothing; a
 * version conflict is retried once and a second one fails the delivery with nothing written; the case
 * commands write their events in their own transaction (D-8); the SLA runs compute nothing (D-11).
 */
const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});
const ROOT = findRepositoryRoot(process.cwd()) ?? '';
const contracts = loadEventContracts({ repositoryRoot: ROOT });
const outbox = createOutbox({ contracts });
const PRODUCER_ACTOR = newId();
const NEEDLE_SUBJECT = 'subject_id';

/** The registered example of a signal: its producer, aggregate type and payload shape. */
function exampleOf(eventType: string): EventEnvelope {
  const entry = contracts.registry.events.find((e) => e.eventType === eventType);
  if (entry?.examples === undefined) throw new Error(`${eventType}: no registered example`);
  const [first] = JSON.parse(
    readFileSync(`${ROOT}/contracts/events/${entry.examples}`, 'utf8'),
  ) as EventEnvelope[];
  if (first === undefined) throw new Error(`${eventType}: empty examples`);
  return first;
}

/** A fresh envelope of `definition`'s event about the subject id, valid against its contract. */
function signalFor(
  definition: SignalDefinition,
  subjectId: string,
  overrides: Record<string, unknown> = {},
): EventEnvelope {
  const example = exampleOf(definition.eventType);
  const payload: Record<string, unknown> = { ...example.payload };
  switch (definition.consumer) {
    case 'operations.manual-dispatch-required':
      payload.service_request_id = subjectId;
      break;
    case 'operations.credential-rejected':
    case 'operations.credential-expired':
      payload.technician_id = subjectId;
      payload.credential_id = newId();
      break;
    case 'operations.notification-failed':
      payload.notification_id = subjectId;
      break;
    case 'operations.safety-escalated':
      payload.diagnostic_case_id = subjectId;
      break;
    // Part B (D-21)
    case 'operations.payment-capture-failed':
      payload.payment_id = subjectId;
      payload.reconciliation_item_id = newId();
      break;
    case 'operations.payout-failed':
      payload.payout_id = subjectId;
      break;
    case 'operations.claim-opened':
      payload.claim_id = subjectId;
      break;
    // FIX-GROW-006 (plan D-4): the case is about the run
    case 'operations.campaign-run-failed':
      payload.campaign_run_id = subjectId;
      break;
    // G-OPS-004-8 (plan D-1): the case is about the complaint
    case 'operations.complaint-opened':
      payload.complaint_id = subjectId;
      break;
    // G-OPS-004-9 (plan D-2): the case is about the incident
    case 'operations.incident-opened':
      payload.incident_id = subjectId;
      break;
    // G-FUL-002-1 step 3: the case is about the work order
    case 'operations.work-stopped-unfinished':
    case 'operations.work-completed-in-ended-visit':
      payload.work_order_id = subjectId;
      break;
    default:
      throw new Error(definition.consumer);
  }
  const event: EventEnvelope = {
    ...example,
    event_id: newId(),
    occurred_at: '2026-11-30T12:00:00.000Z',
    recorded_at: '2026-11-30T12:00:00.100Z',
    actor_type: 'user',
    actor_id: PRODUCER_ACTOR,
    correlation_id: newId(),
    causation_id: null,
    payload: { ...payload, ...overrides },
  };
  const checked = validateEvent(contracts, event);
  if (!checked.ok) {
    throw new Error(`the fixture breaks the contract: ${JSON.stringify(checked.issues)}`);
  }
  return event;
}

const definition = (consumer: string): SignalDefinition => {
  const found = CASE_SIGNALS.find((d) => d.consumer === consumer);
  if (found === undefined) throw new Error(consumer);
  return found;
};
const actorIdOf = (key: string): string => {
  const found = SYSTEM_ACTORS.entries.find((e) => e.key === key);
  if (found === undefined) throw new Error(key);
  return found.actor_id;
};

describe('FIX-OPS-004 Part A1: the case intake against PostgreSQL', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const intake = createOperationsCaseIntake({ outbox, logger, telemetry: NOOP_TELEMETRY });
  const consumerOf = (name: string): EventConsumer => {
    const found = intake.consumers.find((c) => c.name === name);
    if (found === undefined) throw new Error(name);
    return found;
  };

  /** One delivery as the router runs it. */
  const deliver = (event: EventEnvelope, consumer: EventConsumer) =>
    runWithContext(
      continueCorrelation(
        { correlation_id: event.correlation_id },
        { causation_id: event.event_id },
      ),
      () =>
        db().transaction((tx) =>
          consumeOnce(tx, { consumer: consumer.name, event }, (handlerTx) =>
            consumer.handle(handlerTx, event),
          ),
        ),
    );
  /** The handler alone, as after the marker expired (a republished envelope). */
  const handleAgain = (event: EventEnvelope, consumer: EventConsumer) =>
    runWithContext({ correlation_id: event.correlation_id, request_id: `job-${newId()}` }, () =>
      db().transaction((tx) => consumer.handle(tx, event)),
    );

  const casesAbout = (subjectId: string, subjectType: string) =>
    inTx((tx) => opsCaseRepository.listCasesBySubject(tx, subjectType, subjectId));
  const signalsOf = (caseId: string) => inTx((tx) => opsCaseRepository.listSignals(tx, caseId));

  test('intake consumers exist for exactly the thirteen signals (Part A1, Part B, FIX-GROW-006, G-OPS-004-8, G-OPS-004-9 and G-FUL-002-1), each with its registered actor', () => {
    expect(intake.consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual(
      CASE_SIGNALS.map((d) => [d.consumer, d.eventType, d.versions]),
    );
  });

  test.each(CASE_SIGNALS.map((d) => [d.consumer, d]))(
    '%s: received twice (and republished) opens one case, one signal record, one OPS_CASE_CREATED',
    async (name, def) => {
      const consumer = consumerOf(name);
      const subjectId = newId();
      const event = signalFor(def, subjectId);
      const subjectType = def.subjectOf(event.payload)?.subjectType ?? '';
      expect(await deliver(event, consumer)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await deliver(event, consumer)).toEqual({ outcome: 'duplicate' });
      expect(await handleAgain(event, consumer)).toBe('skipped');
      const cases = await casesAbout(subjectId, subjectType);
      expect(cases).toHaveLength(1);
      const [opened] = cases;
      if (opened === undefined) throw new Error('no case');
      const queue = await inTx((tx) => opsQueueRepository.loadQueue(tx, opened.opsQueueId ?? ''));
      expect(opened).toMatchObject({ caseKind: def.caseKind, state: 'OPEN', version: 2 });
      expect(queue?.queueKey).toBe(def.caseKind);
      expect((await signalsOf(opened.id)).map((s) => [s.eventId, s.effect, s.eventType])).toEqual([
        [event.event_id, 'OPENED', def.eventType],
      ]);
      const events = await readOutboxEvents(db(), { aggregateId: opened.id });
      expect(events.map((e) => [e.event_type, e.actor_type, e.actor_id])).toEqual([
        ['fixora.operations.ops_case_created', 'system', actorIdOf(name)],
      ]);
      expect(events[0]?.causation_id).toBe(event.event_id);
      expect(events[0]?.payload_json).toMatchObject({
        case_id: opened.id,
        subject_type: subjectType,
        subject_id: subjectId,
        state: 'OPEN',
        // D-16: the version the case commits with (the signal record bumped it)
        case_version: 2,
      });
      const audits = (await readAuditEvents(db(), { actorId: actorIdOf(name) })).filter(
        (a) => a.resource_id === opened.id,
      );
      // both rows share the transaction's time, so their read order is not fixed
      expect(audits.map((a) => a.action).sort()).toEqual([
        'operations.case.created',
        'operations.case.signal-recorded',
      ]);
      // the subject id is never audited (D-14)
      expect(JSON.stringify(audits)).not.toContain(subjectId);
      expect(JSON.stringify(audits)).not.toContain(NEEDLE_SUBJECT);
    },
  );

  test('a second signal about the same subject links to the working case; after RESOLVED and after CLOSED a new case opens', async () => {
    const def = definition('operations.manual-dispatch-required');
    const consumer = consumerOf(def.consumer);
    const subjectId = newId();
    await deliver(signalFor(def, subjectId), consumer);
    const [first] = await casesAbout(subjectId, 'SERVICE_REQUEST');
    if (first === undefined) throw new Error('no case');
    const second = signalFor(def, subjectId);
    expect(await deliver(second, consumer)).toEqual({ outcome: 'applied', result: 'applied' });
    expect(await casesAbout(subjectId, 'SERVICE_REQUEST')).toHaveLength(1);
    expect((await signalsOf(first.id)).map((s) => s.effect)).toEqual(['OPENED', 'LINKED']);
    expect(await readOutboxEvents(db(), { aggregateId: first.id })).toHaveLength(1);

    // a staff member takes and resolves it (the case events of D-8 follow)
    const app = composeOperationsApplication({
      database: db(),
      logger,
      escalationReasons: [],
      outbox,
    });
    const staff = { type: 'user' as const, userId: newId() };
    const run = <T>(work: (tx: Transaction) => Promise<T>) =>
      runWithContext({ correlation_id: newId(), request_id: `r-${newId()}` }, () =>
        db().transaction(work),
      );
    const current = await inTx((tx) => opsCaseRepository.loadCase(tx, first.id));
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor: staff,
        caseId: first.id,
        expectedVersion: current?.version,
        assignmentId: newId(),
        assigneeUserId: staff.userId,
      }),
    );
    const taken = await inTx((tx) => opsCaseRepository.loadCase(tx, first.id));
    await run((tx) =>
      app.commands.resolveOpsCase(tx, {
        actor: staff,
        caseId: first.id,
        expectedVersion: taken?.version,
      }),
    );
    expect(
      (await readOutboxEvents(db(), { aggregateId: first.id })).map((e) => e.event_type),
    ).toEqual([
      'fixora.operations.ops_case_created',
      'fixora.operations.ops_case_assigned',
      'fixora.operations.ops_case_resolved',
    ]);

    // RESOLVED: the next signal opens a new case (D-5); the resolved one is left as it is
    await deliver(signalFor(def, subjectId), consumer);
    const afterResolved = await casesAbout(subjectId, 'SERVICE_REQUEST');
    expect(afterResolved.map((c) => c.state)).toEqual(['RESOLVED', 'OPEN']);
    expect((await signalsOf(first.id)).map((s) => s.effect)).toEqual(['OPENED', 'LINKED']);

    // CLOSED: likewise
    const resolved = await inTx((tx) => opsCaseRepository.loadCase(tx, first.id));
    await run((tx) =>
      app.commands.closeOpsCase(tx, {
        actor: staff,
        caseId: first.id,
        expectedVersion: resolved?.version,
      }),
    );
    // a staff create is refused while the second case is working
    const refused = await run((tx) =>
      app.commands.createOpsCase(tx, {
        actor: staff,
        caseId: newId(),
        caseKind: 'DISPATCH',
        subjectType: 'SERVICE_REQUEST',
        subjectId,
      }),
    ).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'OPERATIONS_CASE_DUPLICATE' });
    await deliver(signalFor(def, subjectId), consumer);
    expect((await casesAbout(subjectId, 'SERVICE_REQUEST')).map((c) => c.state)).toEqual([
      'CLOSED',
      'OPEN',
    ]);
  });

  /** A staff member takes and resolves the case, through the case commands. */
  async function takeAndResolve(caseId: string): Promise<void> {
    const app = composeOperationsApplication({
      database: db(),
      logger,
      escalationReasons: [],
      outbox,
    });
    const staff = { type: 'user' as const, userId: newId() };
    const run = <T>(work: (tx: Transaction) => Promise<T>) =>
      runWithContext({ correlation_id: newId(), request_id: `r-${newId()}` }, () =>
        db().transaction(work),
      );
    const current = await inTx((tx) => opsCaseRepository.loadCase(tx, caseId));
    await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor: staff,
        caseId,
        expectedVersion: current?.version,
        assignmentId: newId(),
        assigneeUserId: staff.userId,
      }),
    );
    const taken = await inTx((tx) => opsCaseRepository.loadCase(tx, caseId));
    await run((tx) =>
      app.commands.resolveOpsCase(tx, { actor: staff, caseId, expectedVersion: taken?.version }),
    );
  }

  test('FIX-GROW-006 AC-3: a failed campaign run opens one CAMPAIGN case about the run, a staff member takes and resolves it, and it carries no failure code, campaign or person', async () => {
    const def = definition('operations.campaign-run-failed');
    const consumer = consumerOf(def.consumer);
    const runId = newId();
    const campaignId = newId();
    // the envelope is about the campaign, as Growth writes it
    const event = {
      ...signalFor(def, runId, { campaign_id: campaignId }),
      aggregate_id: campaignId,
    };
    await deliver(event, consumer);
    // the same run failing again (another code, another event) links to the working case
    const again = {
      ...signalFor(def, runId, { campaign_id: campaignId, failure_code: 'STEP_CONTRACT_FAULT' }),
      aggregate_id: campaignId,
    };
    await deliver(again, consumer);
    const cases = await casesAbout(runId, 'CAMPAIGN_RUN');
    expect(cases).toHaveLength(1);
    const [opened] = cases;
    if (opened === undefined) throw new Error('no case');
    expect(opened).toMatchObject({ caseKind: 'CAMPAIGN', state: 'OPEN' });
    expect((await signalsOf(opened.id)).map((s) => s.effect)).toEqual(['OPENED', 'LINKED']);
    // the case and its event name the run by reference: no campaign and no failure code (the signal
    // record keeps the event's id and instant, as for every signal)
    const stored = JSON.stringify([
      opened,
      await signalsOf(opened.id),
      await readOutboxEvents(db(), { aggregateId: opened.id }),
      (await readAuditEvents(db(), { actorId: actorIdOf(def.consumer) })).filter(
        (a) => a.resource_id === opened.id,
      ),
    ]);
    expect(stored).not.toContain(campaignId);
    expect(stored).not.toContain('AUDIENCE_SOURCE_UNAVAILABLE');
    expect(stored).not.toContain('STEP_CONTRACT_FAULT');
    await takeAndResolve(opened.id);
    expect(
      (await readOutboxEvents(db(), { aggregateId: opened.id })).map((e) => e.event_type),
    ).toEqual([
      'fixora.operations.ops_case_created',
      'fixora.operations.ops_case_assigned',
      'fixora.operations.ops_case_resolved',
    ]);
    expect((await casesAbout(runId, 'CAMPAIGN_RUN')).map((c) => c.state)).toEqual(['RESOLVED']);
  });

  test('G-OPS-004-8: a complaint opens one COMPLAINT_CLAIM case about it, two complaints on one work order open two, and the case holds nothing of the complaint but its id', async () => {
    const def = definition('operations.complaint-opened');
    const consumer = consumerOf(def.consumer);
    const workOrderId = newId();
    const requestId = newId();
    const policyVersionId = newId();
    const facts = {
      work_order_id: workOrderId,
      service_request_id: requestId,
      policy_version_id: policyVersionId,
      subject_kind: 'TECHNICIAN',
      category_code: 'TEST_COMPLAINT_CATEGORY_A',
    };
    const first = newId();
    const second = newId();
    const event = signalFor(def, first, facts);
    await deliver(event, consumer);
    await deliver(event, consumer);
    await deliver(signalFor(def, second, facts), consumer);
    for (const id of [first, second]) {
      const cases = await casesAbout(id, 'COMPLAINT');
      expect(cases).toHaveLength(1);
      const [opened] = cases;
      if (opened === undefined) throw new Error('no case');
      expect(opened).toMatchObject({ caseKind: 'COMPLAINT_CLAIM', state: 'OPEN' });
      const signals = await signalsOf(opened.id);
      expect(signals.map((s) => s.effect)).toEqual(['OPENED']);
      const stored = JSON.stringify([
        opened,
        signals,
        await readOutboxEvents(db(), { aggregateId: opened.id }),
        (await readAuditEvents(db(), { actorId: actorIdOf(def.consumer) })).filter(
          (a) => a.resource_id === opened.id,
        ),
      ]);
      // not the job, the request, the category, whom it is about, or who recorded it
      for (const fact of [...Object.values(facts), PRODUCER_ACTOR]) {
        expect(stored).not.toContain(fact);
      }
    }
  });

  describe('G-OPS-004-9: an incident opens one SAFETY case about it', () => {
    const def = () => definition('operations.incident-opened');
    const factsOf = () => ({
      work_order_id: newId(),
      service_request_id: newId(),
      policy_version_id: newId(),
      reason_code: 'TEST_INCIDENT_REASON_INJURY',
      incident_occurred_at: '2026-11-29T07:08:09.123Z',
    });

    test('the same event delivered eight times at once opens one case', async () => {
      const consumer = consumerOf(def().consumer);
      const incidentId = newId();
      const event = signalFor(def(), incidentId, factsOf());
      const outcomes = await Promise.all(Array.from({ length: 8 }, () => deliver(event, consumer)));
      expect(outcomes.filter((o) => o.outcome === 'applied')).toHaveLength(1);
      const cases = await casesAbout(incidentId, 'INCIDENT');
      expect(cases.map((c) => [c.caseKind, c.state])).toEqual([['SAFETY', 'OPEN']]);
      expect(await signalsOf(cases[0]?.id ?? '')).toHaveLength(1);
      expect(await readOutboxEvents(db(), { aggregateId: cases[0]?.id ?? '' })).toHaveLength(1);
    });

    test('two incidents on one job, at once, open two cases; nothing of either but its id is stored or logged', async () => {
      const consumer = consumerOf(def().consumer);
      const facts = factsOf();
      const ids = [newId(), newId()];
      const logsBefore = sink.records.length;
      await Promise.all(ids.map((id) => deliver(signalFor(def(), id, facts), consumer)));
      // no case is about the job: the second incident is never folded into the first one's case
      expect(await casesAbout(facts.work_order_id, 'WORK_ORDER')).toHaveLength(0);
      for (const id of ids) {
        const cases = await casesAbout(id, 'INCIDENT');
        expect(cases.map((c) => [c.caseKind, c.state])).toEqual([['SAFETY', 'OPEN']]);
        const caseId = cases[0]?.id ?? '';
        const signals = await signalsOf(caseId);
        expect(signals.map((s) => s.effect)).toEqual(['OPENED']);
        const events = await readOutboxEvents(db(), { aggregateId: caseId });
        expect(events).toHaveLength(1);
        const audits = (await readAuditEvents(db(), { actorId: actorIdOf(def().consumer) })).filter(
          (a) => a.resource_id === caseId,
        );
        expect(audits).toHaveLength(2);
        const logs = sink.records.slice(logsBefore);
        expect(logs.length).toBeGreaterThan(0);
        const stored = JSON.stringify([cases, signals, events, audits, logs]);
        for (const fact of [...Object.values(facts), PRODUCER_ACTOR]) {
          expect(stored).not.toContain(fact);
        }
        // the audit rows and the logs do not name the incident either
        expect(JSON.stringify([audits, logs])).not.toContain(id);
      }
    });

    test('the database refuses the case: nothing is written, and the next delivery opens it', async () => {
      const consumer = consumerOf(def().consumer);
      const incidentId = newId();
      const event = signalFor(def(), incidentId, factsOf());
      const auditsOfConsumer = async () =>
        (await readAuditEvents(db(), { actorId: actorIdOf(def().consumer) })).length;
      const auditsBefore = await auditsOfConsumer();
      await inTx((tx) =>
        tx.query(`CREATE FUNCTION operations.test_refuse_incident() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`),
      );
      await inTx((tx) =>
        tx.query(`CREATE TRIGGER test_refuse_incident BEFORE INSERT ON operations.ops_cases
          FOR EACH ROW WHEN (NEW.subject_type = 'INCIDENT')
          EXECUTE FUNCTION operations.test_refuse_incident()`),
      );
      try {
        await expect(deliver(event, consumer)).rejects.toThrow();
        expect(await casesAbout(incidentId, 'INCIDENT')).toHaveLength(0);
        expect(await auditsOfConsumer()).toBe(auditsBefore);
      } finally {
        await inTx((tx) => tx.query('DROP FUNCTION operations.test_refuse_incident() CASCADE'));
      }
      // the failed delivery left no marker behind, so the retry is not taken for a duplicate
      expect(await deliver(event, consumer)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await casesAbout(incidentId, 'INCIDENT')).toHaveLength(1);
    });

    // no statement fails here, so the transaction would commit: only the handler's own error saves it
    test('the case row is not written although no statement fails: the delivery fails, and the next one opens exactly one case', async () => {
      const consumer = consumerOf(def().consumer);
      const incidentId = newId();
      const event = signalFor(def(), incidentId, factsOf());
      await inTx((tx) =>
        tx.query(`CREATE FUNCTION operations.test_drop_incident() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RETURN NULL; END $$`),
      );
      await inTx((tx) =>
        tx.query(`CREATE TRIGGER test_drop_incident BEFORE INSERT ON operations.ops_cases
          FOR EACH ROW WHEN (NEW.subject_type = 'INCIDENT')
          EXECUTE FUNCTION operations.test_drop_incident()`),
      );
      try {
        await expect(deliver(event, consumer)).rejects.toThrow();
        expect(await casesAbout(incidentId, 'INCIDENT')).toHaveLength(0);
      } finally {
        await inTx((tx) => tx.query('DROP FUNCTION operations.test_drop_incident() CASCADE'));
      }
      expect(await deliver(event, consumer)).toEqual({ outcome: 'applied', result: 'applied' });
      const cases = await casesAbout(incidentId, 'INCIDENT');
      expect(cases.map((c) => [c.caseKind, c.state])).toEqual([['SAFETY', 'OPEN']]);
      expect(await signalsOf(cases[0]?.id ?? '')).toHaveLength(1);
      expect(await deliver(event, consumer)).toEqual({ outcome: 'duplicate' });
    });
  });

  test('D-5 out of order: a signal older than the resolution, delivered after it, opens a new case; the older duplicate redelivered is skipped', async () => {
    const def = definition('operations.manual-dispatch-required');
    const consumer = consumerOf(def.consumer);
    const subjectId = newId();
    const later = { ...signalFor(def, subjectId), occurred_at: '2026-11-30T12:00:00.000Z' };
    const earlier = { ...signalFor(def, subjectId), occurred_at: '2026-11-30T09:00:00.000Z' };
    await deliver(later, consumer);
    const [first] = await casesAbout(subjectId, 'SERVICE_REQUEST');
    if (first === undefined) throw new Error('no case');
    await takeAndResolve(first.id);
    // the earlier signal arrives after the resolution: the decision reads the cases as they are now
    expect(await deliver(earlier, consumer)).toEqual({ outcome: 'applied', result: 'applied' });
    const cases = await casesAbout(subjectId, 'SERVICE_REQUEST');
    expect(cases.map((c) => c.state)).toEqual(['RESOLVED', 'OPEN']);
    const second = cases[1];
    if (second === undefined) throw new Error('no second case');
    expect(
      (await signalsOf(second.id)).map((x) => [x.eventId, x.occurredAt.toISOString()]),
    ).toEqual([[earlier.event_id, '2026-11-30T09:00:00.000Z']]);
    // the first signal redelivered (its marker gone) is recorded already: skipped, nothing new
    expect(await handleAgain(later, consumer)).toBe('skipped');
    expect(await handleAgain(earlier, consumer)).toBe('skipped');
    expect(await casesAbout(subjectId, 'SERVICE_REQUEST')).toHaveLength(2);
    expect((await signalsOf(first.id)).map((x) => x.eventId)).toEqual([later.event_id]);
  });

  test.each(CASE_SIGNALS.map((d) => [d.consumer, d]))(
    'FIX-OPS-005 D-8, %s: out of order, a signal older than the resolution opens a new case; both redelivered are skipped; one OPS_CASE_CREATED per case',
    async (name, def) => {
      const consumer = consumerOf(name);
      const subjectId = newId();
      const later = { ...signalFor(def, subjectId), occurred_at: '2026-11-30T12:00:00.000Z' };
      const earlier = { ...signalFor(def, subjectId), occurred_at: '2026-11-30T09:00:00.000Z' };
      const subjectType = def.subjectOf(later.payload)?.subjectType ?? '';
      expect(await deliver(later, consumer)).toEqual({ outcome: 'applied', result: 'applied' });
      const [first] = await casesAbout(subjectId, subjectType);
      if (first === undefined) throw new Error('no case');
      await takeAndResolve(first.id);
      expect(await deliver(earlier, consumer)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await deliver(earlier, consumer)).toEqual({ outcome: 'duplicate' });
      expect(await handleAgain(later, consumer)).toBe('skipped');
      expect(await handleAgain(earlier, consumer)).toBe('skipped');
      const cases = await casesAbout(subjectId, subjectType);
      expect(cases.map((c) => c.state)).toEqual(['RESOLVED', 'OPEN']);
      for (const c of cases) {
        const created = (await readOutboxEvents(db(), { aggregateId: c.id })).filter(
          (e) => e.event_type === 'fixora.operations.ops_case_created',
        );
        expect(created, c.id).toHaveLength(1);
      }
    },
  );

  test('D-7, D-9 concurrency: two signals about one subject delivered at once end with one working case, two signal records and one OPS_CASE_CREATED', async () => {
    const def = definition('operations.credential-expired');
    const consumer = consumerOf(def.consumer);
    for (let round = 0; round < 3; round += 1) {
      const subjectId = newId();
      const a = signalFor(def, subjectId);
      const b = signalFor(def, subjectId);
      const outcomes = await Promise.all([deliver(a, consumer), deliver(b, consumer)]);
      expect(outcomes).toEqual([
        { outcome: 'applied', result: 'applied' },
        { outcome: 'applied', result: 'applied' },
      ]);
      const cases = await casesAbout(subjectId, 'TECHNICIAN');
      expect(cases).toHaveLength(1);
      const [only] = cases;
      if (only === undefined) throw new Error('no case');
      expect((await signalsOf(only.id)).map((x) => x.effect).sort()).toEqual(['LINKED', 'OPENED']);
      expect(
        (await readOutboxEvents(db(), { aggregateId: only.id })).map((e) => e.event_type),
      ).toEqual(['fixora.operations.ops_case_created']);
    }
  });

  test('a signal that needs no person writes nothing: NOTIFICATION_FAILED with escalate false', async () => {
    const def = definition('operations.notification-failed');
    const subjectId = newId();
    const attemptFailure = signalFor(def, subjectId, {
      final: false,
      escalate: false,
      outcome_code: 'FAILED_TRANSIENT',
      final_reason: null,
      delivery_attempt_id: newId(),
    });
    expect(await deliver(attemptFailure, consumerOf(def.consumer))).toEqual({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await casesAbout(subjectId, 'NOTIFICATION')).toEqual([]);
    expect(
      (await readAuditEvents(db(), { actorId: actorIdOf(def.consumer) })).filter(
        (a) => a.correlation_id === attemptFailure.correlation_id,
      ),
    ).toEqual([]);
  });

  test('FIX-ENG-007 D-6: NOTIFICATION_FAILED v2 is read as v1; a promotional refusal needs no person', async () => {
    const def = definition('operations.notification-failed');
    const examples = JSON.parse(
      readFileSync(
        `${ROOT}/contracts/events/engagement/notification_failed.v2.examples.json`,
        'utf8',
      ),
    ) as EventEnvelope[];
    const v2 = (index: number, subjectId: string): EventEnvelope => {
      const example = examples[index];
      if (example === undefined) throw new Error(`no v2 example ${String(index)}`);
      const event: EventEnvelope = {
        ...example,
        event_id: newId(),
        aggregate_id: subjectId,
        actor_type: 'user',
        actor_id: PRODUCER_ACTOR,
        correlation_id: newId(),
        payload: { ...example.payload, notification_id: subjectId },
      };
      const checked = validateEvent(contracts, event);
      if (!checked.ok) throw new Error(JSON.stringify(checked.issues));
      return event;
    };
    const finalId = newId();
    expect((await deliver(v2(0, finalId), consumerOf(def.consumer))).outcome).toBe('applied');
    expect(await casesAbout(finalId, 'NOTIFICATION')).toHaveLength(1);
    const refusedId = newId();
    expect(await deliver(v2(1, refusedId), consumerOf(def.consumer))).toEqual({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await casesAbout(refusedId, 'NOTIFICATION')).toEqual([]);
  });

  test('a credential that names no technician opens the case about the contractor (D-13)', async () => {
    const def = definition('operations.credential-expired');
    const contractorId = newId();
    const event = signalFor(def, newId(), { technician_id: null, contractor_id: contractorId });
    await deliver(event, consumerOf(def.consumer));
    expect((await casesAbout(contractorId, 'CONTRACTOR')).map((c) => c.caseKind)).toEqual([
      'CREDENTIAL',
    ]);
  });

  describe('D-9: a version conflict is retried once; a second fails the delivery', () => {
    /** A repository whose recordSignal first moves the case, as a concurrent staff command would. */
    function racing(times: number): OpsCaseRepository {
      let left = times;
      const recordSignal: OpsCaseRepository['recordSignal'] = async (
        tx,
        caseId,
        expectedVersion,
        input,
      ) => {
        if (left > 0) {
          left -= 1;
          const current = await opsCaseRepository.loadCase(tx, caseId);
          if (current === undefined) throw new Error('no case');
          await opsCaseRepository.saveCase(tx, {
            id: current.id,
            version: current.version,
            state: current.state,
            opsQueueId: current.opsQueueId,
          });
        }
        return opsCaseRepository.recordSignal(tx, caseId, expectedVersion, input);
      };
      return Object.freeze({ ...opsCaseRepository, recordSignal });
    }
    const runtimeWith = (cases: OpsCaseRepository): CaseIntakeRuntime => {
      const operations: OperationsRuntime = Object.freeze({
        cases,
        queues: opsQueueRepository,
        actions: manualActionRepository,
        escalationReasons: Object.freeze([]),
        manualActionKinds: Object.freeze([]),
        manualActionReasons: Object.freeze({}),
        manualActionPorts: Object.freeze({}),
        manualActionPortTimeoutMs: 1000,
        logger,
        counter: NOOP_TELEMETRY.counter(OPERATIONS_COMMANDS_COUNTER),
        outbox,
        audit: (tx: Transaction, input: Parameters<typeof recordAuditEvent>[1]) =>
          recordAuditEvent(tx, input),
        clock: () => new Date(),
      });
      return { operations, systemActors: SYSTEM_ACTORS };
    };
    const def = definition('operations.safety-escalated');
    const open = async (subjectId: string) => {
      await deliver(signalFor(def, subjectId), consumerOf(def.consumer));
      const [opened] = await casesAbout(subjectId, 'DIAGNOSTIC_CASE');
      if (opened === undefined) throw new Error('no case');
      return opened;
    };
    const linkWith = (cases: OpsCaseRepository, event: EventEnvelope) =>
      runWithContext({ correlation_id: event.correlation_id, request_id: `j-${newId()}` }, () =>
        db().transaction((tx) => intakeSignal(runtimeWith(cases), tx, def, event)),
      );

    test('one conflict: the case is reloaded and the signal linked', async () => {
      const subjectId = newId();
      const opened = await open(subjectId);
      const outcome = await linkWith(racing(1), signalFor(def, subjectId));
      expect(outcome).toEqual({ effect: 'applied', signal: 'LINKED', caseId: opened.id });
      expect((await signalsOf(opened.id)).map((s) => s.effect)).toEqual(['OPENED', 'LINKED']);
    });

    test('two conflicts: VERSION_CONFLICT fails the delivery and nothing is written', async () => {
      const subjectId = newId();
      const opened = await open(subjectId);
      const before = await inTx((tx) => opsCaseRepository.loadCase(tx, opened.id));
      const error = await linkWith(racing(2), signalFor(def, subjectId)).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(await inTx((tx) => opsCaseRepository.loadCase(tx, opened.id))).toEqual(before);
      expect((await signalsOf(opened.id)).map((s) => s.effect)).toEqual(['OPENED']);
    });
  });

  test('D-8 atomicity: a command whose transaction rolls back after its event leaves neither the change nor the event', async () => {
    const app = composeOperationsApplication({
      database: db(),
      logger,
      escalationReasons: [],
      outbox,
    });
    const staff = { type: 'user' as const, userId: newId() };
    const caseId = newId();
    const failure = new Error('rolled back after the command');
    const outcome = await runWithContext({ correlation_id: newId(), request_id: 'r' }, () =>
      db().transaction(async (tx) => {
        await app.commands.createOpsCase(tx, {
          actor: staff,
          caseId,
          caseKind: 'SAFETY',
          subjectType: 'WORK_ORDER',
          subjectId: newId(),
        });
        expect(
          (await tx.query('SELECT 1 FROM operations.ops_cases WHERE id = $1', [caseId])).rows,
        ).toHaveLength(1);
        throw failure;
      }),
    ).catch((error: unknown) => error);
    expect(outcome).toBe(failure);
    expect(await inTx((tx) => opsCaseRepository.loadCase(tx, caseId))).toBeUndefined();
    expect(await readOutboxEvents(db(), { aggregateId: caseId })).toEqual([]);
    // and committed, the case and its event are both there
    await runWithContext({ correlation_id: newId(), request_id: 'r2' }, () =>
      db().transaction((tx) =>
        app.commands.createOpsCase(tx, {
          actor: staff,
          caseId,
          caseKind: 'SAFETY',
          subjectType: 'WORK_ORDER',
          subjectId: newId(),
        }),
      ),
    );
    expect(
      (await readOutboxEvents(db(), { aggregateId: caseId })).map((e) => [
        e.event_type,
        e.actor_type,
        e.actor_id,
      ]),
    ).toEqual([['fixora.operations.ops_case_created', 'user', staff.userId]]);
  });

  test('D-11 (OD-W8-05 B): with no SLA target SLAMonitor and StaleCaseReminder compute and publish nothing', async () => {
    const monitor = await inTx((tx) => OPERATIONS_SLA_JOBS.slaMonitor(tx));
    const reminder = await inTx((tx) => OPERATIONS_SLA_JOBS.staleCaseReminder(tx));
    for (const result of [monitor, reminder]) {
      expect(result.targets).toBe(0);
      expect(result.flagged).toBe(0);
      expect(result.queues).toBeGreaterThanOrEqual(6);
    }
  });
});
