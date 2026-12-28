import type { JsonValue, Transaction } from '@fixora/platform-database';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isNoActiveVersion } from '@fixora/platform-policy';

import type { DiagnosticCaseAggregate } from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_CASE_NOT_EDITABLE,
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_MEDIA_UNVERIFIED,
  DIAGNOSIS_PROPERTY_ARCHIVED,
  DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE,
} from '../../domain/errors/diagnosis-errors.js';
import { isToken, isUuid } from '../../domain/value-objects/checks.js';
import { safetyAttention } from '../../domain/value-objects/safety-answers.js';
import type { NewSafetyCheck } from '../../infrastructure/repositories/application-repository.js';
import { SAFETY_CHECK_POLICY_NAME } from '../../policies/safety-check.js';
import {
  type CaseTransitionResponse,
  type CheckedSafetyResponse,
  type DiagnosticCaseResponse,
  type SubmittedResponse,
  toCaseResponse,
  toSafetyCheckResponse,
} from '../queries/dto.js';
import { diagnosticCaseCreatedEvent, diagnosticCaseSubmittedEvent } from './diagnosis-events.js';
import {
  SAFETY_ANSWER_NEEDS_PERSON,
  SAFETY_POLICY_NOT_READ,
  withSafetyAnswers,
} from './safety-answers.js';
import {
  type DiagnosisRuntime,
  type UserActor,
  DIAGNOSTIC_CREATE,
  DIAGNOSTIC_SUBMIT,
  assertUserActor,
  auditActor,
  eventContext,
  isCommitted,
  observed,
  publish,
  readBody,
  readId,
  requestInvalid,
} from './runtime.js';
import type { CommandResult, PropertyContext, UserCommandBase } from './command-types.js';

export const CASE_STATUS_URL = (caseId: string): string => `/api/v1/diagnostics/${caseId}`;

export async function loadCaseOrNotFound(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  caseId: string,
): Promise<DiagnosticCaseAggregate> {
  const aggregate = await runtime.cases.loadCase(tx, readId(caseId, 'diagnostic_case_id'));
  if (aggregate === undefined) throw new AppError(DIAGNOSIS_CASE_NOT_FOUND);
  return aggregate;
}

export function expectVersion(aggregate: DiagnosticCaseAggregate, expected: unknown): void {
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    throw requestInvalid(['expected_version']);
  }
  if (aggregate.case.version !== expected) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: aggregate.case.version } });
  }
}

/** The version pre-check, skipped for a retry of a committed operation id so the service can replay it. */
export async function checkVersion(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  aggregate: DiagnosticCaseAggregate,
  expected: unknown,
  operationId: string,
): Promise<void> {
  if (await isCommitted(runtime, tx, aggregate.case.id, operationId)) return;
  expectVersion(aggregate, expected);
}

export interface CreateCaseInput {
  readonly actor: UserCommandBase['actor'];
  readonly body: unknown;
  readonly propertyContext: PropertyContext;
}

/** `CreateDiagnosticCase`: access is `diagnostic.create` on `property:<id>` (the route). */
export async function createDiagnosticCase(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: CreateCaseInput,
): Promise<CommandResult<DiagnosticCaseResponse>> {
  const actor = assertUserActor(input.actor, 'CreateDiagnosticCase');
  return observed(runtime, 'CreateDiagnosticCase', undefined, async () => {
    const body = readBody(input.body, ['equipment_id']);
    const equipmentId = body.equipment_id === undefined ? null : body.equipment_id;
    if (equipmentId !== null && !isUuid(equipmentId)) throw requestInvalid(['equipment_id']);
    const context = input.propertyContext;
    // L3: the property must be live, and the equipment must be the property's own
    if (context.archived) throw new AppError(DIAGNOSIS_PROPERTY_ARCHIVED);
    if (equipmentId !== null && !(await context.hasEquipment(equipmentId))) {
      throw requestInvalid(['equipment_id']);
    }
    const created = await runtime.cases.createCase(tx, {
      userId: actor.userId,
      householdId: context.householdId,
      propertyId: context.propertyId,
      equipmentId,
    });
    await runtime.app.recordOpening(tx, created.case.id, context.version);
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'diagnostic-case.create',
      resource: { type: 'diagnostic_case', id: created.case.id },
      after: { status: created.case.status, version: created.case.version },
    });
    await publish(runtime, tx, [
      diagnosticCaseCreatedEvent(eventContext(actor, created.case.createdAt), created.case),
    ]);
    return {
      outcome: 'created',
      aggregateId: created.case.id,
      data: toCaseResponse(created),
    };
  });
}

