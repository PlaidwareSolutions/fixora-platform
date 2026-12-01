import { AppError } from '@fixora/platform-errors';

import type {
  CodedStage,
  LaterStage,
  MetricDefinition,
  ModelEvaluation,
  NewAnalyticsFact,
  NewMetricValue,
} from '../aggregates/model.js';
import {
  INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED,
  INTELLIGENCE_SOURCE_EVENT_MISSING,
  INTELLIGENCE_STAGES_MERGED,
} from '../errors/intelligence-rule-errors.js';
import {
  assertThat,
  isCode,
  isCount,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../value-objects/checks.js';
import { isMetricValueKind } from '../value-objects/vocabulary.js';

/**
 * Invariants 2, 3 and 5 of Intelligence specification section 6 as pure rules (FIX-INT-003
 * decision D-10). Invariant 1 is structural (no source can reach another domain: `invariants.test.ts`
 * and `boundary.test.ts`), invariant 4 is `assignmentFor` and invariant 6 is `completeBuild` /
 * `completeRebuild`. Each rule returns the frozen record the repository writes, or throws having
 * written nothing; FIX-INT-004's consumers call them before the repository. No threshold, target
 * or band (FD-16 is Wave 11).
 */

// invariant 2: a derived record names its source events ---------------------------------------

/**
 * A fact without its source event (id, type and instant) is refused with
 * `INTELLIGENCE_SOURCE_EVENT_MISSING` (`details.field`), not a `TypeError`: a missing source is the
 * invariant, not a programming slip.
 */
export function derivedFact(input: NewAnalyticsFact): NewAnalyticsFact {
  const operation = 'derivedFact';
  assertThat(isRecord(input), operation, 'input', 'an object');
  const missing = (field: string): AppError =>
    new AppError(INTELLIGENCE_SOURCE_EVENT_MISSING, { details: { field } });
  if (!isUuid(input.sourceEventId)) throw missing('sourceEventId');
  if (!isCode(input.sourceEventType)) throw missing('sourceEventType');
  if (!isDate(input.occurredAt)) throw missing('occurredAt');
  assertThat(isUuid(input.eventProjectionId), operation, 'eventProjectionId', 'a lowercase uuid');
  assertThat(isCode(input.factType), operation, 'factType', 'an upper-case code');
  return Object.freeze({ ...input });
}

/**
 * A metric value names every event it counted: a value that counted anything (a numerator or a
 * denominator above zero) needs at least one source event; the ids are distinct lowercase uuids. A
 * value that counted nothing (a zero count) may name none. Stricter than the schema for a ratio
 * (FIX-INT-001 review m-1 checks the numerator only): a denominator counts events too.
 */
function assertValueSources(input: NewMetricValue): void {
  const sources: unknown = input.sourceEventIds;
  if (!Array.isArray(sources)) {
    throw new AppError(INTELLIGENCE_SOURCE_EVENT_MISSING, {
      details: { field: 'sourceEventIds' },
    });
  }
  assertThat(
    sources.every(isUuid) && new Set(sources).size === sources.length,
    'metricValueFor',
    'sourceEventIds',
    'distinct lowercase uuids',
  );
  const counted = input.numerator > 0 || (input.denominator !== null && input.denominator > 0);
  if (counted && sources.length === 0) {
    throw new AppError(INTELLIGENCE_SOURCE_EVENT_MISSING, {
      details: { field: 'sourceEventIds' },
    });
  }
}

// invariant 3: a value names the definition version it was computed with ----------------------

/** What the computation says it used: the metric key and the definition version. */
export interface ComputedWith {
  readonly metricKey: string;
  readonly definitionVersion: number;
}

/**
 * A metric value of the loaded definition version, computed with exactly that version: absent
 * `computedWith` is `MISSING`, another key or version `OTHER_VERSION`, and a shape that is not the
 * version's kind (a `COUNT` with a denominator, a `RATIO` without one) `KIND_MISMATCH`. The value
 * returned names the definition by its id, so it can never be read under another version.
 */
export function metricValueFor(
  definition: MetricDefinition,
  computedWith: ComputedWith | undefined,
  input: Omit<NewMetricValue, 'metricDefinitionId'>,
): NewMetricValue {
  const operation = 'metricValueFor';
  assertThat(isRecord(definition), operation, 'definition', 'a loaded metric definition');
  assertThat(isUuid(definition.id), operation, 'definition.id', 'a lowercase uuid');
  assertThat(isCode(definition.metricKey), operation, 'definition.metricKey', 'a code');
  assertThat(
    isVersionNumber(definition.definitionVersion),
    operation,
    'definition.definitionVersion',
    'a positive integer',
  );
  assertThat(isMetricValueKind(definition.valueKind), operation, 'definition.valueKind', 'a kind');
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isCount(input.numerator), operation, 'numerator', 'a count');
  assertThat(
    input.denominator === null || isCount(input.denominator),
    operation,
    'denominator',
    'a count or null',
  );
  const notNamed = (reason: string): AppError =>
    new AppError(INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED, { details: { reason } });
  if (
    !isRecord(computedWith) ||
    !isCode(computedWith.metricKey) ||
    !isVersionNumber(computedWith.definitionVersion)
  ) {
    throw notNamed('MISSING');
  }
  if (
    computedWith.metricKey !== definition.metricKey ||
    computedWith.definitionVersion !== definition.definitionVersion
  ) {
    throw notNamed('OTHER_VERSION');
  }
  const isRatio = definition.valueKind === 'RATIO';
  if (isRatio !== (input.denominator !== null)) throw notNamed('KIND_MISMATCH');
  const value: NewMetricValue = { ...input, metricDefinitionId: definition.id };
  assertValueSources(value);
  return Object.freeze({
    ...value,
    sourceEventIds: Object.freeze([...value.sourceEventIds]),
  });
}

