import type { Transaction } from '@fixora/platform-database';

import type {
  ExperimentState,
  MetricValueKind,
  OperationAggregate,
  ProjectionState,
} from '../value-objects/vocabulary.js';

/**
 * The aggregates and repository interfaces of the Intelligence Platform (FIX-INT-001 decisions D-1
 * to D-13). Domain-private: `contracts/public.ts` exports vocabularies only. Every repository method
 * takes the caller's `Transaction` and opens none; a call outside one is a `TypeError`. The
 * repositories write no audit row and no event, evaluate no policy and decide no state move:
 * commands, consumers and jobs do (FIX-INT-002, FIX-INT-004), through the FIX-INT-003 operations. A root save is a
 * compare-and-set on `version`; a derived row is recorded idempotently against the key of its
 * source.
 *
 * Nothing here is transactional truth (invariant 1): no other domain imports these repositories or
 * reads these tables to decide anything. No media, transcript, free text, contact data, address,
 * household, location, target, threshold or minimum group size exists anywhere here (OD-W9-13,
 * OD-W9-14, OD-W9-15): every text value is a code, and a person is a Customer & Identity user id
 * held by reference, on the two person-linked records only.
 */

// event projection aggregate: the projection and its analytics facts (decisions D-5, D-6) -------

export interface EventProjection {
  readonly id: string;
  readonly projectionKey: string;
  readonly state: ProjectionState;
  readonly stateChangedAt: Date;
  /** Invariant 2: the newest canonical event applied, by reference; null until one is. */
  readonly lastSourceEventId: string | null;
  readonly lastSourceOccurredAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AnalyticsFact {
  readonly id: string;
  readonly eventProjectionId: string;
  readonly factType: string;
  /** Invariant 2: the canonical event the fact was derived from, by reference. */
  readonly sourceEventId: string;
  readonly sourceEventType: string;
  readonly occurredAt: Date;
  /** OD-W9-15 placeholder: a market or service region, never anything finer. */
  readonly marketId: string | null;
  readonly serviceRegionId: string | null;
  readonly createdAt: Date;
}

export interface NewAnalyticsFact {
  readonly id?: string;
  readonly eventProjectionId: string;
  readonly factType: string;
  readonly sourceEventId: string;
  readonly sourceEventType: string;
  readonly occurredAt: Date;
  readonly marketId: string | null;
  readonly serviceRegionId: string | null;
}

/**
 * A projection state save: the version and the state the operation read, and the target. Only a
 * change a FIX-INT-003 operation minted is saved (its decision D-2).
 */
export interface ProjectionStateChange {
  readonly id: string;
  readonly expectedVersion: number;
  readonly expectedState: ProjectionState;
  readonly state: ProjectionState;
}

export interface ProjectionRepository {
  /** `INTELLIGENCE_WRITE_CONFLICT` when the key is taken. A new projection is `PENDING`. */
  createProjection(
    tx: Transaction,
    input: { readonly id?: string; readonly projectionKey: string },
  ): Promise<EventProjection>;
  loadProjection(tx: Transaction, id: string): Promise<EventProjection | undefined>;
  findProjection(tx: Transaction, projectionKey: string): Promise<EventProjection | undefined>;
  /**
   * Saves only a change a FIX-INT-003 operation minted (its decision D-2; a `TypeError` otherwise,
   * before any statement), by compare-and-set on the version and the state read: a row moved under
   * the same version is `INTELLIGENCE_WRITE_CONFLICT`, a stale version `VERSION_CONFLICT`. A move to
   * the state already held is refused before any statement. Entering `REBUILDING` clears the
   * watermark, so it again names only what the rebuild re-applied (invariant 6).
   */
  saveProjectionState(tx: Transaction, change: ProjectionStateChange): Promise<EventProjection>;
  /**
   * Compare-and-set on the version. The watermark moves forward only
   * (`INTELLIGENCE_WRITE_CONFLICT` otherwise).
   */
  advanceWatermark(
    tx: Transaction,
    change: {
      readonly id: string;
      readonly expectedVersion: number;
      readonly sourceEventId: string;
      readonly occurredAt: Date;
    },
  ): Promise<EventProjection>;
  /** Idempotent per projection, fact type and source event: a redelivery returns the first. */
  recordFact(
    tx: Transaction,
    input: NewAnalyticsFact,
  ): Promise<{ readonly fact: AnalyticsFact; readonly created: boolean }>;
  listFacts(
    tx: Transaction,
    eventProjectionId: string,
    limit: number,
  ): Promise<readonly AnalyticsFact[]>;
  /**
   * Deletes every fact of the projection, for a rebuild. `INTELLIGENCE_PROJECTION_NOT_REBUILDING`
   * unless the projection is `REBUILDING` (invariant 6); `INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND`
   * for an unknown one.
   */
  clearFacts(tx: Transaction, eventProjectionId: string): Promise<{ readonly deleted: number }>;
  /**
   * The erasure and withdrawal path (review M-1; decision D-15): deletes every fact derived from one
   * of these canonical events, in any projection and at any projection state. FIX-INT-004 calls it
   * with the events that name the erased or withdrawing person. 1 to 1000 distinct ids.
   */
  deleteBySourceEvents(
    tx: Transaction,
    sourceEventIds: readonly string[],
  ): Promise<{ readonly deleted: number }>;
  /**
   * FIX-INT-004 D-1: the projection of the key, created `PENDING` when absent. A concurrent create
   * inserts nothing and leaves the transaction usable.
   */
  ensureProjection(tx: Transaction, projectionKey: string): Promise<EventProjection>;
  /**
   * FIX-INT-004 D-2, D-4 (the FIX-INT-002 hand-off): the projection under a row lock. A fact
   * writer takes `SHARE`; a job that reads the facts to compute, or moves the state, takes
   * `UPDATE`, so it waits for every writer in flight and no fact lands while it works.
   */
  lockProjection(
    tx: Transaction,
    id: string,
    mode: 'SHARE' | 'UPDATE',
  ): Promise<EventProjection | undefined>;
  /** FIX-INT-004 D-3: the newest fact by (instant, source event), or `undefined` with no fact. */
  newestFact(tx: Transaction, eventProjectionId: string): Promise<FactPosition | undefined>;
  /**
   * FIX-INT-004 D-4: the facts of the given types in `[periodStart, periodEnd)` and one market
   * (`null`: the facts naming no market), as type and source event.
   */
  listFactsInPeriod(
    tx: Transaction,
    input: FactPeriodQuery,
  ): Promise<readonly { readonly factType: string; readonly sourceEventId: string }[]>;
}

/** A position in source order: the instant (to the millisecond) and the event. */
export interface FactPosition {
  readonly sourceEventId: string;
  readonly occurredAt: Date;
}

export interface FactPeriodQuery {
  readonly eventProjectionId: string;
  readonly factTypes: readonly string[];
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly marketId: string | null;
}

// metric definition (decision D-7) and metric value aggregates (decision D-8) -------------------

export interface MetricDefinition {
  readonly id: string;
  readonly metricKey: string;
  /** Invariant 3: a changed meaning is a new version. */
  readonly definitionVersion: number;
  readonly valueKind: MetricValueKind;
  readonly createdAt: Date;
}

export interface MetricValue {
  readonly id: string;
  readonly metricDefinitionId: string;
  readonly eventProjectionId: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly marketId: string | null;
  readonly serviceRegionId: string | null;
  readonly numerator: number;
  /** Present exactly for a `RATIO` definition. */
  readonly denominator: number | null;
  readonly computedAt: Date;
  /** Invariant 2: the canonical events the value counted, by reference, sorted. */
  readonly sourceEventIds: readonly string[];
  readonly createdAt: Date;
}

/**
 * A stored value without the events it counted (FIX-INT-002 plan D-7): what a staff read needs. The
 * source event ids are pseudonymous (each names a canonical event that names a person in its
 * producer's records) and never leave the domain on a read.
 */
export type MetricValueSummary = Omit<MetricValue, 'sourceEventIds'> & {
  /**
   * For a market total (no service region): the smallest group among the service region values of
   * the same metric version, period and market, or `null` when there is none. `null` on a region's
   * own value. A read withholds the total while a region of it is withheld (OD-INT-002-02 A).
   */
  readonly smallestRegionGroup: number | null;
};

/**
 * Which values a summary read lists (FIX-INT-002 plan D-7): exactly one of the definition version
 * or the projection, and with `serviceRegionOnly` only the values of a service region.
 */
export type MetricValueFilter =
  | {
      readonly metricDefinitionId: string;
      readonly eventProjectionId?: undefined;
      readonly serviceRegionOnly?: boolean;
    }
  | {
      readonly eventProjectionId: string;
      readonly metricDefinitionId?: undefined;
      readonly serviceRegionOnly?: boolean;
    };

export interface NewMetricValue {
  readonly id?: string;
  readonly metricDefinitionId: string;
  readonly eventProjectionId: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly marketId: string | null;
  readonly serviceRegionId: string | null;
  readonly numerator: number;
  readonly denominator: number | null;
  readonly computedAt: Date;
  readonly sourceEventIds: readonly string[];
}

export interface MetricRepository {
  /**
   * Appends the next version of the metric key (1 for a new key). A concurrent definition of the
   * same key is `INTELLIGENCE_WRITE_CONFLICT`. Nothing is seeded (OD-W9-13 placeholder).
   */
  defineMetricVersion(
    tx: Transaction,
    input: {
      readonly id?: string;
      readonly metricKey: string;
      readonly valueKind: MetricValueKind;
    },
  ): Promise<MetricDefinition>;
  loadMetricDefinition(tx: Transaction, id: string): Promise<MetricDefinition | undefined>;
  findMetricDefinition(
    tx: Transaction,
    metricKey: string,
    definitionVersion: number,
  ): Promise<MetricDefinition | undefined>;
  listMetricVersions(tx: Transaction, metricKey: string): Promise<readonly MetricDefinition[]>;
  /**
   * Idempotent per definition version, period, market and service region: a second record returns
   * the first with `created: false` and writes nothing. The value and its sources are written
   * together; a non-zero numerator needs at least one source (review m-1). A stored value computed
   * from another projection is `INTELLIGENCE_WRITE_CONFLICT`, never returned as this one's (review
   * m-4).
   */
  recordMetricValue(
    tx: Transaction,
    input: NewMetricValue,
  ): Promise<{ readonly metricValue: MetricValue; readonly created: boolean }>;
  loadMetricValue(tx: Transaction, id: string): Promise<MetricValue | undefined>;
  listMetricValues(
    tx: Transaction,
    metricDefinitionId: string,
    limit: number,
  ): Promise<readonly MetricValue[]>;
  /**
   * FIX-INT-002 (plan D-7): the values of one definition version or one projection, newest period
   * first, without their sources; `limit` 1 to 1000.
   */
  listValueSummaries(
    tx: Transaction,
    filter: MetricValueFilter,
    limit: number,
  ): Promise<readonly MetricValueSummary[]>;
  /**
   * Deletes every value computed from the projection, with its sources, for a rebuild.
   * `INTELLIGENCE_PROJECTION_NOT_REBUILDING` unless the projection is `REBUILDING`.
   */
  clearMetricValues(
    tx: Transaction,
    eventProjectionId: string,
  ): Promise<{ readonly deleted: number }>;
  /**
   * The erasure and withdrawal path (review M-1; decision D-15): deletes every value source naming
   * one of these canonical events. The values stay, as de-identified counts. 1 to 1000 distinct ids.
   */
  deleteBySourceEvents(
    tx: Transaction,
    sourceEventIds: readonly string[],
  ): Promise<{ readonly deleted: number }>;
  /**
   * FIX-INT-004 D-4: the UTC days before `closedBefore`, with their market, that hold a fact of
   * `periodFactTypes` in the projection and no value of the definition yet; oldest first.
   */
  listUncomputedPeriods(
    tx: Transaction,
    input: {
      readonly eventProjectionId: string;
      readonly metricDefinitionId: string;
      readonly periodFactTypes: readonly string[];
      readonly closedBefore: Date;
      readonly limit: number;
    },
  ): Promise<readonly { readonly periodStart: Date; readonly marketId: string | null }[]>;
  /**
   * FIX-INT-004 D-5: whether a fact of `factTypes` lies in the period and market of a stored value
   * of the definition that did not count it (an event applied after the value was written).
   */
  hasUncountedFact(
    tx: Transaction,
    input: {
      readonly eventProjectionId: string;
      readonly metricDefinitionId: string;
      readonly factTypes: readonly string[];
    },
  ): Promise<boolean>;
}

// experiment aggregate: the experiment and its assignments (decisions D-9, D-10) ---------------

export interface Experiment {
  readonly id: string;
  readonly experimentKey: string;
  /** Invariant 4: assignment is deterministic for a subject and this version. */
  readonly experimentVersion: number;
  readonly state: ExperimentState;
  readonly stateChangedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ExperimentAssignment {
  readonly id: string;
  readonly experimentId: string;
  readonly subjectUserId: string;
  readonly variantCode: string;
  readonly assignedAt: Date;
}

/** An experiment state save, as `ProjectionStateChange` (FIX-INT-003 decision D-2). */
export interface ExperimentStateChange {
  readonly id: string;
  readonly expectedVersion: number;
  readonly expectedState: ExperimentState;
  readonly state: ExperimentState;
}

export interface ExperimentRepository {
  /** Appends the next version of the experiment key, in `DRAFT`. */
  createExperiment(
    tx: Transaction,
    input: { readonly id?: string; readonly experimentKey: string },
  ): Promise<Experiment>;
  loadExperiment(tx: Transaction, id: string): Promise<Experiment | undefined>;
  /**
   * Saves only a change a FIX-INT-003 operation minted (a `TypeError` otherwise, before any
   * statement), by compare-and-set on the version and the state read (`INTELLIGENCE_WRITE_CONFLICT`
   * for a row moved under the same version). A move to the state already held is refused before any
   * statement. `RUNNING` is `INTELLIGENCE_EXPERIMENT_GATED` while OD-W9-11 A stands.
   */
  saveExperimentState(tx: Transaction, change: ExperimentStateChange): Promise<Experiment>;
  /**
   * Idempotent per experiment version and subject: a second assignment returns the first, whatever
   * variant it names, with `created: false` (invariant 4). `INTELLIGENCE_EXPERIMENT_NOT_RUNNING`
   * unless the experiment is `RUNNING`, so none is written while OD-W9-11 A stands.
   */
  assignSubject(
    tx: Transaction,
    input: {
      readonly id?: string;
      readonly experimentId: string;
      readonly subjectUserId: string;
      readonly variantCode: string;
    },
  ): Promise<{ readonly assignment: ExperimentAssignment; readonly created: boolean }>;
  findAssignment(
    tx: Transaction,
    experimentId: string,
    subjectUserId: string,
  ): Promise<ExperimentAssignment | undefined>;
  /** The erasure path's delete (OD-W9-21; FIX-INT-004): every assignment of the person. */
  deleteAssignmentsOfSubject(
    tx: Transaction,
    subjectUserId: string,
  ): Promise<{ readonly deleted: number }>;
}

// model evaluation aggregate (decision D-11; invariant 5; OD-W9-14) ----------------------------

/** Stage 1, the AI prediction: structured fields only. */
export interface PredictionStage {
  readonly outcome: string;
  readonly classification: string | null;
  readonly confidence: number | null;
  readonly modelVersionId: string | null;
  readonly promptVersionId: string | null;
  readonly ruleVersionId: string | null;
  readonly sourceEventId: string;
  readonly at: Date;
}

/** Stages 2 to 4: a code, the canonical event it came from and its instant. */
export interface CodedStage {
  readonly code: string;
  readonly sourceEventId: string;
  readonly at: Date;
}

export interface ModelEvaluation {
  readonly id: string;
  readonly diagnosticCaseId: string;
  readonly subjectUserId: string;
  /** OD-W9-14 placeholder: the instant consent was read live, at evaluation time. */
  readonly consentCheckedAt: Date;
  readonly prediction: PredictionStage;
  readonly humanReview: CodedStage | null;
  readonly technicianConfirmation: CodedStage | null;
  readonly finalOutcome: CodedStage | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewModelEvaluation {
  readonly id?: string;
  readonly diagnosticCaseId: string;
  readonly subjectUserId: string;
  readonly consentCheckedAt: Date;
  readonly prediction: PredictionStage;
}

/** One exact AI version set, by reference to Diagnosis & AI's version records (FIX-INT-006). */
export interface EvaluationVersionSet {
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
}

/** The stored counts of one version set's evaluations (FIX-INT-006 plan D-2): counts only. */
export interface EvaluationAgreementCounts {
  /**
   * Every count is of distinct homeowners, each counted once by their latest evaluation under the
   * set (OD-W9-15 record R-1): the homeowners evaluated.
   */
  readonly evaluations: number;
  /** Those whose latest evaluation has a human review stage. */
  readonly reviewed: number;
  /** Those reviewed whose prediction outcome equals the review's outcome. */
  readonly agreedWithReview: number;
  /** Those with a technician confirmation stage (a count: the stage holds no finding, G-INT-004-5). */
  readonly technicianConfirmed: number;
}

/** The three stages recorded after the prediction, each once. */
export type LaterStage = 'humanReview' | 'technicianConfirmation' | 'finalOutcome';

export interface EvaluationRepository {
  /** Idempotent per prediction event: a redelivery returns the first with `created: false`. */
  recordPrediction(
    tx: Transaction,
    input: NewModelEvaluation,
  ): Promise<{ readonly evaluation: ModelEvaluation; readonly created: boolean }>;
  /**
   * Records one later stage once (invariant 5). The same values again return the evaluation with
   * `recorded: false`; other values are `INTELLIGENCE_WRITE_CONFLICT`; an unknown evaluation is
   * `INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND`.
   */
  recordStage(
    tx: Transaction,
    evaluationId: string,
    stage: LaterStage,
    value: CodedStage,
  ): Promise<{ readonly evaluation: ModelEvaluation; readonly recorded: boolean }>;
  loadEvaluation(tx: Transaction, id: string): Promise<ModelEvaluation | undefined>;
  /**
   * The counts of the evaluations stored now under one exact version set (FIX-INT-006): no row, no
   * person, no case. A set with no evaluation answers zeros.
   */
  countAgreement(
    tx: Transaction,
    versions: EvaluationVersionSet,
  ): Promise<EvaluationAgreementCounts>;
  listEvaluationsOfCase(
    tx: Transaction,
    diagnosticCaseId: string,
  ): Promise<readonly ModelEvaluation[]>;
  /**
   * The withdrawal and erasure paths' delete (OD-W9-14 placeholder, OD-W9-21; FIX-INT-004 calls it):
   * every evaluation record of the person.
   */
  deleteEvaluationsOfSubject(
    tx: Transaction,
    subjectUserId: string,
  ): Promise<{ readonly deleted: number }>;
  /**
   * FIX-INT-004 D-12 (FIX-INT-001 review a): the canonical events the person's evaluation records
   * name (the prediction and every recorded stage), distinct.
   */
  sourceEventsOfSubject(tx: Transaction, subjectUserId: string): Promise<readonly string[]>;
}

// evaluation links (FIX-INT-004 D-8, D-9; OD-W9-14) --------------------------------------------

export const EVALUATION_LINK_KINDS = Object.freeze([
  'DIAGNOSTIC_CASE',
  'SERVICE_REQUEST',
  'WORK_ORDER',
  /** The AI analysis a prediction event completed: how a review naming the analysis finds it. */
  'ANALYSIS',
] as const);
export type EvaluationLinkKind = (typeof EVALUATION_LINK_KINDS)[number];

/**
 * For a person who granted the AI training and evaluation consent: the case they created, or a
 * service request or work order that followed it, by reference. Written only after a live consent
 * read; deleted on withdrawal and erasure.
 */
export interface EvaluationLink {
  readonly id: string;
  readonly linkKind: EvaluationLinkKind;
  readonly referenceId: string;
  readonly diagnosticCaseId: string;
  readonly subjectUserId: string;
  readonly sourceEventId: string;
  readonly consentCheckedAt: Date;
  readonly createdAt: Date;
}

export interface NewEvaluationLink {
  readonly linkKind: EvaluationLinkKind;
  readonly referenceId: string;
  readonly diagnosticCaseId: string;
  readonly subjectUserId: string;
  readonly sourceEventId: string;
  readonly consentCheckedAt: Date;
}

export interface EvaluationLinkRepository {
  /**
   * A transaction lock on the person (D-12): every evaluation writer and the withdrawal and
   * erasure deletes take it first, so a write never lands after the deletion that should remove it.
   */
  lockSubject(tx: Transaction, subjectUserId: string): Promise<void>;
  /** Idempotent per kind and reference: a redelivery returns the first with `created: false`. */
  recordLink(
    tx: Transaction,
    input: NewEvaluationLink,
  ): Promise<{ readonly link: EvaluationLink; readonly created: boolean }>;
  findLink(
    tx: Transaction,
    linkKind: EvaluationLinkKind,
    referenceId: string,
  ): Promise<EvaluationLink | undefined>;
  /** The canonical events the person's links were derived from, distinct. */
  sourceEventsOfSubject(tx: Transaction, subjectUserId: string): Promise<readonly string[]>;
  deleteLinksOfSubject(
    tx: Transaction,
    subjectUserId: string,
  ): Promise<{ readonly deleted: number }>;
}

// erasure intents (FIX-INT-004 D-13; ADR-0017) --------------------------------------------------

export type ErasurePhase = 'REQUESTED' | 'CLEARED' | 'VETOED' | 'DELETED';

/** The Intelligence tombstone of a user's account erasure; it follows the account's own intent. */
export interface ErasureIntent {
  readonly id: string;
  readonly userId: string;
  readonly accountIntentId: string | null;
  readonly generation: number;
  readonly phase: ErasurePhase;
  readonly requestedAt: Date;
  readonly erasableFrom: Date | null;
  readonly decidedAt: Date | null;
  readonly deletedAt: Date | null;
  readonly version: number;
}

export type ErasureIntentChange = Omit<ErasureIntent, 'userId'>;

export interface ErasureRepository {
  findIntentByAccountIntent(
    tx: Transaction,
    accountIntentId: string,
  ): Promise<ErasureIntent | undefined>;
  /** The user's open tombstone, created `REQUESTED` when none is open (a replay creates nothing). */
  openIntent(
    tx: Transaction,
    input: {
      readonly userId: string;
      readonly accountIntentId: string | null;
      readonly generation: number;
      readonly requestedAt: Date;
    },
  ): Promise<{ readonly created: boolean; readonly intent: ErasureIntent }>;
  /** Compare-and-set on the version; the phase moves are the schema guard's. */
  saveIntent(tx: Transaction, change: ErasureIntentChange): Promise<ErasureIntent>;
  lockIntent(tx: Transaction, id: string): Promise<ErasureIntent | undefined>;
  /** Whether the user has any tombstone, whatever its phase (the stricter reading). */
  hasErasureIntent(tx: Transaction, userId: string): Promise<boolean>;
  listErasable(tx: Transaction, asOf: Date, limit: number): Promise<readonly ErasureIntent[]>;
  listRecentlyErased(
    tx: Transaction,
    since: Date,
    limit: number,
  ): Promise<readonly ErasureIntent[]>;
}

// idempotency key (decision D-13) ---------------------------------------------------------------

export interface OperationRepository {
  /** Records the operation id once; `recorded: false` means it was already recorded. */
  recordOperation(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
    command: string,
  ): Promise<{ readonly recorded: boolean }>;
  commandOf(
    tx: Transaction,
    aggregate: { readonly type: OperationAggregate; readonly id: string },
    operationId: string,
  ): Promise<string | undefined>;
}