export interface RecordIntakeInput extends UserCommandBase {
  readonly caseId: string;
  readonly body: unknown;
}

const MAX_ANSWER_BYTES = 8192;

/** `RecordIntakeAnswer`: one current answer per question; the case must still be a draft. */
export async function recordIntakeAnswer(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordIntakeInput,
): Promise<CommandResult<DiagnosticCaseResponse>> {
  assertUserActor(input.actor, 'RecordIntakeAnswer');
  return observed(runtime, 'RecordIntakeAnswer', input.caseId, async () => {
    const body = readBody(input.body, ['expected_version', 'question_key', 'answer']);
    if (!isToken(body.question_key)) throw requestInvalid(['question_key']);
    const answer = body.answer;
    if (
      answer === undefined ||
      answer === null ||
      JSON.stringify(answer).length > MAX_ANSWER_BYTES
    ) {
      throw requestInvalid(['answer']);
    }
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    expectVersion(aggregate, body.expected_version);
    if (aggregate.case.status !== 'DRAFT') throw new AppError(DIAGNOSIS_CASE_NOT_EDITABLE);
    const saved = await runtime.cases.saveCase(tx, {
      case: {
        id: aggregate.case.id,
        status: aggregate.case.status,
        version: aggregate.case.version,
      },
      intakeAnswers: [
        {
          questionKey: body.question_key,
          answer: answer as JsonValue,
          answeredAt: runtime.clock(),
          // what the household was asked, kept with the answer: the words belong to this version
          questionSet: {
            id: runtime.intakeQuestions.question_set_id,
            version: runtime.intakeQuestions.version,
          },
        },
      ],
    });
    // no audit row: the payload would be the answer (content), and the change is not a material action
    return { outcome: 'changed', aggregateId: saved.case.id, data: toCaseResponse(saved) };
  });
}

export interface SubmitInput extends UserCommandBase {
  readonly caseId: string;
  readonly body: unknown;
  readonly propertyContext: PropertyContext;
}

/**
 * Evaluates the declared safety policy (D-6). `POLICY_UNRESOLVED` is "no active policy": a `review`
 * with no policy. Any other failure is the retryable `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE` and the
 * caller writes nothing (ADR-0011 S6), except for a case with a yes to a safety question. The policy
 * is given counts only; an answer that needs a person turns its `allow` into a `review` (G-HO-004-1).
 */
