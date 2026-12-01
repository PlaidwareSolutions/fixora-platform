import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  Experiment,
  ExperimentAssignment,
  ExperimentRepository,
} from '../../domain/aggregates/model.js';
import {
  INTELLIGENCE_EXPERIMENT_NOT_FOUND,
  INTELLIGENCE_WRITE_CONFLICT,
} from '../../domain/errors/intelligence-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import {
  assertThat,
  isCode,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { type ExperimentState, isExperimentState } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, insertOne, saveVersioned, write } from './sql.js';

/**
 * The Experiment repository (FIX-INT-001 decisions D-1, D-9, D-10; invariant 4; OD-W9-11 A). The
 * experiment is a numbered version of an experiment key and the versioned root, saved by
 * compare-and-set. No experiment can be `RUNNING` (`experiments_running_gated_check`), and a
 * subject is assigned only while its experiment is `RUNNING`, so no assignment exists while
 * OD-W9-11 A stands. An assignment is recorded once per experiment version and subject: a second
 * assignment returns the first (invariant 4). Which variant a subject gets is FIX-INT-003's pure
 * rule (`assignmentFor`); which variants an experiment offers is lead item G-INT-001-2. A state is
 * saved only from a change a FIX-INT-003 operation minted (its decision D-2). Assignments are person-linked
 * and deleted by the erasure path FIX-INT-004 builds over `deleteAssignmentsOfSubject`.
 */

const EXPERIMENT_COLUMNS =
  'id, experiment_key, experiment_version, state, state_changed_at, version, created_at, updated_at';
const ASSIGNMENT_COLUMNS = 'id, experiment_id, subject_user_id, variant_code, assigned_at';

