import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { experimentRepository as experiments } from './experiment-repository.js';
import {
  RollBack,
  appRejection,
  constraintOf,
  experimentIn,
  liftGateAndRun,
  newCode,
  newId,
  refusal,
  rejection,
  useTestDatabase,
} from './intelligence.test-support.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';

/**
 * AC-2 of FIX-INT-001: the Experiment aggregate and its assignments against a real PostgreSQL
 * (decisions D-1, D-9, D-10; invariant 4; OD-W9-11 A). No experiment can reach RUNNING and no
 * subject can be assigned. The assignment mechanics are proved inside transactions that lift the
 * gate as the founder-approved expand migration would and then roll back, so the gate is never
 * lifted on the database: one assignment per experiment version and subject, the first one kept
 * whatever a retry names, never changed, and deletable by the erasure path. The guard's lock
 * pattern (FOR SHARE on the row a state move updates) is the one the projection suite races; a
 * committed RUNNING state, which a race of this guard needs, cannot exist while the gate stands.
 */
describe('FIX-INT-001: the experiment repository', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  /** Runs `work` with the gate lifted and the experiment RUNNING, then rolls everything back. */
  const withRunning = async (
    work: (tx: Transaction, experimentId: string) => Promise<void>,
  ): Promise<void> => {
    const experiment = await inTx((tx) => experimentIn(tx, 'DRAFT'));
    const outcome = await rejection(
      db().transaction(async (tx) => {
        await liftGateAndRun(tx, experiment.id);
        await work(tx, experiment.id);
        throw new RollBack('roll back');
      }),
    );
    expect(outcome).toBeInstanceOf(RollBack);
    // the gate is back: the constraint exists and the experiment never ran
    expect((await inTx((tx) => experiments.loadExperiment(tx, experiment.id)))?.state).toBe(
      'DRAFT',
    );
  };

  test('an experiment is a numbered version of its key, created DRAFT', async () => {
    const key = newCode('REMINDER_TIMING');
    const first = await inTx((tx) => experiments.createExperiment(tx, { experimentKey: key }));
    const second = await inTx((tx) => experiments.createExperiment(tx, { experimentKey: key }));
    expect(first).toMatchObject({
      experimentKey: key,
      experimentVersion: 1,
      state: 'DRAFT',
      version: 1,
    });
    expect(second.experimentVersion).toBe(2);
    expect(await inTx((tx) => experiments.loadExperiment(tx, first.id))).toEqual(first);
    const raw = await refusal(
      inTx((tx) =>
        tx.query('UPDATE intelligence.experiments SET experiment_version = 3 WHERE id = $1', [
          first.id,
        ]),
      ),
    );
    expect(raw.constraint).toBe('experiments_identity_fixed');
    const deleted = await refusal(
      inTx((tx) => tx.query('DELETE FROM intelligence.experiments WHERE id = $1', [first.id])),
    );
    expect(deleted.constraint).toBe('experiments_no_delete');
  });

  test('OD-W9-11 A: no experiment can reach RUNNING, through the repository or around it', async () => {
    const experiment = await inTx((tx) => experimentIn(tx, 'DRAFT'));
    const gated = await refusal(
      inTx((tx) =>
        experiments.saveExperimentState(
          tx,
          testChange({
            id: experiment.id,
            expectedVersion: experiment.version,
            expectedState: experiment.state,
            state: 'RUNNING',
          }),
        ),
      ),
    );
    expect(gated).toEqual({
      code: 'INTELLIGENCE_EXPERIMENT_GATED',
      constraint: 'experiments_running_gated_check',
    });
    const raw = await refusal(
      inTx((tx) =>
        tx.query("UPDATE intelligence.experiments SET state = 'RUNNING' WHERE id = $1", [
          experiment.id,
        ]),
      ),
    );
    expect(raw.constraint).toBe('experiments_running_gated_check');
    const inserted = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO intelligence.experiments (experiment_key, experiment_version, state)
           VALUES ($1, 1, 'RUNNING')`,
          [newCode('E')],
        ),
      ),
    );
    expect(inserted.constraint).toBe('experiments_running_gated_check');
    expect(await inTx((tx) => experiments.loadExperiment(tx, experiment.id))).toEqual(experiment);
  });

  test('a state move is a compare-and-set; a stale caller is VERSION_CONFLICT and a no-op move is refused', async () => {
    const experiment = await inTx((tx) => experimentIn(tx, 'DRAFT'));
    const paused = await inTx((tx) =>
      experiments.saveExperimentState(
        tx,
        testChange({
          id: experiment.id,
          expectedVersion: 1,
          expectedState: experiment.state,
          state: 'PAUSED',
        }),
      ),
    );
    expect(paused).toMatchObject({ state: 'PAUSED', version: 2 });
    const stale = await appRejection(
      inTx((tx) =>
        experiments.saveExperimentState(
          tx,
          testChange({
            id: experiment.id,
            expectedVersion: 1,
            expectedState: experiment.state,
            state: 'COMPLETED',
          }),
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    await expect(
      inTx((tx) =>
        experiments.saveExperimentState(
          tx,
          testChange({
            id: experiment.id,
            expectedVersion: 2,
            expectedState: experiment.state,
            state: 'PAUSED',
          }),
        ),
      ),
    ).rejects.toThrow(/^saveExperimentState: state must be a state other than the current one/);
    const missing = await appRejection(
      inTx((tx) =>
        experiments.saveExperimentState(
          tx,
          testChange({ id: newId(), expectedVersion: 1, expectedState: 'DRAFT', state: 'PAUSED' }),
        ),
      ),
    );
    expect(missing.code).toBe('INTELLIGENCE_EXPERIMENT_NOT_FOUND');
  });

  test('OD-W9-11 A: no subject can be assigned while the experiment is not RUNNING', async () => {
    for (const state of ['DRAFT', 'PAUSED', 'COMPLETED'] as const) {
      const experiment = await inTx((tx) => experimentIn(tx, state));
      const refused = await refusal(
        inTx((tx) =>
          experiments.assignSubject(tx, {
            experimentId: experiment.id,
            subjectUserId: newId(),
            variantCode: 'CONTROL',
          }),
        ),
      );
      expect(refused, state).toEqual({
        code: 'INTELLIGENCE_EXPERIMENT_NOT_RUNNING',
        constraint: 'experiment_assignments_not_running',
      });
    }
    const unknown = await refusal(
      inTx((tx) =>
        experiments.assignSubject(tx, {
          experimentId: newId(),
          subjectUserId: newId(),
          variantCode: 'CONTROL',
        }),
      ),
    );
    expect(unknown.constraint).toBe('experiment_assignments_not_running');
    const total = await inTx((tx) =>
      tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM intelligence.experiment_assignments',
      ),
    );
    expect(total.rows[0]?.n).toBe('0');
  });

  test('invariant 4 (gate lifted and rolled back): one assignment per experiment version and subject; a retry returns the first whatever it names', async () => {
    const subject = newId();
    await withRunning(async (tx, experimentId) => {
      const first = await experiments.assignSubject(tx, {
        experimentId,
        subjectUserId: subject,
        variantCode: 'CONTROL',
      });
      expect(first.created).toBe(true);
      expect(first.assignment).toMatchObject({
        experimentId,
        subjectUserId: subject,
        variantCode: 'CONTROL',
      });
      const retry = await experiments.assignSubject(tx, {
        experimentId,
        subjectUserId: subject,
        variantCode: 'VARIANT_B',
      });
      expect(retry).toEqual({ assignment: first.assignment, created: false });
      expect(await experiments.findAssignment(tx, experimentId, subject)).toEqual(first.assignment);
      // never changed: not the variant, not the subject
      await tx.query('SAVEPOINT probe');
      const changed = await rejection(
        tx.query(
          "UPDATE intelligence.experiment_assignments SET variant_code = 'VARIANT_B' WHERE id = $1",
          [first.assignment.id],
        ),
      );
      expect(constraintOf(changed)).toBe('experiment_assignments_append_only');
      await tx.query('ROLLBACK TO SAVEPOINT probe');
      // the free-text guard holds for variants too
      const freeText = await rejection(
        experiments.assignSubject(tx, {
          experimentId,
          subjectUserId: newId(),
          variantCode: 'blue button',
        }),
      );
      expect(String(freeText)).toMatch(/variantCode must be an upper-case code/);
      // the erasure path's delete (OD-W9-21; FIX-INT-004)
      expect(await experiments.deleteAssignmentsOfSubject(tx, subject)).toEqual({ deleted: 1 });
      expect(await experiments.findAssignment(tx, experimentId, subject)).toBeUndefined();
    });
    expect(await inTx((tx) => experiments.deleteAssignmentsOfSubject(tx, subject))).toEqual({
      deleted: 0,
    });
  });

  test('the assignment guard refuses any isolation level but READ COMMITTED (the FIX-GROW-001 m-1 lesson)', async () => {
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
      const experiment = await inTx((tx) => experimentIn(tx, 'DRAFT'));
      // the gate is lifted inside the refused transaction, which rolls back with it
      const refused = await refusal(
        db().transaction(async (tx) => {
          await tx.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);
          await liftGateAndRun(tx, experiment.id);
          await experiments.assignSubject(tx, {
            experimentId: experiment.id,
            subjectUserId: newId(),
            variantCode: 'CONTROL',
          });
        }),
      );
      expect(refused, level).toEqual({
        code: 'INTELLIGENCE_WRITE_REJECTED',
        constraint: 'experiment_assignments_read_committed',
      });
      expect((await inTx((tx) => experiments.loadExperiment(tx, experiment.id)))?.state).toBe(
        'DRAFT',
      );
    }
  });
});