export async function evaluateSafety(
  runtime: DiagnosisRuntime,
  aggregate: DiagnosticCaseAggregate,
  openingVersion: number,
  input: { readonly actor: UserActor; readonly propertyContext: PropertyContext },
): Promise<Omit<NewSafetyCheck, 'diagnosticCaseId' | 'operationId'>> {
  const { intakeAnswers } = aggregate;
  const attention = safetyAttention(runtime.intakeQuestions, intakeAnswers);
  // A household that answered yes is not turned away because the policy cannot be read: a person
  // reads the case instead. Every other case waits for the policy (ADR-0011 S6).
  const unreadable = (cause?: unknown) => {
    if (attention !== 'YES') {
      throw new AppError(DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE, cause === undefined ? {} : { cause });
    }
    return {
      policyName: null,
      policyVersion: null,
      decisionId: null,
      outcome: 'review' as const,
      reasonCodes: [SAFETY_POLICY_NOT_READ, SAFETY_ANSWER_NEEDS_PERSON],
    };
  };
  if (runtime.safety === undefined) return unreadable();
  const noPolicy = {
    policyName: null,
    policyVersion: null,
    decisionId: null,
    outcome: 'review' as const,
    reasonCodes: ['NO_ACTIVE_SAFETY_POLICY'],
  };
  try {
    const decision = await runtime.safety.evaluateSafetyCheck({
      policyName: SAFETY_CHECK_POLICY_NAME,
      subject: { type: 'diagnostic_case', id: aggregate.case.id },
      scope: input.propertyContext.scope,
      context: {
        intakeAnswerCount: aggregate.intakeAnswers.length,
        mediaAssetCount: aggregate.mediaAssets.filter(
          (a) => a.sourceAssetId === null && a.verifiedAt !== null,
        ).length,
        audioPresent: aggregate.mediaAssets.some(
          (a) =>
            a.sourceAssetId === null && a.verifiedAt !== null && a.objectKey.includes('/audio/'),
        ),
        propertyContextVersion: openingVersion,
      },
      operationId: runtime.newId(),
      actor: { type: 'user', id: input.actor.userId },
    });
    const match = /^v(\d{1,9})$/.exec(decision.policyVersion);
    if (match?.[1] === undefined || !isUuid(decision.decisionId)) {
      throw new Error('the safety decision is malformed');
    }
    const decided = {
      policyName: decision.policyName,
      policyVersion: Number(match[1]),
      decisionId: decision.decisionId,
      outcome: decision.outcome,
      reasonCodes: decision.reasonCodes.length > 0 ? decision.reasonCodes : ['NO_REASON_GIVEN'],
    };
    // the policy sees how many answers there are, never what they say: the answers win here
    return withSafetyAnswers(decided, runtime.intakeQuestions, intakeAnswers);
  } catch (error) {
    // only "no active version" is the absence of a policy; a placeholder version and a resolution
    // fault are POLICY_UNRESOLVED too, and are faults: the submit is refused with the retryable
    // DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE and nothing is stored (FIX-DIAG-007 review M1, N7). A
    // placeholder version active in an environment is an owner error. (The header of
    // policies/safety-check.ts still describes every POLICY_UNRESOLVED as "no policy": that file is
    // hash-frozen by the policy-definition snapshot from its first merge to main, so the correction
    // lives here, in amendment A-25 and in the plan.)
    if (isNoActiveVersion(error)) return noPolicy;
    return unreadable(error);
  }
}

export interface CheckSafetyInput extends UserCommandBase {
  readonly caseId: string;
  readonly body: unknown;
  readonly propertyContext: PropertyContext;
}

/**
 * `CheckCaseSafety` (amendment A-18, founder decision round 4): the same deterministic check that
 * `SubmitDiagnosticCase` runs, on a draft case, before the camera opens. It is a command, not a
 * query, because the policy port records a decision in Trust & Risk and a `deny` writes an audit row
 * (the specification's queries read and write nothing). It changes no case state, stores no safety
 * check row (so the latest stored check stays the submit-time record), and publishes no event. The
 * input is exactly what the submit sends: counts and the property scope, never an answer.
 */
export async function checkCaseSafety(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: CheckSafetyInput,
): Promise<CommandResult<CheckedSafetyResponse>> {
  const actor = assertUserActor(input.actor, 'CheckCaseSafety');
  return observed(runtime, 'CheckCaseSafety', input.caseId, async () => {
    readBody(input.body, []);
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    if (aggregate.case.status !== 'DRAFT') throw new AppError(DIAGNOSIS_CASE_NOT_EDITABLE);
    if (input.propertyContext.archived) throw new AppError(DIAGNOSIS_PROPERTY_ARCHIVED);
    const opening = (await runtime.app.findOpeningVersion(tx, aggregate.case.id)) ?? 1;
    const result = await evaluateSafety(runtime, aggregate, opening, input);
    try {
      runtime.counters.policy.add(1, { outcome: result.outcome });
    } catch {
      // never fails the work
    }
    if (result.outcome === 'deny') {
      // identifiers and the outcome only: no answer, no reason text
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-case.safety-check-denied',
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: { safety_outcome: 'deny' },
      });
    }
    return {
      outcome: 'unchanged',
      aggregateId: aggregate.case.id,
      data: Object.freeze({
        diagnostic_case_id: aggregate.case.id,
        safety_check: Object.freeze({
          outcome: result.outcome,
          allows_result: result.outcome === 'allow',
          reason_codes: result.reasonCodes,
        }),
      }),
    };
  });
}

