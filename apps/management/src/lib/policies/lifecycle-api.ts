import type {
  PolicyPreviewResponse,
  PolicyVersionActivateRequest,
  PolicyVersionReasonRequest,
  PolicyVersionResponse,
  PolicyVersionValidateRequest,
  PreviewPolicyRequest,
  RetiredPolicyVersionResponse,
} from '@fixora/api-client';

import { type CommandDeps, keyed, readWith, submit } from '../commands/command-api';
import { POLICIES_SCOPE, type PoliciesResult } from './policies-api';
import { policyRefusalOf } from './refusals';

/**
 * The lifecycle calls of the policy screen (FIX-MGMT-005 D-2): validate, approve, activate, retire
 * or abandon one version, each at the version the screen read (`expected_version`), each with its own
 * key per submission (reused on a retry of the same body, FIX-API-003); and the preview, which records
 * nothing and takes no key (FIX-RISK-014). Approve, activate and retire are staff power actions
 * (`POWER_ACTIONS`): the server asks for a sign-in from the last 15 minutes.
 */

export type LifecycleOperation = 'validate' | 'approve' | 'activate' | 'retire';

const keyScope = (operation: LifecycleOperation, versionId: string): string =>
  `${POLICIES_SCOPE}:${operation}:${versionId}`;

export function validateVersion(
  deps: CommandDeps,
  versionId: string,
  expectedVersion: number,
): Promise<PoliciesResult<PolicyVersionResponse>> {
  const body: PolicyVersionValidateRequest = { expected_version: expectedVersion };
  return submit(deps, policyRefusalOf, keyScope('validate', versionId), body, (intent) =>
    deps.api.call('validatePolicyVersion', { params: { versionId }, body, ...keyed(intent) }),
  );
}

export function approveVersion(
  deps: CommandDeps,
  versionId: string,
  expectedVersion: number,
  reason: string,
): Promise<PoliciesResult<PolicyVersionResponse>> {
  const body: PolicyVersionReasonRequest = { expected_version: expectedVersion, reason };
  return submit(deps, policyRefusalOf, keyScope('approve', versionId), body, (intent) =>
    deps.api.call('approvePolicyVersion', { params: { versionId }, body, ...keyed(intent) }),
  );
}

/**
 * Activation keeps the window stored on the version: the body carries no `effective_from` or
 * `effective_to`, so the server takes the stored start (or now when none is stored) and the stored
 * end (FIX-MGMT-005 D-5).
 */
export function activateVersion(
  deps: CommandDeps,
  versionId: string,
  expectedVersion: number,
  reason: string,
): Promise<PoliciesResult<PolicyVersionResponse>> {
  const body: PolicyVersionActivateRequest = { expected_version: expectedVersion, reason };
  return submit(deps, policyRefusalOf, keyScope('activate', versionId), body, (intent) =>
    deps.api.call('activatePolicyVersion', { params: { versionId }, body, ...keyed(intent) }),
  );
}

/** Retires an ACTIVE version, or abandons one that was never ACTIVE (the server says which). */
export function retireVersion(
  deps: CommandDeps,
  versionId: string,
  expectedVersion: number,
  reason: string,
): Promise<PoliciesResult<RetiredPolicyVersionResponse>> {
  const body: PolicyVersionReasonRequest = { expected_version: expectedVersion, reason };
  return submit(deps, policyRefusalOf, keyScope('retire', versionId), body, (intent) =>
    deps.api.call('retirePolicyVersion', { params: { versionId }, body, ...keyed(intent) }),
  );
}

/** The preview of the version in force; nothing is recorded, so no key (FIX-RISK-014 D-9). */
export const previewPolicy = (
  deps: CommandDeps,
  policyName: string,
  body: PreviewPolicyRequest,
): Promise<PoliciesResult<PolicyPreviewResponse>> =>
  readWith(deps, policyRefusalOf, (correlationId) =>
    deps.api.call('previewPolicy', { params: { policyName }, body, correlationId }),
  );
