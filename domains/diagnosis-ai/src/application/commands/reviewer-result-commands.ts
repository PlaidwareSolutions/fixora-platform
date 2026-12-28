import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, actorViolation } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import type { PreliminaryScope } from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_ACTOR_NOT_PERMITTED,
  DIAGNOSIS_DIY_OUTCOME_REFUSED,
  DIAGNOSIS_ESTIMATE_FIGURE_REFUSED,
  DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED,
  DIAGNOSIS_REVIEW_NOT_FOUND,
  DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED,
  DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE,
  DIAGNOSIS_TRADE_UNKNOWN,
} from '../../domain/errors/diagnosis-errors.js';
import { isCode, isText } from '../../domain/value-objects/checks.js';
import {
  contentIsDiy,
  holdsNoFigures,
  recommendationCodeViolation,
} from '../../domain/value-objects/figures-guard.js';
import { isOnApprovedCodeList } from '../../domain/state-machines/settings.js';
import { stepOperationId } from '../../domain/value-objects/operation-ids.js';
import type { CaseTransitionResponse } from '../queries/dto.js';
import { checkVersion, loadCaseOrNotFound } from './case-commands.js';
import type { CommandResult } from './command-types.js';
import { requireIndependentReviewer } from './reviewer-independence.js';
import {
  diagnosticResultReadyEvent,
  humanReviewCompletedEvent,
  preliminaryScopeCreatedEvent,
} from './diagnosis-events.js';
import {
  type DiagnosisRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  eventContext,
  observed,
  publish,
  readBody,
  readId,
  requestInvalid,
} from './runtime.js';

/**
 * `ConcludeHeldCaseWithResult` (FIX-DIAG-007, amendment A-20; founder decision of round 4,
 * decision 2): the named reviewer of a case held for a person (no active safety policy) writes a
 * preliminary result and the case is presented. It is not a clearing of any check and not an AI
 * analysis: it stores no check, and the case has no analysis. The route authorised the permission;
 * every refusal propagates so the caller's unit of work rolls back with the audit row and events.
 */
export interface ConcludeHeldCommandInput {
  /** The named reviewer: a user. A system actor is refused. */
  readonly actor: UserActor;
  readonly operationId: string;
  readonly reviewId: string;
  readonly body: unknown;
}

const MAX_NOTES = 4000;
const PRESENT_STEP = 'present-result';

/** What Supply answered about a reviewer's trade, read before any Diagnosis read or lock (D-4). */
type TradeVerdict = 'NONE' | 'KNOWN' | 'UNKNOWN' | 'UNAVAILABLE';

/**
 * FIX-DIAG-010 (A-52, plan D-3, D-4): asks the trade-catalog port whether Supply holds the code. It
 * never throws: an absent port, a rejection or an answer that is not a boolean is `UNAVAILABLE`
 * (ADR-0011 S6). The caller applies the verdict only after the conclude transition, so the refusals
 * of the actor, the state, the version and the evidence floor keep their order.
 */
async function readTradeVerdict(
  runtime: DiagnosisRuntime,
  tradeCode: string | null,
): Promise<TradeVerdict> {
  if (tradeCode === null) return 'NONE';
  if (runtime.tradeCatalog === undefined) return 'UNAVAILABLE';
  try {
    const known: unknown = await runtime.tradeCatalog.isKnownTrade(tradeCode);
    if (known === true) return 'KNOWN';
    if (known === false) return 'UNKNOWN';
    return 'UNAVAILABLE';
  } catch {
    return 'UNAVAILABLE';
  }
}

