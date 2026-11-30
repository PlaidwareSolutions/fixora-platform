import {
  type ApiResult,
  type BackgroundCheckResponse,
  type ContractorCredentialsResponse,
  type CredentialEvidenceReadResponse,
  type EligibilityBlockListResponse,
  type Intent,
  type OverrideEligibilityBlockResponse,
  type OverrideHistoryResponse,
  type SupplyCredentialResponse,
  type TechnicianActivationReviewResponse,
  type TechnicianCredentialsResponse,
  type TechnicianEligibilityResponse,
  type TechnicianResponse,
  createCorrelation,
  createIntent,
  runCommand,
} from '@fixora/api-client';

import { RECENT_SIGN_IN_CODE } from '../access';
import { isExpiredAnswer } from '../load-access';
import type { ReviewDeps } from '../review/review-api';
import type { ActionResult } from '../review/use-action';
import {
  type ClearReasonCode,
  backgroundCheckBody,
  overrideBody,
  reasonedBody,
  versionBody,
} from './bodies';
import type { OnboardingStep } from './offer';
import { type CredentialRefusal, credentialRefusalOf } from './refusals';

/**
 * Every call the credential review screens make (FIX-OPSW-007 D-2), with the mechanics of the review
 * screens (`review-api.ts`): the generated client only, the credential renewed once through the
 * session controller, and one `Idempotency-Key` per submission held in the in-memory draft store, so
 * a retry of the same body reuses it and an edited body gets a new one. A retry after a person change
 * or a sign-out is not sent (G-CMD-RETRY-PERSON-1). No server prose reaches a screen.
 */

export type CredentialDeps = ReviewDeps;
export type CredentialResult<T> = ActionResult<T, CredentialRefusal>;

function readWith<T>(
  deps: CredentialDeps,
  send: (correlationId: string) => Promise<ApiResult<T>>,
): Promise<CredentialResult<T>> {
  const { correlationId } = createCorrelation();
  return deps.session
    .withRenewal(() => send(correlationId), isExpiredAnswer)
    .then((answer): CredentialResult<T> =>
      answer.ok
        ? { ok: true, data: answer.data, replayed: false }
        : { ok: false, refusal: credentialRefusalOf(answer.failure) },
    );
}

/** The statuses the review queue lists (FIX-SUP-007 D-4), the only values its filter accepts. */
export type QueueStatus = TechnicianActivationReviewResponse['items'][number]['status'];

export const QUEUE_STATUSES: readonly QueueStatus[] = Object.freeze([
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
]);

export const readQueue = (
  deps: CredentialDeps,
  page: { readonly after?: string | undefined; readonly status?: QueueStatus | undefined } = {},
): Promise<CredentialResult<TechnicianActivationReviewResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('listTechnicianActivationReview', {
      query: {
        ...(page.after === undefined ? {} : { after: page.after }),
        ...(page.status === undefined ? {} : { status: page.status }),
      },
      correlationId,
    }),
  );

export const readTechnician = (
  deps: CredentialDeps,
  technicianId: string,
): Promise<CredentialResult<TechnicianResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getTechnician', { params: { technicianId }, correlationId }),
  );

export const readTechnicianCredentials = (
  deps: CredentialDeps,
  technicianId: string,
): Promise<CredentialResult<TechnicianCredentialsResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('listTechnicianCredentials', { params: { technicianId }, correlationId }),
  );

export const readContractorCredentials = (
  deps: CredentialDeps,
  contractorId: string,
): Promise<CredentialResult<ContractorCredentialsResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('listContractorCredentials', { params: { contractorId }, correlationId }),
  );

export const readEligibility = (
  deps: CredentialDeps,
  technicianId: string,
): Promise<CredentialResult<TechnicianEligibilityResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getTechnicianEligibility', { params: { technicianId }, correlationId }),
  );

export type BlockSubjectType = 'technician' | 'contractor';