/** `SubmitDiagnosticCase`: the safety check first (fresh operation id, S3), then the transition. */
export async function submitDiagnosticCase(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: SubmitInput,
): Promise<CommandResult<SubmittedResponse>> {
  const actor = assertUserActor(input.actor, 'SubmitDiagnosticCase');
  return observed(runtime, 'SubmitDiagnosticCase', input.caseId, async () => {
    const body = readBody(input.body, ['expected_version']);
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    await checkVersion(runtime, tx, aggregate, body.expected_version, input.operationId);
    const committed = await isCommitted(runtime, tx, aggregate.case.id, input.operationId);
    // F1 (Constitution section 23): an issued link is not an upload. An unverified asset blocks the
    // submit until it is confirmed or abandoned. How much verified evidence a case needs is a
    // founder decision (OD-DIAG-002-02) and is not invented here.
    if (
      !committed &&
      aggregate.mediaAssets.some(
        (a) =>
          a.sourceAssetId === null && a.processingStatus !== 'REJECTED' && a.verifiedAt === null,
      )
    ) {
      throw new AppError(DIAGNOSIS_MEDIA_UNVERIFIED);
    }
    if (!committed && input.propertyContext.archived) {
      throw new AppError(DIAGNOSIS_PROPERTY_ARCHIVED);
    }
    const opening = (await runtime.app.findOpeningVersion(tx, aggregate.case.id)) ?? 1;
    // Evaluated before any write; a status that cannot be submitted is still refused by the table.
    // A committed operation id is a retry: it replays and evaluates nothing (S3 applies to a new run).
    const evaluated =
      !committed && aggregate.case.status === 'DRAFT'
        ? await evaluateSafety(runtime, aggregate, opening, input)
        : undefined;
    const outcome = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command: { operation: 'submitCase' },
    });
    let check = await runtime.app.findLatestSafetyCheck(tx, aggregate.case.id);
    if (!outcome.replayed && evaluated !== undefined) {
      check = await runtime.app.recordSafetyCheck(tx, {
        ...evaluated,
        diagnosticCaseId: aggregate.case.id,
        operationId: input.operationId,
      });
      try {
        runtime.counters.policy.add(1, { outcome: check.outcome });
      } catch {
        // never fails the work
      }
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-case.submit',
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: {
          status: outcome.aggregate.case.status,
          version: outcome.aggregate.case.version,
          safety_outcome: check.outcome,
        },
      });
      await publish(runtime, tx, [
        diagnosticCaseSubmittedEvent(
          eventContext(actor, outcome.aggregate.case.updatedAt),
          outcome.aggregate.case,
          {
            verifiedMediaCount: aggregate.mediaAssets.filter(
              (a) => a.sourceAssetId === null && a.verifiedAt !== null,
            ).length,
            check,
            propertyContextVersion: opening,
          },
        ),
      ]);
    }
    if (check === undefined) throw new AppError(DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE);
    return {
      outcome: 'changed',
      aggregateId: aggregate.case.id,
      data: Object.freeze({
        diagnostic_case_id: aggregate.case.id,
        status: outcome.aggregate.case.status,
        version: outcome.aggregate.case.version,
        status_url: CASE_STATUS_URL(aggregate.case.id),
        safety_check: toSafetyCheckResponse(check),
      }),
    };
  });
}

export interface CloseInput extends UserCommandBase {
  readonly caseId: string;
  readonly body: unknown;
}

/** `CloseDiagnosticCase`. */
export async function closeDiagnosticCase(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: CloseInput,
): Promise<CommandResult<CaseTransitionResponse>> {
  const actor = assertUserActor(input.actor, 'CloseDiagnosticCase');
  return observed(runtime, 'CloseDiagnosticCase', input.caseId, async () => {
    const body = readBody(input.body, ['expected_version']);
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    await checkVersion(runtime, tx, aggregate, body.expected_version, input.operationId);
    const done = await runtime.transitions.run(tx, {
      caseId: aggregate.case.id,
      operationId: input.operationId,
      expectedVersion: aggregate.case.version,
      command: { operation: 'closeCase' },
    });
    if (!done.replayed) {
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: 'diagnostic-case.close',
        resource: { type: 'diagnostic_case', id: aggregate.case.id },
        after: { status: done.aggregate.case.status, version: done.aggregate.case.version },
      });
    }
    return {
      outcome: 'changed',
      aggregateId: aggregate.case.id,
      data: {
        diagnostic_case_id: aggregate.case.id,
        status: done.aggregate.case.status,
        version: done.aggregate.case.version,
        review_id: null,
      },
    };
  });
}

export const CASE_PERMISSIONS = Object.freeze({
  create: DIAGNOSTIC_CREATE,
  submit: DIAGNOSTIC_SUBMIT,
});