export async function concludeHeldCaseWithResult(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: ConcludeHeldCommandInput,
): Promise<CommandResult<CaseTransitionResponse>> {
  const name = 'ConcludeHeldCaseWithResult';
  return observed(runtime, name, input.reviewId, async () => {
    // a system actor, or a user id that is a registered system actor id, is not a named reviewer
    const candidate: unknown = input.actor;
    if (
      !isRecord(candidate) ||
      candidate.type !== 'user' ||
      actorViolation('user', candidate.userId, runtime.systemActors?.registry ?? SYSTEM_ACTORS) !==
        undefined
    ) {
      throw new AppError(DIAGNOSIS_ACTOR_NOT_PERMITTED);
    }
    const actor = assertUserActor(candidate, name);
    const body = readBody(input.body, [
      'expected_version',
      'recommendation_code',
      'scope_content',
      'notes',
      'trade_code',
    ]);
    const code = body.recommendation_code;
    if (!isCode(code)) throw requestInvalid(['recommendation_code']);
    // OD-W2-06: no price, range or estimate figure, in the code or in the scope
    const codeProblem = recommendationCodeViolation(code);
    if (codeProblem === 'diy') throw new AppError(DIAGNOSIS_DIY_OUTCOME_REFUSED);
    if (codeProblem === 'figure') throw new AppError(DIAGNOSIS_ESTIMATE_FIGURE_REFUSED);
    // A-29: invited users get a governed list of codes only; an empty list approves nothing. The
    // gate is the production composition's alone (A-31): the internal alpha is not gated.
    if (runtime.release && !isOnApprovedCodeList(runtime.approvedRecommendationCodes, code)) {
      throw new AppError(DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED);
    }
    const scope = body.scope_content;
    if (scope !== undefined) {
      if (!isRecord(scope) || Array.isArray(scope)) throw requestInvalid(['scope_content']);
      // A-30: a release composition accepts no scope content (approved templates are a named
      // hand-off, no template exists) and never free prose
      if (runtime.release) throw new AppError(DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED);
      // A-14: the words of prose are read too (the alpha)
      if (contentIsDiy(scope)) throw new AppError(DIAGNOSIS_DIY_OUTCOME_REFUSED);
      if (!holdsNoFigures(scope)) throw new AppError(DIAGNOSIS_ESTIMATE_FIGURE_REFUSED);
    }
    const notes = body.notes === undefined ? null : body.notes;
    if (notes !== null && !isText(notes, MAX_NOTES)) throw requestInvalid(['notes']);
    // A-52: one bookable trade by code, or none (absent and null are the same statement: the result
    // offers no booking). The code is opaque here; Supply holds the list (D-3).
    const rawTrade = body.trade_code ?? null;
    let tradeCode: string | null = null;
    if (rawTrade !== null) {
      if (!isCode(rawTrade)) throw requestInvalid(['trade_code']);
      tradeCode = rawTrade;
    }
    // read before any Diagnosis read or lock (no lock is held across a cross-domain read), applied
    // after the transition below (D-4)
    const tradeVerdict = await readTradeVerdict(runtime, tradeCode);
    const review = await runtime.reviews.loadReview(tx, readId(input.reviewId, 'review_id'));
    if (review === undefined) throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
    const aggregate = await loadCaseOrNotFound(runtime, tx, review.diagnosticCaseId);
    await checkVersion(runtime, tx, aggregate, body.expected_version, input.operationId);
    await requireIndependentReviewer(runtime, aggregate.case, actor.userId);
    const concluded = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command: {
        operation: 'concludeHeldCaseWithResult',
        reviewId: review.id,
        actorUserId: actor.userId,
        notes,
        completedAt: runtime.clock(),
      },
    });
    if (concluded.replayed || concluded.review === undefined) {
      // an operation id that already committed: the case as it now is, nothing applied again
      return {
        outcome: 'unchanged',
        aggregateId: review.id,
        data: {
          diagnostic_case_id: aggregate.case.id,
          status: concluded.aggregate.case.status,
          version: concluded.aggregate.case.version,
          review_id: review.id,
        },
      };
    }
    // D-4: the named reviewer, the state, the version and the evidence floor have now been checked
    // by the transition; an unknown or unreadable trade refuses here and the whole unit of work
    // (the review completion included) rolls back, so nothing is stored
    if (tradeVerdict === 'UNKNOWN') throw new AppError(DIAGNOSIS_TRADE_UNKNOWN);
    if (tradeVerdict === 'UNAVAILABLE') throw new AppError(DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE);
    const recommendation = await runtime.results.addRecommendation(tx, {
      diagnosticCaseId: aggregate.case.id,
      recommendationCode: code,
      sourceType: 'HUMAN_REVIEWED',
      aiAnalysisId: null,
      humanReviewId: review.id,
      confidence: null,
      recordedAt: runtime.clock(),
      tradeCode,
    });
    let scopeCreated: PreliminaryScope | undefined;
    if (scope !== undefined && holdsNoFigures(scope)) {
      scopeCreated = await runtime.results.addPreliminaryScope(tx, {
        diagnosticCaseId: aggregate.case.id,
        scopeVersion: 1,
        recommendationId: recommendation.id,
        content: scope,
      });
    }
    // the second transition of the same transaction: the existing presentation of a result
    const presented = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: stepOperationId(input.operationId, PRESENT_STEP),
      expectedVersion: concluded.aggregate.case.version,
      command: { operation: 'presentResult' },
    });
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'diagnostic-review.conclude-with-result',
      resource: { type: 'human_review', id: review.id },
      after: {
        case_status: presented.aggregate.case.status,
        outcome: 'RESULT_READY',
        recommendation_id: recommendation.id,
        scope_version: scopeCreated?.scopeVersion ?? null,
        // A-52: the trade the reviewer named, an opaque reference code, or null (no booking)
        trade_code: recommendation.tradeCode,
      },
    });
    await publish(runtime, tx, [
      humanReviewCompletedEvent(
        eventContext(actor, concluded.aggregate.case.updatedAt),
        concluded.aggregate.case,
        concluded.review,
      ),
      diagnosticResultReadyEvent(
        eventContext(actor, presented.aggregate.case.updatedAt),
        presented.aggregate.case,
        recommendation,
      ),
      ...(scopeCreated === undefined
        ? []
        : [
            preliminaryScopeCreatedEvent(
              eventContext(actor, presented.aggregate.case.updatedAt),
              presented.aggregate.case,
              scopeCreated,
            ),
          ]),
    ]);
    return {
      outcome: 'changed',
      aggregateId: review.id,
      data: {
        diagnostic_case_id: aggregate.case.id,
        status: presented.aggregate.case.status,
        version: presented.aggregate.case.version,
        review_id: review.id,
      },
    };
  });
}
