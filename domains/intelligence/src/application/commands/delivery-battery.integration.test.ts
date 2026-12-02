import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import type { EventConsumer } from '@fixora/platform-idempotency';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES, PROJECTED_EVENT_TYPES } from '../../contracts/events.js';
import { evaluationRepository } from '../../infrastructure/repositories/evaluation-repository.js';
import {
  ALLOWED_NAMES,
  ALLOWED_NUMERIC,
  EXPECTED_COLUMN_LINES,
  FORBIDDEN_NAME,
  FORBIDDEN_TYPE,
} from '../../infrastructure/repositories/column-scan.test-support.js';
import {
  RollBack,
  newId,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/intelligence.test-support.js';
import {
  type WorkerHarness,
  composeWorkerFor,
  deliver,
  envelopeOf,
  withContext,
} from './application.test-support.js';
import { intelligenceFingerprint, intelligenceRowsText } from './battery.test-support.js';
import { ACCOUNT_SOURCE_DOMAIN, ERASURE_CONSUMERS } from './erasure-consumers.js';
import {
  AI_TRAINING_EVALUATION,
  CONSENT_WITHDRAWN_CONSUMER,
  EVALUATION_CONSUMERS,
  TECHNICIAN_CONFIRMED,
} from './evaluation-consumers.js';
import { projectionConsumerName } from './projection-consumers.js';

/**
 * FIX-INT-005 plan D-9 to D-11 (requirement "duplicate-delivery battery over FIX-INT-004's
 * consumers", steps 2 and 5) against a real PostgreSQL, over the composed worker with a scripted
 * live consent read and the real outbox.
 *
 * - **Duplicate delivery, all twenty consumers.** One row per consumer; the inventory holds the
 *   rows equal to the worker's consumers. Each row's event is first shown to do its work (the
 *   battery is not vacuous), then delivered again (the marker answers `duplicate`), then handed to
 *   the handler with no marker (a delivery past the marker horizon): nothing Intelligence can
 *   write changes (the D-4 fingerprint). A concurrent pair of a fresh event of the same kind
 *   writes exactly what one delivery writes (the same row and audit counts).
 * - **Consent (step 5; OD-W9-14).** For each consumer of the evaluation loop, at the moment of its
 *   own write: a consent that is no longer granted, that cannot be read, or that answers anything
 *   but `GRANTED` writes nothing. A withdrawal deletes what exists and later events of the same
 *   case write nothing.
 * - **No person, contact data or free text is kept (step 2).** Events whose payloads carry an
 *   email address, a phone number, a street address, a note and a media reference run through
 *   every consumer; no `intelligence` row, audit row, announced event or log line holds any of
 *   them, and the person's id is held only by the person-linked tables.
 */
const T = CONSUMED_EVENT_TYPES;
const E = EVALUATION_CONSUMERS;
const X = ERASURE_CONSUMERS;
const hour = (h: number): Date => new Date(Date.UTC(2026, 11, 8, h));
const START = new Date('2026-12-10T12:00:00.000Z');

/** What no Intelligence store may hold; every scenario's payloads carry all of them. */
const NEEDLES = Object.freeze({
  contact_email: 'needle.person@example.test',
  contact_phone: '+15550100977',
  street_address: '77 Needle Lane, Unit 4',
  technician_note: 'NEEDLE free text: pilot light smells of gas',
  media_object_key: 'private/media/needle-9c1f.jpg',
  display_name: 'Needle Person',
});

interface Scenario {
  /** Deliveries that must have happened before the row's event can do its work. */
  readonly before: readonly (readonly [string, ReturnType<typeof envelopeOf>])[];
  readonly event: ReturnType<typeof envelopeOf>;
  readonly person?: string;
  /** The diagnostic case whose evaluation announces its stages. */
  readonly diagnosticCase?: string;
}

describe('FIX-INT-005: duplicate delivery over the twenty consumers, consent at every write, and nothing personal kept', () => {
  const { db } = useTestDatabase(testing, { beforeAll, afterAll });
  let h: WorkerHarness;
  let consumers: readonly EventConsumer[];
  const actorIds = SYSTEM_ACTORS.entries
    .filter((e) => e.key.startsWith('intelligence.'))
    .map((e) => e.actor_id);
  beforeAll(async () => {
    h = composeWorkerFor(db(), { now: START });
    consumers = [
      ...h.worker.projectionConsumers,
      ...h.worker.evaluationConsumers,
      ...h.worker.erasureConsumers,
    ];
    // the one projection row exists before the rows are counted (its first consumer creates it)
    const [first] = h.worker.projectionConsumers;
    if (first === undefined) throw new Error('no projection consumer');
    await deliver(db(), first, envelopeOf({ eventType: first.eventType, payload: {} }));
  });

  const consumer = (name: string): EventConsumer => {
    const found = consumers.find((c) => c.name === name);
    if (found === undefined) throw new Error(`no consumer ${name}`);
    return found;
  };
  const send = async (name: string, envelope: ReturnType<typeof envelopeOf>) => {
    const outcome = await deliver(db(), consumer(name), envelope);
    return outcome.outcome === 'applied' ? outcome.result : 'duplicate';
  };
  /** The handler with no marker, as a delivery past the marker horizon runs it. */
  const unmarked = (name: string, envelope: ReturnType<typeof envelopeOf>) =>
    withContext(() => db().transaction((tx) => consumer(name).handle(tx, envelope)));
  const audits = (actorId: string) => readAuditEvents(db(), { actorId });
  const fingerprint = () => intelligenceFingerprint(db(), actorIds, audits);
  /** Row counts of every `intelligence` table and the audit rows of the Intelligence actors. */
  const counts = async (diagnosticCase?: string): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    await db().transaction(async (tx) => {
      const tables = await tx.query<{ name: string }>(
        `SELECT table_name AS name FROM information_schema.tables
          WHERE table_schema = 'intelligence' AND table_type = 'BASE TABLE' ORDER BY table_name`,
      );
      for (const { name } of tables.rows) {
        const result = await tx.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM intelligence.${name}`,
        );
        out[name] = Number(result.rows[0]?.n);
      }
    });
    let audit = 0;
    for (const actorId of actorIds) audit += (await audits(actorId)).length;
    out.audit = audit;
    // the announcements of the case's evaluation (the outbox is read by aggregate only)
    if (diagnosticCase !== undefined) {
      const [evaluation] = await db().transaction((tx) =>
        evaluationRepository.listEvaluationsOfCase(tx, diagnosticCase),
      );
      out.announced =
        evaluation === undefined
          ? 0
          : (await readOutboxEvents(db(), { aggregateId: evaluation.id })).length;
    }
    return out;
  };
  const delta = (before: Record<string, number>, after: Record<string, number>) =>
    Object.fromEntries(
      Object.keys(after)
        .map((k) => [k, (after[k] ?? 0) - (before[k] ?? 0)] as const)
        .filter(([, n]) => n !== 0),
    );

  /** The envelopes of one consenting person's diagnostic case, every payload carrying the needles. */
  function loop() {
    const ids = {
      user: newId(),
      diagnosticCase: newId(),
      analysis: newId(),
      serviceRequest: newId(),
      workOrder: newId(),
      reviewer: newId(),
    };
    h.consent.grant(ids.user);
    // as a real event: the envelope's actor is the person who acted
    const of = (eventType: string, at: number, payload: Record<string, unknown>) => ({
      ...envelopeOf({ eventType, occurredAt: hour(at), payload: { ...payload, ...NEEDLES } }),
      actor_id: ids.user,
    });
    const e = {
      caseCreated: of(T.DIAGNOSTIC_CASE_CREATED, 1, {
        diagnostic_case_id: ids.diagnosticCase,
        created_by_user_id: ids.user,
        property_id: newId(),
      }),
      prediction: of(T.AI_ANALYSIS_COMPLETED, 2, {
        diagnostic_case_id: ids.diagnosticCase,
        analysis_id: ids.analysis,
        outcome: 'RESULT_READY',
        model_version_id: newId(),
        prompt_version_id: null,
        rule_version_id: newId(),
      }),
      humanReview: of(T.HUMAN_REVIEW_COMPLETED, 3, {
        analysis_id: ids.analysis,
        outcome: 'SAFETY_ESCALATION',
        reviewer: ids.reviewer,
      }),
      serviceRequested: of(T.SERVICE_REQUESTED, 4, {
        diagnostic_case_id: ids.diagnosticCase,
        service_request_id: ids.serviceRequest,
        requester_user_id: ids.user,
      }),
      workOrderCreated: of(T.WORK_ORDER_CREATED, 5, {
        service_request_id: ids.serviceRequest,
        work_order_id: ids.workOrder,
      }),
      technicianFinding: of(T.TECHNICIAN_FINDING_RECORDED, 6, {
        work_order_id: ids.workOrder,
        supersedes_finding_id: null,
        source_type: TECHNICIAN_CONFIRMED,
      }),
      serviceOutcome: of(T.SERVICE_OUTCOME_RECORDED, 7, {
        work_order_id: ids.workOrder,
        supersedes_outcome_id: null,
        outcome_code: 'REPAIRED',
      }),
      withdrawal: of(T.CONSENT_WITHDRAWN, 8, {
        user_id: ids.user,
        consent_type: AI_TRAINING_EVALUATION,
        scope: 'account',
      }),
    };
    /** The loop's steps in order, as `[consumer, envelope]`. */
    const steps = [
      [E.caseCreated, e.caseCreated],
      [E.prediction, e.prediction],
      [E.humanReview, e.humanReview],
      [E.serviceRequested, e.serviceRequested],
      [E.workOrderCreated, e.workOrderCreated],
      [E.technicianFinding, e.technicianFinding],
      [E.serviceOutcome, e.serviceOutcome],
    ] as const;
    return { ids, e, steps };
  }
  /** A person's erasure protocol events. */
  function erasure() {
    const userId = newId();
    const accountIntentId = newId();
    const of = (eventType: string, payload: Record<string, unknown>) =>
      envelopeOf({ eventType, payload: { ...payload, ...NEEDLES } });
    return {
      userId,
      due: of(T.USER_DELETION_DUE, { user_id: userId, effective_at: START.toISOString() }),
      requested: of(T.ACCOUNT_ERASURE_REQUESTED, {
        intent_id: accountIntentId,
        generation: 1,
        user_id: userId,
        requested_at: START.toISOString(),
      }),
      cleared: of(T.TRUST_RISK_DELETION_CLEARED, {
        intent_id: accountIntentId,
        generation: 1,
        source_domain: ACCOUNT_SOURCE_DOMAIN,
        decided_at: '2026-12-10T13:00:00.000Z',
        window_ends_at: '2026-12-20T00:00:00.000Z',
      }),
      vetoed: of(T.TRUST_RISK_DELETION_VETOED, {
        intent_id: accountIntentId,
        generation: 1,
        source_domain: ACCOUNT_SOURCE_DOMAIN,
        decided_at: '2026-12-10T13:00:00.000Z',
      }),
    };
  }

  /** One row per consumer: a fresh scenario in which the consumer's event does its work. */
  const ROWS: Readonly<Record<string, () => Scenario>> = {
    ...Object.fromEntries(
      Object.entries(PROJECTED_EVENT_TYPES).map(([constant, eventType]) => [
        projectionConsumerName(constant),
        (): Scenario => ({
          before: [],
          event: envelopeOf({ eventType, payload: { ...NEEDLES }, marketId: newId() }),
        }),
      ]),
    ),
    ...Object.fromEntries(
      Object.values(E).map((name, index) => [
        name,
        (): Scenario => {
          const l = loop();
          const own = l.steps[index];
          if (own === undefined) throw new Error(`no step ${name}`);
          return {
            before: l.steps.slice(0, index),
            event: own[1],
            person: l.ids.user,
            diagnosticCase: l.ids.diagnosticCase,
          };
        },
      ]),
    ),
    [CONSENT_WITHDRAWN_CONSUMER]: () => {
      const l = loop();
      return { before: l.steps, event: l.e.withdrawal, person: l.ids.user };
    },
    [X.deletionDue]: () => {
      const p = erasure();
      return { before: [], event: p.due, person: p.userId };
    },
    [X.erasureRequested]: () => {
      const p = erasure();
      return { before: [], event: p.requested, person: p.userId };
    },
    [X.cleared]: () => {
      const p = erasure();
      return { before: [[X.erasureRequested, p.requested]], event: p.cleared, person: p.userId };
    },
    [X.vetoed]: () => {
      const p = erasure();
      return { before: [[X.erasureRequested, p.requested]], event: p.vetoed, person: p.userId };
    },
  };
  const prepare = async (name: string): Promise<Scenario> => {
    const build = ROWS[name];
    if (build === undefined) throw new Error(`no row ${name}`);
    const scenario = build();
    for (const [before, envelope] of scenario.before) {
      expect(await send(before, envelope), `${name}: ${before}`).toBe('applied');
    }
    return scenario;
  };

  test('the battery covers exactly the twenty consumers the worker composes', () => {
    expect(consumers).toHaveLength(20);
    expect(Object.keys(ROWS).sort()).toEqual(consumers.map((c) => c.name).sort());
    expect(actorIds.length).toBeGreaterThanOrEqual(12);
  });

  for (const name of [
    ...Object.keys(PROJECTED_EVENT_TYPES).map(projectionConsumerName),
    ...Object.values(E),
    CONSENT_WITHDRAWN_CONSUMER,
    ...Object.values(X),
  ]) {
    test(`${name}: delivered twice, handled again with no marker and delivered by two workers at once, it writes once`, async () => {
      const single = await prepare(name);
      const before = await counts(single.diagnosticCase);
      const untouched = await fingerprint();
      expect(await send(name, single.event)).toBe('applied');
      const afterOnce = await counts(single.diagnosticCase);
      const once = delta(before, afterOnce);
      const applied = await fingerprint();
      // the event did something: a redelivery that writes nothing proves nothing otherwise
      expect(applied).not.toBe(untouched);

      // the counts include the announcements of the case's evaluation, which the fingerprint of
      // the `intelligence` tables cannot see (review M-4)
      expect(await send(name, single.event)).toBe('duplicate');
      expect(await fingerprint()).toBe(applied);
      expect(await counts(single.diagnosticCase)).toEqual(afterOnce);
      // past the marker horizon the handler runs again: its own keys hold
      expect(await unmarked(name, single.event)).toBe('skipped');
      expect(await fingerprint()).toBe(applied);
      expect(await counts(single.diagnosticCase)).toEqual(afterOnce);

      const pair = await prepare(name);
      const beforePair = await counts(pair.diagnosticCase);
      const outcomes = await Promise.all([
        send(name, pair.event),
        send(name, pair.event),
        send(name, pair.event),
      ]);
      expect([...outcomes].sort()).toEqual(['applied', 'duplicate', 'duplicate']);
      expect(delta(beforePair, await counts(pair.diagnosticCase))).toEqual(once);

      // two handlers at once with no marker between them: only the handler's own keys and locks
      // decide, and still one application is written
      const bare = await prepare(name);
      const beforeBare = await counts(bare.diagnosticCase);
      const settled = await Promise.allSettled([
        unmarked(name, bare.event),
        unmarked(name, bare.event),
      ]);
      const effects = settled
        .filter((r): r is PromiseFulfilledResult<'applied' | 'skipped'> => r.status === 'fulfilled')
        .map((r) => r.value);
      // the other is skipped, or refused on the row's key and retried by the runner
      expect(effects.filter((e) => e === 'applied')).toHaveLength(1);
      expect(delta(beforeBare, await counts(bare.diagnosticCase))).toEqual(once);
    }, 60_000);
  }

  describe('step 5: the consent is read live at every write of the evaluation loop (OD-W9-14)', () => {
    for (const [index, name] of Object.values(E).entries()) {
      test(`${name}: a consent no longer granted, one that cannot be read and an answer that is not GRANTED each write nothing`, async () => {
        for (const answer of ['NOT_GRANTED', 'THROW', 'OTHER'] as const) {
          const l = loop();
          for (const [before, envelope] of l.steps.slice(0, index)) {
            expect(await send(before, envelope)).toBe('applied');
          }
          const own = l.steps[index];
          if (own === undefined) throw new Error('no step');
          const before = await fingerprint();
          const asked = h.consent.asked.length;
          h.consent.answers.set(l.ids.user, answer);
          if (answer === 'NOT_GRANTED') {
            expect(await send(name, own[1]), answer).toBe('skipped');
          } else {
            // unverifiable: retried by the runner, never treated as a yes
            expect(await rejection(send(name, own[1])), answer).toBeInstanceOf(Error);
          }
          expect(h.consent.asked.slice(asked), answer).toContain(l.ids.user);
          expect(await fingerprint(), answer).toBe(before);
          // the read was the reason: granted again, the same event does its work
          h.consent.grant(l.ids.user);
          expect(await send(name, own[1]), answer).toBe(
            answer === 'NOT_GRANTED' ? 'duplicate' : 'applied',
          );
        }
      }, 60_000);
    }

    test('a withdrawal deletes every record of the person, and every later event of the same case writes nothing', async () => {
      const l = loop();
      for (const [name, envelope] of l.steps.slice(0, 5)) await send(name, envelope);
      const held = (await intelligenceRowsText(db())).text;
      expect(held).toContain(l.ids.user);
      expect(held).toContain(l.ids.diagnosticCase);

      h.consent.answers.set(l.ids.user, 'NOT_GRANTED');
      expect(await send(CONSENT_WITHDRAWN_CONSUMER, l.e.withdrawal)).toBe('applied');
      const after = (await intelligenceRowsText(db())).text;
      for (const id of Object.values(l.ids)) expect(after).not.toContain(id);

      const before = await fingerprint();
      // the rest of the loop, and fresh events of every stage of the same case
      const again = loop();
      const later = [
        l.steps[5],
        l.steps[6],
        ...again.steps.map(
          ([name, envelope]) =>
            [
              name,
              {
                ...envelope,
                payload: JSON.parse(
                  JSON.stringify(envelope.payload)
                    .replaceAll(again.ids.user, l.ids.user)
                    .replaceAll(again.ids.diagnosticCase, l.ids.diagnosticCase)
                    .replaceAll(again.ids.analysis, l.ids.analysis)
                    .replaceAll(again.ids.serviceRequest, l.ids.serviceRequest)
                    .replaceAll(again.ids.workOrder, l.ids.workOrder),
                ) as Record<string, unknown>,
              },
            ] as const,
        ),
      ];
      for (const step of later) {
        expect(await send(step[0], step[1]), step[0]).toBe('skipped');
      }
      expect(await fingerprint()).toBe(before);
    });
  });

  test('step 2: no contact data, address, note, media reference or name of any payload is kept anywhere; the person is held only by the person-linked tables', async () => {
    // a whole loop, a withdrawal-free person, an erasure protocol and every projected type
    const l = loop();
    for (const [name, envelope] of l.steps) expect(await send(name, envelope)).toBe('applied');
    const p = erasure();
    await send(X.deletionDue, p.due);
    await send(X.erasureRequested, p.requested);
    await send(X.cleared, p.cleared);

    const rows = await intelligenceRowsText(db());
    expect(rows.tables).toHaveLength(11);
    const auditText = JSON.stringify((await Promise.all(actorIds.map((id) => audits(id)))).flat());
    const evaluation = await db().transaction((tx) =>
      evaluationRepository.listEvaluationsOfCase(tx, l.ids.diagnosticCase),
    );
    const announced = JSON.stringify(
      await readOutboxEvents(db(), { aggregateId: evaluation[0]?.id ?? '' }),
    );
    expect(JSON.parse(announced)).toHaveLength(4);
    const logs = JSON.stringify(h.sink.records);
    for (const [where, text] of [
      ['a table', rows.text],
      ['an audit row', auditText],
      ['an announced event', announced],
      ['a log line', logs],
    ] as const) {
      for (const [field, needle] of Object.entries(NEEDLES)) {
        expect(text.includes(needle), `${field} in ${where}`).toBe(false);
        // a table row has no key names; the other three are JSON
        if (where !== 'a table') {
          expect(text.includes(field), `${field} (the key) in ${where}`).toBe(false);
        }
      }
    }
    // the person: in the person-linked tables only, never in an audit row, an event or a log line
    // the staff reviewer of the human review is a person too, and is kept nowhere at all
    expect(
      [rows.text, auditText, announced, logs].some((text) => text.includes(l.ids.reviewer)),
    ).toBe(false);
    for (const person of [l.ids.user, p.userId]) {
      for (const [where, text] of [
        ['an audit row', auditText],
        ['an announced event', announced],
        ['a log line', logs],
      ] as const) {
        expect(text.includes(person), `the person in ${where}`).toBe(false);
      }
      const holding = rows.text
        .split('\n')
        .filter((line) => line.includes(person))
        .map((line) => line.slice(0, line.indexOf('=')));
      for (const table of holding) {
        expect(['model_evaluations', 'evaluation_links', 'erasure_intents'], table).toContain(
          table,
        );
      }
      expect(holding.length).toBeGreaterThan(0);
    }
    // the case and the other references reach no log line either
    for (const id of Object.values(l.ids)) expect(logs.includes(id)).toBe(false);
  });

  test('step 2: the column scan fails when a forbidden column is added by hand, by its name, by its type and by the pinned list', async () => {
    interface Column extends Record<string, unknown> {
      table_name: string;
      column_name: string;
      data_type: string;
    }
    const pinned = new Set(EXPECTED_COLUMN_LINES.map((line) => line.slice(0, line.indexOf(' '))));
    const scan = async (tx: Parameters<Parameters<ReturnType<typeof db>['transaction']>[0]>[0]) => {
      const { rows } = await tx.query<Column>(
        `SELECT table_name, column_name, data_type FROM information_schema.columns
          WHERE table_schema = 'intelligence'`,
      );
      return {
        named: rows
          .filter(
            (c) =>
              FORBIDDEN_NAME.test(c.column_name) &&
              !ALLOWED_NAMES.has(`${c.table_name}.${c.column_name}`),
          )
          .map((c) => `${c.table_name}.${c.column_name}`)
          .sort(),
        typed: rows
          .filter(
            (c) =>
              FORBIDDEN_TYPE.test(c.data_type) &&
              !ALLOWED_NUMERIC.has(`${c.table_name}.${c.column_name}`),
          )
          .map((c) => `${c.table_name}.${c.column_name}`)
          .sort(),
        // against the pinned list itself: any column it does not hold, whatever its name
        unpinned: rows
          .map((c) => `${c.table_name}.${c.column_name}`)
          .filter((c) => !pinned.has(c))
          .sort(),
        missing: [...pinned].filter(
          (c) => !rows.some((r) => `${r.table_name}.${r.column_name}` === c),
        ),
      };
    };
    const clean = await db().transaction(scan);
    expect(clean).toMatchObject({ named: [], typed: [], unpinned: [], missing: [] });

    // added by hand inside a transaction that is rolled back: the schema is never changed
    let dirty: Awaited<ReturnType<typeof scan>> | undefined;
    const error = await rejection(
      db().transaction(async (tx) => {
        await tx.query('ALTER TABLE intelligence.model_evaluations ADD COLUMN reviewer_note text');
        await tx.query('ALTER TABLE intelligence.evaluation_links ADD COLUMN contact_email text');
        await tx.query('ALTER TABLE intelligence.analytics_facts ADD COLUMN street_address text');
        await tx.query('ALTER TABLE intelligence.metric_values ADD COLUMN detail jsonb');
        // a name the patterns do not know is still caught: the columns are pinned
        await tx.query('ALTER TABLE intelligence.metric_values ADD COLUMN extra_code text');
        dirty = await scan(tx);
        throw new RollBack();
      }),
    );
    expect(error).toBeInstanceOf(RollBack);
    expect(dirty?.named).toEqual([
      'analytics_facts.street_address',
      'evaluation_links.contact_email',
      'model_evaluations.reviewer_note',
    ]);
    expect(dirty?.typed).toEqual(['metric_values.detail']);
    expect(dirty?.unpinned).toEqual([
      'analytics_facts.street_address',
      'evaluation_links.contact_email',
      'metric_values.detail',
      'metric_values.extra_code',
      'model_evaluations.reviewer_note',
    ]);
    expect(await db().transaction(scan)).toEqual(clean);
  });
});