// invariant 5: the evaluation stages stay separate ---------------------------------------------

const LATER_STAGES: readonly LaterStage[] = Object.freeze([
  'humanReview',
  'technicianConfirmation',
  'finalOutcome',
]);
const STAGE_FIELDS = Object.freeze(['code', 'sourceEventId', 'at']);

/**
 * One later stage of one evaluation, kept apart from every other (FIX-INT-001 D-11 in storage):
 * a write that carries another stage, or names more than one, is `INTELLIGENCE_STAGES_MERGED`; so is
 * a stage naming the source event of the prediction or of another recorded stage (one event cannot
 * be two stages). The stage's own field shape is checked (`TypeError` otherwise). Write-once and the
 * order after the prediction stay the repository's and the schema's (FIX-INT-001 review m-2).
 */
export function stageRecordFor(
  evaluation: ModelEvaluation,
  stage: LaterStage,
  value: CodedStage,
): CodedStage {
  const operation = 'stageRecordFor';
  assertThat(isRecord(evaluation), operation, 'evaluation', 'a loaded model evaluation');
  assertThat(isRecord(evaluation.prediction), operation, 'evaluation.prediction', 'a stage');
  assertThat(LATER_STAGES.includes(stage), operation, 'stage', 'a later stage');
  assertThat(isRecord(value), operation, 'value', 'an object');
  const merged = (): AppError => new AppError(INTELLIGENCE_STAGES_MERGED, { details: { stage } });
  const keys = Object.keys(value);
  if (
    keys.some((key) => (LATER_STAGES as readonly string[]).includes(key) || key === 'prediction')
  ) {
    throw merged();
  }
  assertThat(
    keys.length === STAGE_FIELDS.length && STAGE_FIELDS.every((f) => keys.includes(f)),
    operation,
    'value',
    'exactly a code, a source event and an instant',
  );
  assertThat(isCode(value.code), operation, 'value.code', 'an upper-case code');
  assertThat(isUuid(value.sourceEventId), operation, 'value.sourceEventId', 'a lowercase uuid');
  assertThat(isDate(value.at), operation, 'value.at', 'a valid Date');
  const otherEvents = [
    evaluation.prediction.sourceEventId,
    ...LATER_STAGES.filter((other) => other !== stage).map(
      (other) => evaluation[other]?.sourceEventId,
    ),
  ];
  if (otherEvents.includes(value.sourceEventId)) throw merged();
  return Object.freeze({ code: value.code, sourceEventId: value.sourceEventId, at: value.at });
}
