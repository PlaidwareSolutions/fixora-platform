import { AppError } from '@fixora/platform-errors';

import type { Experiment, ExperimentStateChange } from '../aggregates/model.js';
import {
  INTELLIGENCE_EXPERIMENT_GATED,
  INTELLIGENCE_EXPERIMENT_NOT_RUNNING,
} from '../errors/intelligence-errors.js';
import { INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED } from '../errors/intelligence-rule-errors.js';
import { assertThat, isCode, isUuid, isVersionNumber } from '../value-objects/checks.js';
import { isExperimentState } from '../value-objects/vocabulary.js';
import { type Variant, isVariantList, variantFor } from './assignment.js';
import { mintChange } from './changes.js';
import { type TransitionRecord, assertLoadedRoot, moveTarget, record } from './common.js';
import {
  ASSIGNING_EXPERIMENT_STATE,
  EXPERIMENT_MACHINE,
  type ExperimentOperation,
} from './transitions.js';

/**
 * The `Experiment` operations (FIX-INT-003 plan section 3, decisions D-4, D-5, D-9). Pure functions
 * of the loaded experiment and explicit inputs, each returning the minted change to save under the
 * version and state it read and one transition record, or throwing having written nothing. The
 * table is checked first, so an illegal pair is always `INTELLIGENCE_INVALID_STATE_TRANSITION`.
 *
 * OD-W9-11 A (founder round 27): no experiment runs on real people. Every experiment here assigns
 * Customer & Identity users, that is real people, so `startExperiment` refuses every experiment with
 * `INTELLIGENCE_EXPERIMENT_GATED`, the code the schema's `experiments_running_gated_check` already
 * gives. A founder-approved live experiment changes this rule and drops that constraint together.
 */

export interface ExperimentMove {
  readonly change: ExperimentStateChange;
  readonly transition: TransitionRecord;
}

function assertExperiment(value: unknown, operation: string): asserts value is Experiment {
  assertLoadedRoot(value, operation, 'experiment', isExperimentState);
  const e = value as Record<string, unknown>;
  assertThat(isCode(e.experimentKey), operation, 'experiment.experimentKey', 'an upper-case code');
  assertThat(
    isVersionNumber(e.experimentVersion),
    operation,
    'experiment.experimentVersion',
    'a positive integer',
  );
}

function move(experiment: Experiment, operation: ExperimentOperation): ExperimentMove {
  const to = moveTarget(EXPERIMENT_MACHINE, experiment.state, operation);
  return Object.freeze({
    change: mintChange({
      id: experiment.id,
      expectedVersion: experiment.version,
      expectedState: experiment.state,
      state: to,
    }),
    transition: record(EXPERIMENT_MACHINE, operation, experiment, experiment.state, to),
  });
}

/**
 * OD-W9-11 A: an experiment on real people never runs. The one place the gate is decided in code;
 * it refuses unconditionally until the founder approves a live experiment (decision D-5).
 */
export function assertMayRun(): void {
  throw new AppError(INTELLIGENCE_EXPERIMENT_GATED);
}

/** `DRAFT -> RUNNING`: refused for every experiment while OD-W9-11 A stands (decision D-5). */
export function startExperiment(experiment: Experiment): ExperimentMove {
  const operation = 'startExperiment';
  assertExperiment(experiment, operation);
  moveTarget(EXPERIMENT_MACHINE, experiment.state, operation);
  assertMayRun();
  return move(experiment, operation);
}

/** `RUNNING -> PAUSED`: no new subject is assigned (assignment needs `RUNNING`). */
export function pauseExperiment(experiment: Experiment): ExperimentMove {
  const operation = 'pauseExperiment';
  assertExperiment(experiment, operation);
  return move(experiment, operation);
}

/** `PAUSED -> COMPLETED`: the experiment version ends; nothing leaves `COMPLETED`. */
export function completeExperiment(experiment: Experiment): ExperimentMove {
  const operation = 'completeExperiment';
  assertExperiment(experiment, operation);
  return move(experiment, operation);
}

/** What `assignSubject` records: the experiment, the subject and the deterministic variant. */
export interface AssignmentDecision {
  readonly experimentId: string;
  readonly subjectUserId: string;
  readonly variantCode: string;
}

/**
 * Invariant 4 (decision D-9): the variant of a subject in a running experiment version, a pure
 * function of the experiment key and version, the subject and the variant list. The list and split
 * are an input (G-INT-001-2): absent is `INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED` (`ABSENT`), an
 * invalid list the same code (`MALFORMED`); no default split exists. An experiment that is not
 * `RUNNING` assigns nobody (`INTELLIGENCE_EXPERIMENT_NOT_RUNNING`), so under OD-W9-11 A nobody is
 * assigned. The repository's idempotent `assignSubject` keeps the first record.
 */
export function assignmentFor(
  experiment: Experiment,
  subjectUserId: string,
  variants: readonly Variant[] | undefined,
): AssignmentDecision {
  const operation = 'assignmentFor';
  assertExperiment(experiment, operation);
  assertThat(isUuid(subjectUserId), operation, 'subjectUserId', 'a lowercase uuid');
  if (experiment.state !== ASSIGNING_EXPERIMENT_STATE) {
    throw new AppError(INTELLIGENCE_EXPERIMENT_NOT_RUNNING);
  }
  if (variants === undefined) {
    throw new AppError(INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED, {
      details: { reason: 'ABSENT' },
    });
  }
  if (!isVariantList(variants)) {
    throw new AppError(INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED, {
      details: { reason: 'MALFORMED' },
    });
  }
  return Object.freeze({
    experimentId: experiment.id,
    subjectUserId,
    variantCode: variantFor(
      experiment.experimentKey,
      experiment.experimentVersion,
      subjectUserId,
      variants,
    ),
  });
}