/** The blocks of one subject; the server audits the read (FIX-RISK-010 D-11). */
export const readBlocks = (
  deps: CredentialDeps,
  subjectType: BlockSubjectType,
  subjectId: string,
): Promise<CredentialResult<EligibilityBlockListResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getEligibilityBlocks', {
      query: { subject_type: subjectType, subject_id: subjectId },
      correlationId,
    }),
  );

/** The overrides of one subject; the server audits the read (FIX-RISK-012 D-13). */
export const readOverrideHistory = (
  deps: CredentialDeps,
  subjectType: BlockSubjectType,
  subjectId: string,
): Promise<CredentialResult<OverrideHistoryResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getOverrideHistory', {
      query: { subject_type: subjectType, subject_id: subjectId },
      correlationId,
    }),
  );

/**
 * The evidence and typed-detail read of one credential (FIX-SUP-007 D-2, OD-SUP-007-01 A): the
 * server audits every call, so the screen calls it on an explicit click only.
 */
export const readCredentialEvidence = (
  deps: CredentialDeps,
  credentialId: string,
): Promise<CredentialResult<CredentialEvidenceReadResponse>> =>
  readWith(deps, (correlationId) =>
    deps.api.call('getCredentialEvidence', { params: { credentialId }, correlationId }),
  );

/**
 * Renewing the same session does not make a sign-in recent (FIX-MGMT-001 D10): the power action's
 * refusal is not an expired credential, so it is answered by the step-up (D-10), not by a renewal and
 * a resend.
 */
const isExpiredForCommand = (answer: ApiResult<unknown>): boolean =>
  !(!answer.ok && answer.failure.kind === 'api' && answer.failure.code === RECENT_SIGN_IN_CODE) &&
  isExpiredAnswer(answer);

async function submit<T>(
  deps: CredentialDeps,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<CredentialResult<T>> {
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () => createIntent());
  const bound = deps.session.bind();
  const outcome = await runCommand(
    (attempt) => bound.withRenewal(() => send(attempt), isExpiredForCommand),
    {
      intent,
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      stillCurrent: bound.current,
    },
  );
  if (outcome.ok) {
    deps.drafts.forgetIntent(scope);
    return { ok: true, data: outcome.data, replayed: outcome.replayed };
  }
  if (outcome.state === 'aborted') deps.drafts.forgetIntent(scope);
  return { ok: false, refusal: credentialRefusalOf(outcome.failure) };
}

const keyed = (intent: Intent) => ({
  idempotencyKey: intent.idempotencyKey,
  correlationId: intent.correlationId,
});

/** The draft scope of one technician's workbench: every key and field of it starts with this. */
export const workbenchScope = (technicianId: string): string => `credentials-${technicianId}`;

export function startVerification(
  deps: CredentialDeps,
  scope: string,
  credentialId: string,
  expectedVersion: number,
): Promise<CredentialResult<SupplyCredentialResponse>> {
  const body = versionBody(expectedVersion);
  return submit(deps, `${scope}:start:${credentialId}`, body, (intent) =>
    deps.api.call('startCredentialVerification', {
      params: { credentialId },
      body,
      ...keyed(intent),
    }),
  );
}

export function verifyCredential(
  deps: CredentialDeps,
  scope: string,
  credentialId: string,
  expectedVersion: number,
): Promise<CredentialResult<SupplyCredentialResponse>> {
  const body = versionBody(expectedVersion);
  return submit(deps, `${scope}:verify:${credentialId}`, body, (intent) =>
    deps.api.call('verifyCredential', { params: { credentialId }, body, ...keyed(intent) }),
  );
}

export function rejectCredential(
  deps: CredentialDeps,
  scope: string,
  credentialId: string,
  expectedVersion: number,
  reasonCode: string,
): Promise<CredentialResult<SupplyCredentialResponse>> {
  const body = reasonedBody(expectedVersion, reasonCode);
  return submit(deps, `${scope}:reject:${credentialId}`, body, (intent) =>
    deps.api.call('rejectCredential', { params: { credentialId }, body, ...keyed(intent) }),
  );
}

