import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, actorViolation } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import {
  DIAGNOSIS_ACTOR_NOT_PERMITTED,
  DIAGNOSIS_REVIEW_NOT_FOUND,
} from '../../domain/errors/diagnosis-errors.js';
import { isSafetyGuidanceRef } from '../../domain/value-objects/vocabulary.js';
import type { CaseTransitionResponse } from '../queries/dto.js';
import { diagnosticCaseSafetyClosedEvent, humanReviewRequestedEvent } from './diagnosis-events.js';
import {
  type DiagnosisRuntime,
  type SystemActor,
  type UserActor,
  assertAiWorker,
  assertUserActor,
  auditActor,
  eventContext,
  observed,
  publish,
  readBody,
  readId,
  requestInvalid,
} from './runtime.js';
import { checkVersion, loadCaseOrNotFound } from './case-commands.js';
import type { CommandResult } from './command-types.js';
import { independenceForSafetyClose } from './reviewer-independence.js';

/**
 * The two commands of FIX-DIAG-005 (specification amendments A-12 and A-13). Neither authorises:
 * the route's `access` declaration did (ADR-0011 S5). Both let every refusal propagate so the
 * caller's unit of work rolls back with the audit row and the event (FIX-DIAG-003 D-18).
 */

export interface RouteHeldInput {
  /** A reviewer (a user) or the registered AI worker. */
  readonly actor: UserActor | SystemActor;
  readonly operationId: string;
  readonly caseId: string;
  readonly body: unknown;
}

/**
 * `RouteHeldCaseToReview` (A-13): a case in `MEDIA_PROCESSING` whose safety check refused it, or
 * one of whose media assets failed, goes to `REVIEW_REQUIRED` with its `REQUESTED` review. It stores
 * and changes no check: the refusal still stands, and `StartAnalysis` still refuses the case.
 */
export async function routeHeldCaseToReview(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RouteHeldInput,
): Promise<CommandResult<CaseTransitionResponse>> {
  const name = 'RouteHeldCaseToReview';
  const actor: UserActor | SystemActor =
    isRecord(input.actor) && input.actor.type === 'system'
      ? assertAiWorker(runtime, name, input.actor)
      : assertUserActor(input.actor, name);
  return observed(runtime, name, input.caseId, async () => {
    const body = readBody(input.body, ['expected_version']);
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    await checkVersion(runtime, tx, aggregate, body.expected_version, input.operationId);
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command: { operation: 'routeHeldCaseToReview' },
    });
    if (!done.replayed && done.review !== undefined && done.transition !== undefined) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-case.route-to-review',
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: {
          status: done.aggregate.case.status,
          version: done.aggregate.case.version,
          review_id: done.review.id,
          basis: [...done.transition.routeBases],
        },
      });
      await publish(runtime, tx, [
        humanReviewRequestedEvent(
          eventContext(actor, done.aggregate.case.updatedAt),
          done.aggregate.case,
          done.review,
          done.transition,
          null,
        ),
      ]);
    }
    return {
      outcome: done.replayed ? 'unchanged' : 'changed',
      aggregateId: aggregate.case.id,
      data: {
        diagnostic_case_id: aggregate.case.id,
        status: done.aggregate.case.status,
        version: done.aggregate.case.version,
        review_id: done.review?.id ?? null,
      },
    };
  });
}

export interface CloseWithGuidanceCommandInput {
  /** The named reviewer: a user. A system actor is refused. */
  readonly actor: UserActor;
  readonly operationId: string;
  readonly reviewId: string;
  readonly body: unknown;
}

/**
 * `CloseWithSafetyGuidance` (A-12): the named reviewer closes a safety-sticky case with approved
 * safety guidance. The case becomes `CLOSED`, not a result. The reviewer is a recorded person: the
 * user the review names, never a system actor, and the guidance is a reference whose text is
 * counsel's and is not here. It is the one decision that goes on while the reviewer's independence
 * cannot be checked (A-57); the audit row then says so.
 */
export async function closeWithSafetyGuidance(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: CloseWithGuidanceCommandInput,
): Promise<CommandResult<CaseTransitionResponse>> {
  const name = 'CloseWithSafetyGuidance';
  // the actor refusal is inside `observed`, so `diagnosis.commands` counts it with its code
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
    const body = readBody(input.body, ['expected_version', 'guidance_id', 'guidance_version']);
    const guidance = { id: body.guidance_id, version: body.guidance_version };
    if (!isSafetyGuidanceRef(guidance)) throw requestInvalid(['guidance_id', 'guidance_version']);
    const review = await runtime.reviews.loadReview(tx, readId(input.reviewId, 'review_id'));
    if (review === undefined) throw new AppError(DIAGNOSIS_REVIEW_NOT_FOUND);
    const aggregate = await loadCaseOrNotFound(runtime, tx, review.diagnosticCaseId);
    await checkVersion(runtime, tx, aggregate, body.expected_version, input.operationId);
    const notChecked = await independenceForSafetyClose(runtime, aggregate.case, actor.userId);
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command: {
        operation: 'closeWithSafetyGuidance',
        reviewId: review.id,
        actorUserId: actor.userId,
        guidance,
        completedAt: runtime.clock(),
      },
    });
    if (!done.replayed && done.review !== undefined && done.transition !== undefined) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-review.close-with-safety-guidance',
        resource: { type: 'human_review', id: review.id },
        ...(notChecked === undefined ? {} : { reason: notChecked }),
        after: {
          case_status: done.aggregate.case.status,
          outcome: 'SAFETY_ESCALATION',
          guidance_id: guidance.id,
          guidance_version: guidance.version,
        },
      });
      await publish(runtime, tx, [
        diagnosticCaseSafetyClosedEvent(
          eventContext(actor, done.aggregate.case.updatedAt),
          done.aggregate.case,
          done.review,
          done.transition,
        ),
      ]);
    }
    return {
      outcome: done.replayed ? 'unchanged' : 'changed',
      aggregateId: review.id,
      data: {
        diagnostic_case_id: aggregate.case.id,
        status: done.aggregate.case.status,
        version: done.aggregate.case.version,
        review_id: review.id,
      },
    };
  });
}
