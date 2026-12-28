import { safetyAnswerRule, safetyAttention } from '../../domain/value-objects/safety-answers.js';
import {
  WAITING_FOR_A_REVIEWER,
  listCasesNeedingAPerson,
} from '../../infrastructure/repositories/safety-answer-repository.js';
import { SAFETY_ANSWER_NEEDS_PERSON } from '../commands/safety-answers.js';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { DiagnosticCaseAggregate } from '../../domain/aggregates/model.js';
import { DIAGNOSIS_CASE_NOT_FOUND } from '../../domain/errors/diagnosis-errors.js';
import {
  type SafetyCheckFacts,
  type SafetyHold,
  evidenceFloor,
  mediaFailed,
  safetyHoldOf,
} from '../../domain/state-machines/safety-operations.js';
import type { HeldCasesResponse, HoldReason } from './dto.js';
import { type DiagnosisRuntime, assertAiWorker, readId } from '../commands/runtime.js';

/**
 * Two reads of FIX-DIAG-007. `GetOrchestrationPlan` is the AI worker's internal read (amendment
 * A-19; not one of the section 8 queries, not routed, like `GetMediaProcessingPlan`): one
 * consistent snapshot of what the orchestrator decides from. `ListHeldCases` is the reviewer's read
 * (A-22). Each reads on its own transaction; authorisation was the route's or the actor check.
 */

export interface OrchestrationPlanInput {
  readonly actor: unknown;
  readonly caseId: string;
}

export interface OrchestrationPlan {
  readonly diagnostic_case_id: string;
  /**
   * The household user the case belongs to (a Customer & Identity id, by reference): the worker
   * re-reads this user's consents just before a send (FIX-DIAG-007 Part 2, AC-P2-05). Internal.
   */
  readonly owner_user_id: string;
  readonly status: string;
  readonly version: number;
  /** The property-context version the case was opened against (1 for a case opened before 0023). */
  readonly property_context_version: number;
  readonly safety_hold: SafetyHold;
  readonly media_failed: boolean;
  /** Uploaded assets still `UPLOADED` or `PROCESSING`: the orchestrator waits while this is above 0. */
  readonly pending_media_count: number;
  /**
   * What an analysis may use: only `PROCESSED`, active, verified objects. The keys are private and
   * the texts are personal data; none is ever logged (FIX-DIAG-006 D-14, plan D-2).
   */
  readonly evidence: {
    readonly media: readonly {
      readonly asset_id: string;
      readonly content_type: string;
      readonly object_key: string;
      readonly derived: boolean;
    }[];
    readonly transcripts: readonly { readonly asset_id: string; readonly text: string }[];
    readonly intake_answers: readonly { readonly question_key: string; readonly answer: unknown }[];
  };
}

const factsOf = (
  check: Awaited<ReturnType<DiagnosisRuntime['app']['findLatestSafetyCheck']>>,
): SafetyCheckFacts | undefined =>
  check === undefined
    ? undefined
    : { allowsResult: check.allowsResult, policyName: check.policyName, outcome: check.outcome };

/** What a reviewer reads about a held case: why it is held and what evidence it stands on. */
export interface HoldSummary {
  readonly hold: SafetyHold;
  readonly failed: boolean;
  readonly reasons: readonly HoldReason[];
  readonly usableMedia: number;
  readonly uploadsInProgress: number;
}

export async function holdSummary(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  aggregate: DiagnosticCaseAggregate,
): Promise<HoldSummary> {
  const check = await runtime.app.findLatestSafetyCheck(tx, aggregate.case.id);
  const hold = safetyHoldOf(factsOf(check));
  const failed = mediaFailed(aggregate.mediaAssets);
  const reasons: HoldReason[] = [];
  // a draft is not finished: nobody is asked about answers that were not sent yet
  const attention =
    aggregate.case.status === 'DRAFT'
      ? null
      : safetyAttention(runtime.intakeQuestions, aggregate.intakeAnswers);
  if (attention !== null) reasons.push(`SAFETY_ANSWER_${attention}`);
  if (hold === 'REFUSED') reasons.push('SAFETY_CHECK_REFUSED');
  if (hold === 'HELD_FOR_PERSON') {
    // a check that asks for a person because of the answers alone names no policy that did
    if (check?.reasonCodes.includes(SAFETY_ANSWER_NEEDS_PERSON) === true) {
      if (attention === null) reasons.push('SAFETY_ANSWER_UNCLEAR');
    } else {
      reasons.push(
        check?.policyName === null || check === undefined
          ? 'NO_ACTIVE_SAFETY_POLICY'
          : 'SAFETY_POLICY_REVIEW_REQUIRED',
      );
    }
  }
  if (failed) reasons.push('MEDIA_FAILED');
  const floor = evidenceFloor(aggregate.mediaAssets);
  return Object.freeze({
    hold,
    failed,
    reasons: Object.freeze(reasons),
    usableMedia: floor.usable,
    uploadsInProgress: floor.inProgress,
  });
}