export function confirmStep(
  deps: CredentialDeps,
  scope: string,
  technicianId: string,
  step: OnboardingStep,
  expectedVersion: number,
): Promise<CredentialResult<TechnicianResponse>> {
  const body = versionBody(expectedVersion);
  return submit(deps, `${scope}:step:${step}`, body, (intent) =>
    deps.api.call('confirmOnboardingStep', {
      params: { technicianId, step },
      body,
      ...keyed(intent),
    }),
  );
}

export function confirmPaymentReadiness(
  deps: CredentialDeps,
  scope: string,
  technicianId: string,
  expectedVersion: number,
  reasonCode: string,
): Promise<CredentialResult<TechnicianResponse>> {
  const body = reasonedBody(expectedVersion, reasonCode);
  return submit(deps, `${scope}:payment-readiness`, body, (intent) =>
    deps.api.call('confirmPaymentReadiness', { params: { technicianId }, body, ...keyed(intent) }),
  );
}

export function approveTechnician(
  deps: CredentialDeps,
  scope: string,
  technicianId: string,
  expectedVersion: number,
): Promise<CredentialResult<TechnicianResponse>> {
  const body = versionBody(expectedVersion);
  return submit(deps, `${scope}:approve`, body, (intent) =>
    deps.api.call('approveTechnician', { params: { technicianId }, body, ...keyed(intent) }),
  );
}

export function activateTechnician(
  deps: CredentialDeps,
  scope: string,
  technicianId: string,
  expectedVersion: number,
): Promise<CredentialResult<TechnicianResponse>> {
  const body = versionBody(expectedVersion);
  return submit(deps, `${scope}:activate`, body, (intent) =>
    deps.api.call('activateTechnician', { params: { technicianId }, body, ...keyed(intent) }),
  );
}

export function rejectTechnician(
  deps: CredentialDeps,
  scope: string,
  technicianId: string,
  expectedVersion: number,
  reasonCode: string,
): Promise<CredentialResult<TechnicianResponse>> {
  const body = reasonedBody(expectedVersion, reasonCode);
  return submit(deps, `${scope}:reject-technician`, body, (intent) =>
    deps.api.call('rejectTechnician', { params: { technicianId }, body, ...keyed(intent) }),
  );
}

export function suspendTechnician(
  deps: CredentialDeps,
  scope: string,
  technicianId: string,
  expectedVersion: number,
  reasonCode: string,
): Promise<CredentialResult<TechnicianResponse>> {
  const body = reasonedBody(expectedVersion, reasonCode);
  return submit(deps, `${scope}:suspend`, body, (intent) =>
    deps.api.call('suspendTechnician', { params: { technicianId }, body, ...keyed(intent) }),
  );
}

export function recordBackgroundCheck(
  deps: CredentialDeps,
  scope: string,
  technicianId: string,
  providerKey: string,
  providerReference: string,
): Promise<CredentialResult<BackgroundCheckResponse>> {
  const body = backgroundCheckBody(providerKey, providerReference);
  return submit(deps, `${scope}:background-check`, body, (intent) =>
    deps.api.call('recordBackgroundCheck', { params: { technicianId }, body, ...keyed(intent) }),
  );
}

/** A staff power action (FIX-RISK-012; ADR-0014): the server asks for a sign-in within 15 minutes. */
export function overrideBlock(
  deps: CredentialDeps,
  scope: string,
  blockId: string,
  clearReasonCode: ClearReasonCode,
  reason: string,
): Promise<CredentialResult<OverrideEligibilityBlockResponse>> {
  const body = overrideBody(clearReasonCode, reason);
  return submit(deps, `${scope}:override:${blockId}`, body, (intent) =>
    deps.api.call('overrideEligibilityBlock', { params: { blockId }, body, ...keyed(intent) }),
  );
}