interface ExperimentRow extends QueryRow {
  readonly id: string;
  readonly experiment_key: string;
  readonly experiment_version: number;
  readonly state: ExperimentState;
  readonly state_changed_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface AssignmentRow extends QueryRow {
  readonly id: string;
  readonly experiment_id: string;
  readonly subject_user_id: string;
  readonly variant_code: string;
  readonly assigned_at: Date;
}

const toExperiment = (row: ExperimentRow): Experiment =>
  Object.freeze({
    id: row.id,
    experimentKey: row.experiment_key,
    experimentVersion: row.experiment_version,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toAssignment = (row: AssignmentRow): ExperimentAssignment =>
  Object.freeze({
    id: row.id,
    experimentId: row.experiment_id,
    subjectUserId: row.subject_user_id,
    variantCode: row.variant_code,
    assignedAt: row.assigned_at,
  });

const SELECT_SQL = `SELECT ${EXPERIMENT_COLUMNS} FROM intelligence.experiments WHERE id = $1`;
const SELECT_ASSIGNMENT_SQL = `SELECT ${ASSIGNMENT_COLUMNS} FROM intelligence.experiment_assignments
  WHERE experiment_id = $1 AND subject_user_id = $2`;

export function createExperimentRepository(): ExperimentRepository {
  return Object.freeze<ExperimentRepository>({
    async createExperiment(tx: Transaction, input) {
      const operation = 'createExperiment';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCode(input.experimentKey), operation, 'experimentKey', 'an upper-case code');
      return toExperiment(
        await insertOne<ExperimentRow>(
          tx,
          operation,
          `INSERT INTO intelligence.experiments (id, experiment_key, experiment_version)
           SELECT $1, $2, coalesce(max(experiment_version), 0) + 1
           FROM intelligence.experiments WHERE experiment_key = $2
           RETURNING ${EXPERIMENT_COLUMNS}`,
          [id, input.experimentKey],
        ),
      );
    },

    async loadExperiment(tx: Transaction, id) {
      assertTransaction(tx, 'loadExperiment');
      assertThat(isUuid(id), 'loadExperiment', 'id', 'a lowercase uuid');
      const row = (await tx.query<ExperimentRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toExperiment(row);
    },

    async saveExperimentState(tx: Transaction, change) {
      const operation = 'saveExperimentState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      // FIX-INT-003 D-2: only a change a state-machine operation returned, unchanged
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change minted by an experiment operation',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isVersionNumber(change.expectedVersion),
        operation,
        'expectedVersion',
        'a positive integer',
      );
      assertThat(
        isExperimentState(change.expectedState),
        operation,
        'expectedState',
        'an experiment state',
      );
      assertThat(isExperimentState(change.state), operation, 'state', 'an experiment state');
      const current = (await tx.query<ExperimentRow>(SELECT_SQL, [change.id])).rows[0];
      if (current === undefined) throw new AppError(INTELLIGENCE_EXPERIMENT_NOT_FOUND);
      // the FIX-GROW-001 review m-3 lesson: a move to the state already held is no move
      assertThat(
        current.version !== change.expectedVersion || current.state !== change.state,
        operation,
        'state',
        'a state other than the current one',
      );
      await saveVersioned(tx, {
        id: change.id,
        updateSql: `UPDATE intelligence.experiments SET state = $2, state_changed_at = now(),
          updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $3 AND state = $4 RETURNING version`,
        updateParams: [change.id, change.state, change.expectedVersion, change.expectedState],
        currentVersionSql: 'SELECT version FROM intelligence.experiments WHERE id = $1',
        notFound: INTELLIGENCE_EXPERIMENT_NOT_FOUND,
        // FIX-INT-003 D-2: at the version read but no longer in the state read
        notApplied: INTELLIGENCE_WRITE_CONFLICT,
      });
      const row = (await tx.query<ExperimentRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toExperiment(row);
    },

    async assignSubject(tx: Transaction, input) {
      const operation = 'assignSubject';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.experimentId), operation, 'experimentId', 'a lowercase uuid');
      assertThat(isUuid(input.subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      assertThat(isCode(input.variantCode), operation, 'variantCode', 'an upper-case code');
      const inserted = (
        await write<AssignmentRow>(
          tx,
          `INSERT INTO intelligence.experiment_assignments
             (id, experiment_id, subject_user_id, variant_code)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT ON CONSTRAINT experiment_assignments_subject_key DO NOTHING
           RETURNING ${ASSIGNMENT_COLUMNS}`,
          [id, input.experimentId, input.subjectUserId, input.variantCode],
        )
      ).rows[0];
      if (inserted !== undefined)
        return Object.freeze({ assignment: toAssignment(inserted), created: true });
      const existing = (
        await tx.query<AssignmentRow>(SELECT_ASSIGNMENT_SQL, [
          input.experimentId,
          input.subjectUserId,
        ])
      ).rows[0];
      if (existing === undefined) throw new Error(`${operation}: the existing row cannot be read`);
      return Object.freeze({ assignment: toAssignment(existing), created: false });
    },

    async findAssignment(tx: Transaction, experimentId, subjectUserId) {
      const operation = 'findAssignment';
      assertTransaction(tx, operation);
      assertThat(isUuid(experimentId), operation, 'experimentId', 'a lowercase uuid');
      assertThat(isUuid(subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      const row = (
        await tx.query<AssignmentRow>(SELECT_ASSIGNMENT_SQL, [experimentId, subjectUserId])
      ).rows[0];
      return row === undefined ? undefined : toAssignment(row);
    },

    async deleteAssignmentsOfSubject(tx: Transaction, subjectUserId) {
      const operation = 'deleteAssignmentsOfSubject';
      assertTransaction(tx, operation);
      assertThat(isUuid(subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
      const result = await write(
        tx,
        'DELETE FROM intelligence.experiment_assignments WHERE subject_user_id = $1',
        [subjectUserId],
      );
      return Object.freeze({ deleted: result.rowCount });
    },
  });
}

export const experimentRepository: ExperimentRepository = createExperimentRepository();
