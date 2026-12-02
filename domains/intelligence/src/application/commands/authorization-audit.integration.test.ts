import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type IntelligenceApplication,
  composeIntelligenceApplication,
} from '../../contracts/application.js';
import { OPERATIONAL_EVENT_COUNTS } from '../../contracts/events.js';
import { projectionRepository } from '../../infrastructure/repositories/projection-repository.js';
import {
  newId,
  newPrediction,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/intelligence.test-support.js';
import {
  PREDICTION_ACTOR,
  type WorkerHarness,
  composeWorkerFor,
  testOutbox,
  withContext,
} from './application.test-support.js';
import { intelligenceFingerprint, intelligenceRowsText } from './battery.test-support.js';

/**
 * FIX-INT-005 plan D-6, D-12 (requirement steps 1 and 6) against a real PostgreSQL: who may run a
 * command, below the routes, and what the audit trail holds.
 *
 * - **Command-level matrix.** One row per key of `application.commands` (3). The two staff
 *   commands refuse every actor that is not a user with an id (a registered system actor, a user
 *   with no id, a malformed id, an unknown actor type, no actor); the system command refuses every
 *   actor that is not a system actor with an id. Nothing is written by a refusal.
 * - **Audit (step 6).** `DefineMetric` and `RebuildProjection` are audited with the actor and the
 *   reason, in the command's transaction; the reason is kept in the audit row only; a refused
 *   attempt leaves no row. The audit actions of the source are inventoried (a new one fails here
 *   until it is listed).
 */
const REASON_NEEDLE = 'NEEDLE-reason: the weekly review asked for it';

describe('FIX-INT-005: command-level authorization and the audit trail', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let h: WorkerHarness;
  let app: IntelligenceApplication;
  const systemIds = SYSTEM_ACTORS.entries
    .filter((e) => e.key.startsWith('intelligence.'))
    .map((e) => e.actor_id);
  const staffIds: string[] = [];
  const staff = () => {
    const actor = { type: 'user' as const, userId: newId() };
    staffIds.push(actor.userId);
    return actor;
  };
  beforeAll(() => {
    h = composeWorkerFor(db());
    app = composeIntelligenceApplication({
      database: db(),
      logger: h.logger,
      minimumGroupSize: null,
      outbox: testOutbox(),
      evaluationConsent: h.consent.reader,
    });
  });

  const run = <T>(work: (tx: Transaction) => Promise<T>) => withContext(() => inTx(work));
  const audits = (actorId: string) => readAuditEvents(db(), { actorId });
  const fingerprint = () => intelligenceFingerprint(db(), [...systemIds, ...staffIds], audits);
  /** A CURRENT projection of the one key, at its present version. */
  const currentProjection = async () => {
    await run(async (tx) => {
      const ensured = await projectionRepository.ensureProjection(tx, OPERATIONAL_EVENT_COUNTS);
      if (ensured.state === 'PENDING') {
        await tx.query(
          "UPDATE intelligence.event_projections SET state = 'CURRENT' WHERE id = $1",
          [ensured.id],
        );
      }
    });
    const found = await run((tx) =>
      projectionRepository.findProjection(tx, OPERATIONAL_EVENT_COUNTS),
    );
    if (found === undefined) throw new Error('no projection');
    return found;
  };

  /** Actors a staff command must refuse, each a contract fault (`TypeError`), never a decision. */
  const NOT_A_STAFF_USER: readonly (readonly [string, unknown])[] = [
    ['a registered system actor', PREDICTION_ACTOR],
    ['a system actor by key', { type: 'system', actorId: 'intelligence.compute-metrics' }],
    ['a user with no id', { type: 'user' }],
    ['a user with a malformed id', { type: 'user', userId: 'not-a-uuid' }],
    ['a user id under another field', { type: 'user', id: newId() }],
    ['an unknown actor type', { type: 'partner', userId: newId() }],
    ['a bare id', newId()],
    ['no actor', undefined],
    ['null', null],
  ];
  const NOT_A_SYSTEM_ACTOR: readonly (readonly [string, unknown])[] = [
    ['a staff user', { type: 'user', userId: newId() }],
    ['a system actor by key', { type: 'system', actorId: 'intelligence.evaluation-prediction' }],
    ['a system actor with no id', { type: 'system' }],
    ['an unknown actor type', { type: 'service', actorId: newId() }],
    ['no actor', undefined],
    ['null', null],
  ];

  test('the command rows are exactly the commands the application exposes', () => {
    expect(Object.keys(app.commands).sort()).toEqual([
      'defineMetric',
      'rebuildProjection',
      'recordModelEvaluation',
    ]);
  });

  test('DefineMetric refuses every actor that is not a staff user, and writes nothing', async () => {
    const before = await fingerprint();
    for (const [label, actor] of NOT_A_STAFF_USER) {
      const error = await rejection(
        run((tx) =>
          app.commands.defineMetric(tx, {
            actor,
            metricKey: 'MANUAL_DISPATCHES',
            body: { reason: 'x' },
          }),
        ),
      );
      expect(error, label).toBeInstanceOf(TypeError);
      // the command's own check, before any read or write: not a later layer's refusal
      expect(String(error), label).toContain('DefineMetric: actor must be');
    }
    expect(await fingerprint()).toBe(before);
  });

  test('RebuildProjection refuses every actor that is not a staff user, and writes nothing', async () => {
    const current = await currentProjection();
    const before = await fingerprint();
    for (const [label, actor] of NOT_A_STAFF_USER) {
      const error = await rejection(
        run((tx) =>
          app.commands.rebuildProjection(tx, {
            actor,
            projectionKey: OPERATIONAL_EVENT_COUNTS,
            expectedVersion: current.version,
            body: { expected_version: current.version, reason: 'x' },
          }),
        ),
      );
      expect(error, label).toBeInstanceOf(TypeError);
      // the command's own check, before any read or write: not a later layer's refusal
      expect(String(error), label).toContain('RebuildProjection: actor must be');
    }
    expect(await fingerprint()).toBe(before);
    expect((await currentProjection()).state).toBe('CURRENT');
  });

  test('RecordModelEvaluation refuses every actor that is not a system actor; a system actor that is not registered cannot announce, so nothing is written', async () => {
    const prediction = newPrediction();
    h.consent.grant(prediction.subjectUserId);
    const input = (actor: unknown) => ({
      actor: actor as never,
      stage: 'AI_PREDICTION' as const,
      diagnosticCaseId: prediction.diagnosticCaseId,
      subjectUserId: prediction.subjectUserId,
      prediction: { ...prediction.prediction, classification: null, confidence: null },
    });
    const before = await fingerprint();
    for (const [label, actor] of NOT_A_SYSTEM_ACTOR) {
      const error = await rejection(
        run((tx) => app.commands.recordModelEvaluation(tx, input(actor))),
      );
      expect(error, label).toBeInstanceOf(TypeError);
      // the command's own check, before any read or write: not a later layer's refusal
      expect(String(error), label).toContain('RecordModelEvaluation: actor must be');
    }
    // a well-formed system actor nobody registered: the outbox refuses its event, the record rolls back
    const unregistered = { type: 'system', actorId: newId() };
    expect(
      await rejection(run((tx) => app.commands.recordModelEvaluation(tx, input(unregistered)))),
    ).toBeInstanceOf(Error);
    expect(await fingerprint()).toBe(before);
    // the same input from the registered consumer actor is recorded
    const recorded = await run((tx) =>
      app.commands.recordModelEvaluation(tx, input(PREDICTION_ACTOR)),
    );
    expect(recorded.outcome).toBe('created');
    expect(await fingerprint()).not.toBe(before);
  });

  test('step 6: DefineMetric is audited with the actor and the reason, in its own transaction; the reason is kept nowhere else; a refusal leaves no row', async () => {
    const actor = staff();
    const refused = staff();
    // refused: an unlisted key, a missing reason, a stale version
    for (const input of [
      { metricKey: 'NOT_LISTED', body: { reason: REASON_NEEDLE } },
      { metricKey: 'MANUAL_DISPATCHES', body: {} },
      { metricKey: 'MANUAL_DISPATCHES', body: { reason: REASON_NEEDLE, expected_version: 7 } },
    ]) {
      await rejection(run((tx) => app.commands.defineMetric(tx, { actor: refused, ...input })));
    }
    expect(await audits(refused.userId)).toEqual([]);

    const result = await run((tx) =>
      app.commands.defineMetric(tx, {
        actor,
        metricKey: 'MANUAL_DISPATCHES',
        body: { reason: REASON_NEEDLE },
      }),
    );
    const rows = await audits(actor.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'user',
      actor_id: actor.userId,
      action: 'intelligence.metric.defined',
      resource_type: 'metric_definition',
      resource_id: result.aggregateId,
      reason: REASON_NEEDLE,
      before_summary: { metric_key: 'MANUAL_DISPATCHES', definition_version: 0 },
      after_summary: { metric_key: 'MANUAL_DISPATCHES', definition_version: 1 },
    });
    expect((await intelligenceRowsText(db())).text).not.toContain('NEEDLE-reason');

    // the audit row and the definition are one transaction: a rollback keeps neither
    const rolledBack = staff();
    await rejection(
      run(async (tx) => {
        await app.commands.defineMetric(tx, {
          actor: rolledBack,
          metricKey: 'BOOKING_CONVERSION_RATE',
          body: { reason: REASON_NEEDLE },
        });
        throw new Error('the request failed after the command');
      }),
    );
    expect(await audits(rolledBack.userId)).toEqual([]);
    expect(JSON.stringify(await app.queries.getMetric('MANUAL_DISPATCHES'))).toContain(
      'MANUAL_DISPATCHES',
    );
    await expect(app.queries.getMetric('BOOKING_CONVERSION_RATE')).rejects.toMatchObject({
      code: 'INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND',
    });
  });

  test('step 6: RebuildProjection is audited with the actor, the reason and both versions; the reason is kept nowhere else; a refusal leaves no row', async () => {
    const current = await currentProjection();
    const refused = staff();
    for (const input of [
      {
        expectedVersion: current.version + 5,
        body: { expected_version: current.version + 5, reason: REASON_NEEDLE },
      },
      { expectedVersion: current.version, body: { expected_version: current.version } },
    ]) {
      await rejection(
        run((tx) =>
          app.commands.rebuildProjection(tx, {
            actor: refused,
            projectionKey: OPERATIONAL_EVENT_COUNTS,
            ...input,
          }),
        ),
      );
    }
    expect(await audits(refused.userId)).toEqual([]);
    expect((await currentProjection()).version).toBe(current.version);

    const actor = staff();
    await run((tx) =>
      app.commands.rebuildProjection(tx, {
        actor,
        projectionKey: OPERATIONAL_EVENT_COUNTS,
        expectedVersion: current.version,
        body: { expected_version: current.version, reason: REASON_NEEDLE },
      }),
    );
    const rows = await audits(actor.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'user',
      actor_id: actor.userId,
      action: 'intelligence.projection.rebuild-started',
      resource_type: 'event_projection',
      resource_id: current.id,
      reason: REASON_NEEDLE,
      before_summary: { state: 'CURRENT', version: current.version },
      after_summary: { state: 'REBUILDING' },
    });
    expect((rows[0]?.after_summary as { version: number }).version).toBeGreaterThan(
      current.version,
    );
    expect((await intelligenceRowsText(db())).text).not.toContain('NEEDLE-reason');
    // the job that completes it is audited under its own registered actor, never the staff user
    expect(rows.map((r) => r.action)).not.toContain('intelligence.projection.rebuilt');
    expect(systemActorId('intelligence.rebuild-analytics-projection')).not.toBe(actor.userId);
  });

  test('the audit actions of the source are exactly the reviewed list', () => {
    const src = fileURLToPath(new URL('../../', import.meta.url));
    const found = new Set<string>();
    for (const name of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!name.endsWith('.ts') || /\.(test|test-support)\.ts$/.test(name)) continue;
      const text = readFileSync(`${src}${name}`, 'utf8');
      for (const m of text.matchAll(/['"`](intelligence\.[a-z-]+\.[a-z-]+)['"`]/g)) {
        if (m[1] !== undefined) found.add(m[1]);
      }
    }
    const consumerNames = new Set(
      [
        ...h.worker.projectionConsumers,
        ...h.worker.evaluationConsumers,
        ...h.worker.erasureConsumers,
      ].map((c) => c.name),
    );
    expect([...found].filter((a) => !consumerNames.has(a)).sort()).toEqual([
      'intelligence.erasure.cleared',
      'intelligence.erasure.deleted',
      'intelligence.erasure.linked',
      'intelligence.erasure.reopened',
      'intelligence.erasure.requested',
      'intelligence.erasure.reswept',
      'intelligence.erasure.vetoed',
      'intelligence.evaluation.consent-withdrawn',
      'intelligence.evaluation.link-recorded',
      'intelligence.metric.defined',
      'intelligence.model-evaluation.read',
      'intelligence.projection.built',
      'intelligence.projection.marked-stale',
      'intelligence.projection.rebuild-started',
      'intelligence.projection.rebuilt',
    ]);
  });
});
