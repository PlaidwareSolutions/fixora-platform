'use client';

import type { PolicyListResponse, PolicyVersionListResponse } from '@fixora/api-client';
import { useCallback } from 'react';

import type { CommandDeps } from '../commands/command-api';
import { type ScreenRead, useScreenRead } from '../commands/use-screen-read';
import { readPolicies, readVersions } from './policies-api';
import type { PolicyRefusal } from './refusals';
import { type ParameterKind, isParameterKind } from './values';

/** The policy reads (FIX-MGMT-004 D-3), through the shared screen read. */

export type PolicySummary = PolicyListResponse['policies'][number];
export type VersionSummary = PolicyVersionListResponse['versions'][number];

/**
 * The parameters a version can be authored with: the declared kinds, or `undefined` when the policy is
 * not declared here or names a kind this screen does not know (fail closed: no form is offered).
 */
/**
 * Why a policy cannot be authored here: the service does not declare it, or it declares a parameter
 * kind this client does not know (fails closed). `undefined` when it can be authored.
 */
export function notAuthorableReason(
  policy: PolicySummary,
): 'not_declared' | 'unknown_kind' | undefined {
  if (!policy.declared || policy.parameters === null) return 'not_declared';
  return authorableParameters(policy) === undefined ? 'unknown_kind' : undefined;
}

export function authorableParameters(
  policy: PolicySummary,
): Readonly<Record<string, ParameterKind>> | undefined {
  if (!policy.declared || policy.parameters === null) return undefined;
  const entries = Object.entries(policy.parameters);
  if (!entries.every(([, kind]) => isParameterKind(kind))) return undefined;
  return Object.freeze(Object.fromEntries(entries) as Record<string, ParameterKind>);
}

const LIST_REPORT = Object.freeze({ name: 'policies_load_failed', route: '/manage/policies' });
const VERSIONS_REPORT = Object.freeze({
  name: 'policy_versions_load_failed',
  route: '/manage/policies/[policy]',
});

export function usePolicies(): ScreenRead<PolicyListResponse, PolicyRefusal> {
  return useScreenRead(readPolicies, LIST_REPORT);
}

export interface PolicyScreenData {
  readonly policy: PolicySummary | undefined;
  readonly versions: PolicyVersionListResponse;
}

/** One policy's summary and its versions, read together so the screen shows one moment. */
export function usePolicy(policyName: string): ScreenRead<PolicyScreenData, PolicyRefusal> {
  const read = useCallback(
    async (deps: CommandDeps) => {
      const [list, versions] = await Promise.all([
        readPolicies(deps),
        readVersions(deps, policyName),
      ]);
      if (!versions.ok) return versions;
      if (!list.ok) return list;
      return {
        ok: true as const,
        replayed: false,
        data: {
          policy: list.data.policies.find((policy) => policy.name === policyName),
          versions: versions.data,
        },
      };
    },
    [policyName],
  );
  return useScreenRead(read, VERSIONS_REPORT);
}
