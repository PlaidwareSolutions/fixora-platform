import type {
  CreatePolicyVersionRequest,
  PolicyDecisionResponse,
  PolicyListResponse,
  PolicyVersionDetailResponse,
  PolicyVersionListResponse,
  PolicyVersionResponse,
} from '@fixora/api-client';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
} from '../commands/command-api';
import { type PolicyRefusal, policyRefusalOf } from './refusals';
import type { ScopeNode } from './scope';
import type { ParameterValue } from './values';

/**
 * Every call the policy screens make (FIX-MGMT-004 D-3): the Trust & Risk staff routes under
 * `/api/v1/manage/`, through the shared command layer. The reads take no key; creating a draft version
 * takes one per submission (reused on a retry of the same body). It is not a staff power action
 * (`POWER_ACTIONS`); approval and activation are FIX-MGMT-005.
 */

export type PoliciesResult<T> = CommandResult<T, PolicyRefusal>;

export const POLICIES_SCOPE = 'policies';

export const readPolicies = (deps: CommandDeps): Promise<PoliciesResult<PolicyListResponse>> =>
  readWith(deps, policyRefusalOf, (correlationId) =>
    deps.api.call('listPolicies', { correlationId }),
  );

export const readVersions = (
  deps: CommandDeps,
  policyName: string,
): Promise<PoliciesResult<PolicyVersionListResponse>> =>
  readWith(deps, policyRefusalOf, (correlationId) =>
    deps.api.call('listPolicyVersions', { params: { policyName }, correlationId }),
  );

export const readVersion = (
  deps: CommandDeps,
  versionId: string,
): Promise<PoliciesResult<PolicyVersionDetailResponse>> =>
  readWith(deps, policyRefusalOf, (correlationId) =>
    deps.api.call('getPolicyVersion', { params: { versionId }, correlationId }),
  );

export const readDecision = (
  deps: CommandDeps,
  decisionId: string,
): Promise<PoliciesResult<PolicyDecisionResponse>> =>
  readWith(deps, policyRefusalOf, (correlationId) =>
    deps.api.call('getPolicyDecision', { params: { decisionId }, correlationId }),
  );

export interface NewVersion {
  readonly scope: ScopeNode;
  readonly values: Readonly<Record<string, ParameterValue>>;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
}

/** The request body: the window is sent only when set. */
export function versionBody(version: NewVersion): CreatePolicyVersionRequest {
  return {
    scope: version.scope,
    values: version.values,
    ...(version.effectiveFrom === null ? {} : { effective_from: version.effectiveFrom }),
    ...(version.effectiveTo === null ? {} : { effective_to: version.effectiveTo }),
  };
}

export function createVersion(
  deps: CommandDeps,
  policyName: string,
  version: NewVersion,
): Promise<PoliciesResult<PolicyVersionResponse>> {
  const body = versionBody(version);
  return submit(
    deps,
    policyRefusalOf,
    `${POLICIES_SCOPE}:create-version:${policyName}`,
    body,
    (intent) =>
      deps.api.call('createPolicyVersion', {
        params: { policyName },
        body,
        ...keyed(intent),
      }),
  );
}
