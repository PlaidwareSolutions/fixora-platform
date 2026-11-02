import { AppError } from '@fixora/platform-errors';
import { definePolicy, unresolved } from '@fixora/platform-policy';

import type {
  PolicyConditions,
  PolicyVersionAggregate,
  PolicyVersionState,
} from '../aggregates/policy-version.js';
import { policyVersionLabel } from '../aggregates/policy-version.js';
import { DEFINITION_ID, MARKET_ID, USER } from '../value-objects/fixtures.test-support.js';
import { PolicyScope } from '../value-objects/policy-scope.js';

/**
 * Shared fixtures of the FIX-RISK-003 state-machine unit tests: a declared policy with one
 * parameter of every kind, a version builder in any state, and a helper that returns the
 * `AppError` a call raises (failing the test otherwise).
 */

export const CREATOR = USER;
export const APPROVER = Object.freeze({
  type: 'user' as const,
  id: '6f3b8d2e-1a4c-4e9f-8b7d-3c5a9e1f2b4d',
});
export const OTHER_USER = Object.freeze({
  type: 'user' as const,
  id: '9a4c1e3f-2b5d-4f6a-8c9e-1d3b5f7a9c2e',
});

export const AT = new Date('2026-12-01T00:00:00.000Z');

/** `AT` plus `days` days (negative for earlier). */
export function day(days: number): Date {
  return new Date(AT.getTime() + days * 86_400_000);
}

export const SAMPLE = definePolicy({
  name: 'fixture.lifecycle-sample',
  owner: 'FIX-RISK-003',
  description: 'A policy with one parameter of every kind, for the lifecycle unit tests.',
  parameters: {
    limit: 'number',
    count: 'integer',
    enabled: 'boolean',
    label: 'string',
    tags: 'string-list',
  },
  reasons: ['WITHIN_LIMIT'],
  evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
});

export const OTHER_POLICY = definePolicy({
  name: 'fixture.other-policy',
  owner: 'FIX-RISK-003',
  description: 'Another policy, for the other-policy refusal.',
  parameters: { limit: 'number' },
  reasons: ['WITHIN_LIMIT'],
  evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
});

export const EXACT_VALUES: PolicyConditions = Object.freeze({
  limit: 2.5,
  count: 3,
  enabled: true,
  label: 'standard',
  tags: Object.freeze(['a', 'b']),
});

export const PLACEHOLDER_VALUES: PolicyConditions = Object.freeze({
  ...EXACT_VALUES,
  limit: unresolved('FD-09'),
  tags: unresolved('FD-14'),
});

export const TX_SCOPE = PolicyScope.create({ geography: { country: 'US', state: 'US-TX' } });
export const US_SCOPE = PolicyScope.create({ geography: { country: 'US' } });
export const MARKET_SCOPE = PolicyScope.create({
  geography: { country: 'US', state: 'US-TX', market: MARKET_ID },
});

/** A copy of `values` without the named parameters. */
export function without(values: PolicyConditions, ...names: readonly string[]): PolicyConditions {
  return Object.freeze(
    Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name))),
  );
}

let sequence = 0;

/** A uuid unique within the test run. */
export function nextId(): string {
  sequence += 1;
  return `00000000-0000-4000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

export interface VersionOverrides extends Partial<PolicyVersionAggregate> {
  readonly versionNumber?: number;
}

/** A version of `SAMPLE` in `state`, with the fields that state implies. */
export function versionIn(
  state: PolicyVersionState,
  overrides: VersionOverrides = {},
): PolicyVersionAggregate {
  const versionNumber = overrides.versionNumber ?? 1;
  const approved = state === 'APPROVED' || state === 'ACTIVE' || state === 'RETIRED';
  const activated = state === 'ACTIVE' || (state === 'RETIRED' && overrides.activatedAt !== null);
  const base: PolicyVersionAggregate = {
    id: nextId(),
    policyDefinitionId: DEFINITION_ID,
    policyName: SAMPLE.name,
    versionNumber,
    label: policyVersionLabel(versionNumber),
    scope: TX_SCOPE,
    state,
    effectiveFrom: activated ? day(-10) : null,
    effectiveTo: null,
    conditions: EXACT_VALUES,
    createdBy: CREATOR,
    approvedBy: approved ? APPROVER : null,
    approvedAt: approved ? day(-11) : null,
    stateChangedAt: day(-10),
    activatedAt: activated ? day(-10) : null,
    retiredAt: state === 'RETIRED' ? day(-1) : null,
    version: 3,
    createdAt: day(-12),
    updatedAt: day(-10),
  };
  return Object.freeze({ ...base, ...overrides, label: policyVersionLabel(versionNumber) });
}

/** The `AppError` `run` throws; rethrows anything else and fails when `run` returns. */
export function appError(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected an AppError');
}
