import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { EventProjection } from '../../domain/aggregates/model.js';
import {
  pauseExperiment,
  startExperiment,
} from '../../domain/state-machines/experiment-operations.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  completeBuild,
  completeRebuild,
  markStale,
  servedAsCurrent,
  startRebuild,
} from '../../domain/state-machines/projection-operations.js';
import { experimentRepository as experiments } from './experiment-repository.js';
import {
  appRejection,
  experimentIn,
  later,
  newCode,
  newId,
  rejection,
  useTestDatabase,
} from './intelligence.test-support.js';
import { projectionRepository as projections } from './projection-repository.js';

/**
 * FIX-INT-003 decision D-2 and invariant 6 against a real PostgreSQL: a state is saved only from a
 * change an operation minted, under the version AND the state the operation read; a hand-built or
 * copied change is refused before any statement. A projection runs its whole machine through the
 * operations, and a rebuild becomes CURRENT only once it has re-applied up to the source head.
 */
describe('FIX-INT-003: states are saved only through the machines', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  async function reload(tx: Transaction, id: string): Promise<EventProjection> {
    const loaded = await projections.loadProjection(tx, id);
    if (loaded === undefined) throw new Error('projection missing');
    return loaded;
  }

  test('a projection runs PENDING -> CURRENT -> STALE -> REBUILDING -> CURRENT through the operations', async () => {
    const head = { kind: 'AT', eventId: newId(), occurredAt: later(5) } as const;
    const result = await inTx(async (tx) => {
      const created = await projections.createProjection(tx, { projectionKey: newCode('P') });
      // the first build applies the source up to its head, then completes
      const applied = await projections.advanceWatermark(tx, {
        id: created.id,
        expectedVersion: created.version,
        sourceEventId: head.eventId,
        occurredAt: head.occurredAt,
      });
      const current = await projections.saveProjectionState(
        tx,
        completeBuild(applied, head).change,
      );
      expect(servedAsCurrent(current)).toEqual(current);
      const stale = await projections.saveProjectionState(tx, markStale(current).change);
      expect(() => servedAsCurrent(stale)).toThrow(/not current/);
      const rebuilding = await projections.saveProjectionState(tx, startRebuild(stale).change);
      // entering REBUILDING cleared the watermark (FIX-INT-001 D-5): the rebuild is not complete
      expect(rebuilding.lastSourceEventId).toBeNull();
      const early = await rejection(
        Promise.resolve().then(() => completeRebuild(rebuilding, head)),
      );
      expect(early).toMatchObject({
        code: 'INTELLIGENCE_PROJECTION_INCOMPLETE',
        details: { reason: 'WATERMARK_NOT_AT_HEAD' },
      });
      const reapplied = await projections.advanceWatermark(tx, {
        id: rebuilding.id,
        expectedVersion: rebuilding.version,
        sourceEventId: head.eventId,
        occurredAt: head.occurredAt,
      });
      return projections.saveProjectionState(tx, completeRebuild(reapplied, head).change);
    });
    expect(result).toMatchObject({ state: 'CURRENT', lastSourceEventId: head.eventId });
    expect(servedAsCurrent(result)).toEqual(result);
  });

  test('a hand-built or copied change is refused before any statement', async () => {
    const created = await inTx((tx) =>
      projections.createProjection(tx, { projectionKey: newCode('P') }),
    );
    const minted = completeBuild(created, { kind: 'EMPTY' }).change;
    for (const forged of [
      { id: created.id, expectedVersion: 1, expectedState: 'PENDING', state: 'CURRENT' },
      { ...minted },
    ]) {
      await expect(
        inTx((tx) => projections.saveProjectionState(tx, forged as never)),
      ).rejects.toThrow(
        /^saveProjectionState: change must be a change minted by a projection operation/,
      );
    }
    expect(await inTx((tx) => reload(tx, created.id))).toEqual(created);
    const experiment = await inTx((tx) => experimentIn(tx, 'DRAFT'));
    await expect(
      inTx((tx) =>
        experiments.saveExperimentState(tx, {
          id: experiment.id,
          expectedVersion: 1,
          expectedState: 'DRAFT',
          state: 'PAUSED',
        }),
      ),
    ).rejects.toThrow(
      /^saveExperimentState: change must be a change minted by an experiment operation/,
    );
  });

  test('two moves from one read: the second is VERSION_CONFLICT', async () => {
    const created = await inTx((tx) =>
      projections.createProjection(tx, { projectionKey: newCode('P') }),
    );
    const first = completeBuild(created, { kind: 'EMPTY' }).change;
    const second = completeBuild(created, { kind: 'EMPTY' }).change;
    await inTx((tx) => projections.saveProjectionState(tx, first));
    const conflict = await appRejection(inTx((tx) => projections.saveProjectionState(tx, second)));
    expect(conflict.code).toBe('VERSION_CONFLICT');
  });

  test('a row in another state under the same version is INTELLIGENCE_WRITE_CONFLICT (the state compare)', async () => {
    const created = await inTx((tx) =>
      projections.createProjection(tx, { projectionKey: newCode('P') }),
    );
    const move = completeBuild(created, { kind: 'EMPTY' }).change;
    // a write outside the machine moves the row without bumping its version
    await inTx((tx) =>
      tx.query("UPDATE intelligence.event_projections SET state = 'STALE' WHERE id = $1", [
        created.id,
      ]),
    );
    const conflict = await appRejection(inTx((tx) => projections.saveProjectionState(tx, move)));
    expect(conflict.code).toBe('INTELLIGENCE_WRITE_CONFLICT');
    expect(await inTx((tx) => reload(tx, created.id))).toMatchObject({
      state: 'STALE',
      version: 1,
    });

    const experiment = await inTx((tx) => experimentIn(tx, 'DRAFT'));
    await inTx((tx) =>
      tx.query("UPDATE intelligence.experiments SET state = 'PAUSED' WHERE id = $1", [
        experiment.id,
      ]),
    );
    const probe = testChange({
      id: experiment.id,
      expectedVersion: experiment.version,
      expectedState: experiment.state,
      state: 'COMPLETED' as const,
    });
    const stale = await appRejection(inTx((tx) => experiments.saveExperimentState(tx, probe)));
    expect(stale.code).toBe('INTELLIGENCE_WRITE_CONFLICT');
  });

  test('OD-W9-11 A: no operation yields a RUNNING change, and the schema refuses one minted by hand', async () => {
    const experiment = await inTx((tx) => experimentIn(tx, 'DRAFT'));
    expect(() => startExperiment(experiment)).toThrow(/No experiment may run/);
    expect(() => pauseExperiment(experiment)).toThrow(/cannot make this state change/);
    const probe = testChange({
      id: experiment.id,
      expectedVersion: experiment.version,
      expectedState: experiment.state,
      state: 'RUNNING' as const,
    });
    const gated = await appRejection(inTx((tx) => experiments.saveExperimentState(tx, probe)));
    expect(gated.code).toBe('INTELLIGENCE_EXPERIMENT_GATED');
    expect(await inTx((tx) => experiments.loadExperiment(tx, experiment.id))).toMatchObject({
      state: 'DRAFT',
      stateChangedAt: experiment.stateChangedAt,
    });
  });
});