async function holdOf(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  aggregate: DiagnosticCaseAggregate,
): Promise<{ hold: SafetyHold; failed: boolean }> {
  const summary = await holdSummary(runtime, tx, aggregate);
  return { hold: summary.hold, failed: summary.failed };
}

export async function getOrchestrationPlan(
  runtime: DiagnosisRuntime,
  database: Database,
  input: OrchestrationPlanInput,
): Promise<OrchestrationPlan> {
  assertAiWorker(runtime, 'GetOrchestrationPlan', input.actor);
  const caseId = readId(input.caseId, 'diagnostic_case_id');
  return database.transaction(async (tx) => {
    const aggregate = await runtime.cases.loadCase(tx, caseId);
    if (aggregate === undefined) throw new AppError(DIAGNOSIS_CASE_NOT_FOUND);
    const { hold, failed } = await holdOf(runtime, tx, aggregate);
    const opening = await runtime.app.findOpeningVersion(tx, aggregate.case.id);
    const usable = aggregate.mediaAssets.filter(
      (a) =>
        a.processingStatus === 'PROCESSED' &&
        a.deletionStatus === 'ACTIVE' &&
        a.verifiedAt !== null,
    );
    const usableIds = new Set(usable.map((a) => a.id));
    const latest = new Map<string, { revision: number; text: string }>();
    for (const t of aggregate.transcripts) {
      const seen = latest.get(t.mediaAssetId);
      if (usableIds.has(t.mediaAssetId) && (seen === undefined || t.revision > seen.revision)) {
        latest.set(t.mediaAssetId, { revision: t.revision, text: t.text });
      }
    }
    return Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      owner_user_id: aggregate.case.userId,
      status: aggregate.case.status,
      version: aggregate.case.version,
      property_context_version: opening ?? 1,
      safety_hold: hold,
      media_failed: failed,
      pending_media_count: aggregate.mediaAssets.filter(
        (a) =>
          a.sourceAssetId === null &&
          (a.processingStatus === 'UPLOADED' || a.processingStatus === 'PROCESSING'),
      ).length,
      evidence: Object.freeze({
        media: usable.map((a) => ({
          asset_id: a.id,
          content_type: a.contentType,
          object_key: a.objectKey,
          derived: a.sourceAssetId !== null,
        })),
        transcripts: [...latest.entries()].map(([asset_id, v]) => ({ asset_id, text: v.text })),
        intake_answers: aggregate.intakeAnswers.map((a) => ({
          question_key: a.questionKey,
          answer: a.answer,
        })),
      }),
    });
  });
}

/**
 * The most `MEDIA_PROCESSING` cases one read looks at, oldest first, **before** the hold filter.
 * Held cases are filtered after the read, so more than this many unheld cases ahead of a held one
 * would hide it. Since FIX-DIAG-009 the orchestrator runs wherever diagnosis case processing is
 * switched on; while no safety policy is active every case in `MEDIA_PROCESSING` is held, so nothing
 * unheld can crowd the scan. Once a policy is active, unheld cases (allowed cases a route-only worker
 * leaves in `MEDIA_PROCESSING`, FIX-DIAG-009 review m9) could; filtering on the hold in SQL needs the
 * latest safety check and the media states in the query, more than a small change, and is registered
 * (plan H-Scale, FIX-DIAG-009 review m-H) for before a safety policy is activated.
 */
const HELD_SCAN = 200;

export function listHeldCases(
  runtime: DiagnosisRuntime,
  database: Database,
  limit = 100,
): Promise<HeldCasesResponse> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > HELD_SCAN) {
    throw new TypeError(`listHeldCases: limit must be an integer from 1 to ${String(HELD_SCAN)}`);
  }
  return database.transaction(async (tx) => {
    // G-HO-004-1: a safety answer that needs a person comes first, in whatever status its case waits
    const answered = await listCasesNeedingAPerson(
      tx,
      WAITING_FOR_A_REVIEWER.filter((status) => status !== 'REVIEW_REQUIRED'),
      safetyAnswerRule(runtime.intakeQuestions),
      HELD_SCAN,
    );
    const seen = new Set(answered.map((c) => c.id));
    const candidates = [
      ...answered,
      ...(await runtime.cases.listCasesByStatus(tx, 'MEDIA_PROCESSING', HELD_SCAN)).filter(
        (c) => !seen.has(c.id),
      ),
    ];
    const cases: HeldCasesResponse['cases'][number][] = [];
    for (const candidate of candidates) {
      const aggregate = await runtime.cases.loadCase(tx, candidate.id);
      if (aggregate === undefined) continue;
      const summary = await holdSummary(runtime, tx, aggregate);
      const reasons = summary.reasons;
      if (reasons.length === 0) continue;
      cases.push(
        Object.freeze({
          diagnostic_case_id: aggregate.case.id,
          version: aggregate.case.version,
          status: aggregate.case.status,
          hold_reasons: reasons,
          usable_media_count: summary.usableMedia,
          uploads_in_progress_count: summary.uploadsInProgress,
          updated_at: aggregate.case.updatedAt.toISOString(),
        }),
      );
      if (cases.length === limit) break;
    }
    return Object.freeze({ cases: Object.freeze(cases) });
  });
}
