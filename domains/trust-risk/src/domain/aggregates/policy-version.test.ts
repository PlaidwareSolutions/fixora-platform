import { AppError } from '@fixora/platform-errors';
import { isUnresolved, unresolved } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import {
  DEFINITION_ID,
  MARKET_ID,
  SYSTEM,
  TEST_REGISTRY,
  USER,
  USER_ID,
} from '../value-objects/fixtures.test-support.js';
import { PolicyScope } from '../value-objects/policy-scope.js';
import {
  POLICY_VERSION_STATES,
  effectiveWindow,
  isConditionValue,
  isPolicyVersionState,
  newPolicyVersionDraft,
  parsePolicyVersionLabel,
  policyConditions,
  policyVersionApproval,
  policyVersionLabel,
} from './policy-version.js';

const FROM = new Date('2026-12-01T00:00:00Z');
const TO = new Date('2027-01-01T00:00:00Z');

const draftInput = {
  policyDefinitionId: DEFINITION_ID,
  scope: { geography: { country: 'US', state: 'US-TX' } },
  conditions: { maxAmount: 250, enabled: true },
  createdBy: USER,
};

describe('PE-12: the version states are exactly the ADR-0010 lifecycle values', () => {
  test('the closed set, in lifecycle order', () => {
    expect(POLICY_VERSION_STATES).toEqual(['DRAFT', 'VALIDATED', 'APPROVED', 'ACTIVE', 'RETIRED']);
    expect(Object.isFrozen(POLICY_VERSION_STATES)).toBe(true);
    for (const state of ['draft', 'PENDING', 'EXPIRED', '', undefined]) {
      expect(isPolicyVersionState(state)).toBe(false);
    }
  });
});

describe('PE-14 (AC-08): the version identifier is v<n>', () => {
  test('labels and their numbers round-trip', () => {
    expect(policyVersionLabel(1)).toBe('v1');
    expect(policyVersionLabel(42)).toBe('v42');
    expect(parsePolicyVersionLabel('v1')).toBe(1);
    expect(parsePolicyVersionLabel(policyVersionLabel(9007199254740991))).toBe(9007199254740991);
  });

  test.each([0, -1, 1.5, Number.NaN, 9007199254740992])('number %s has no label', (number) => {
    expect(() => policyVersionLabel(number)).toThrow(TypeError);
  });

  test.each(['v0', 'v01', 'V1', '1', 'v', 'v1 ', 'v99999999999999999999', 1])(
    '%s is not a label',
    (label) => {
      expect(parsePolicyVersionLabel(label)).toBeUndefined();
    },
  );
});

describe('D4 (invariant 8): values hold parameter values or the placeholder itself', () => {
  test('every parameter kind and a placeholder are kept; the placeholder stays a placeholder', () => {
    const conditions = policyConditions({
      limit: 10.5,
      count: 3,
      enabled: false,
      label: 'tier-a',
      trades: ['plumbing', 'electrical'],
      threshold: unresolved('FD-09'),
      rawPlaceholder: { kind: 'unresolved', decision: 'FD-12' },
    });
    expect(conditions).toEqual({
      limit: 10.5,
      count: 3,
      enabled: false,
      label: 'tier-a',
      trades: ['plumbing', 'electrical'],
      threshold: { kind: 'unresolved', decision: 'FD-09' },
      rawPlaceholder: { kind: 'unresolved', decision: 'FD-12' },
    });
    expect(isUnresolved(conditions.threshold)).toBe(true);
    expect(isUnresolved(conditions.rawPlaceholder)).toBe(true);
    expect(Object.isFrozen(conditions)).toBe(true);
    expect(Object.isFrozen(conditions.trades)).toBe(true);
    expect(Object.isFrozen(conditions.rawPlaceholder)).toBe(true);
  });

  test('no default is ever substituted and the input is never kept', () => {
    const trades = ['plumbing'];
    const conditions = policyConditions({ trades, threshold: unresolved('FD-06') });
    trades.push('roofing');
    expect(conditions.trades).toEqual(['plumbing']);
    expect(conditions.threshold).toEqual({ kind: 'unresolved', decision: 'FD-06' });
  });

  test.each([
    ['a placeholder with a default', { kind: 'unresolved', decision: 'FD-09', default: 5 }],
    ['a placeholder with a malformed reference', { kind: 'unresolved', decision: 'fd-09' }],
    ['another object', { min: 1 }],
    ['null', null],
    ['an infinite number', Number.POSITIVE_INFINITY],
    ['NaN', Number.NaN],
    ['a list of numbers', [1, 2]],
    ['a string over 1,000 characters', 's'.repeat(1001)],
    ['a list over 1,000 items', Array.from({ length: 1001 }, () => 'x')],
  ])('%s is refused', (_name, value) => {
    expect(isConditionValue(value)).toBe(false);
    expect(() => policyConditions({ param: value })).toThrow(TypeError);
    expect(() => policyConditions({ param: value })).toThrow('"param"');
  });

  test('a malformed parameter name or a non-object values set is refused', () => {
    expect(() => policyConditions({ 'max-amount': 1 })).toThrow(/parameter name/);
    expect(() => policyConditions([1])).toThrow(TypeError);
    expect(() => policyConditions(null)).toThrow(TypeError);
  });
});

describe('D3, D6: a new draft is checked before any write', () => {
  test('a valid draft is frozen with its scope, values, window and creator', () => {
    const draft = newPolicyVersionDraft({
      ...draftInput,
      policyDefinitionId: DEFINITION_ID.toUpperCase(),
      effectiveFrom: FROM,
      effectiveTo: TO,
    });
    expect(draft).toEqual({
      policyDefinitionId: DEFINITION_ID,
      scope: { geography: { country: 'US', state: 'US-TX' } },
      conditions: { maxAmount: 250, enabled: true },
      effectiveFrom: FROM,
      effectiveTo: TO,
      createdBy: USER,
    });
    expect(Object.isFrozen(draft)).toBe(true);
    expect(draft).not.toHaveProperty('id');
  });

  test('the window defaults to unset; an empty window is allowed', () => {
    expect(newPolicyVersionDraft(draftInput)).toMatchObject({
      effectiveFrom: null,
      effectiveTo: null,
    });
    expect(effectiveWindow(FROM, FROM)).toEqual({ effectiveFrom: FROM, effectiveTo: FROM });
  });

  test('an end before the start, or an end without a start, is refused', () => {
    expect(() => effectiveWindow(TO, FROM)).toThrow(TypeError);
    expect(() => effectiveWindow(null, TO)).toThrow(TypeError);
    expect(() => effectiveWindow(new Date('x'), null)).toThrow(
      'effectiveFrom must be a valid Date',
    );
  });

  test('a malformed scope is POLICY_SCOPE_INVALID, before any other check', () => {
    let caught: unknown;
    try {
      newPolicyVersionDraft({
        ...draftInput,
        policyDefinitionId: 'not-a-uuid',
        scope: {
          geography: { country: 'US', state: 'US-TX', market: MARKET_ID },
          trade: 'plumbing',
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe('POLICY_SCOPE_INVALID');
    expect((caught as AppError).details).toEqual({ reason: 'malformed-identifier' });
  });

  test('a PolicyScope is accepted as the scope input', () => {
    const scope = PolicyScope.create({ geography: { country: 'US' } });
    expect(newPolicyVersionDraft({ ...draftInput, scope }).scope).toEqual(scope);
  });

  test('ids, values and the creator are checked', () => {
    expect(() => newPolicyVersionDraft({ ...draftInput, policyDefinitionId: 'x' })).toThrow(
      'policyDefinitionId must be a uuid',
    );
    expect(() => newPolicyVersionDraft({ ...draftInput, id: 'x' })).toThrow('id must be a uuid');
    expect(() =>
      newPolicyVersionDraft({ ...draftInput, conditions: { maxAmount: { min: 1 } } }),
    ).toThrow(TypeError);
    expect(() => newPolicyVersionDraft({ ...draftInput, createdBy: SYSTEM })).toThrow(
      'createdBy: ACTOR_SYSTEM_UNREGISTERED',
    );
  });

  test('D10: a registered system actor creates a draft when the registry holds it', () => {
    const draft = newPolicyVersionDraft({ ...draftInput, createdBy: SYSTEM }, TEST_REGISTRY);
    expect(draft.createdBy).toEqual(SYSTEM);
  });

  test('an approval checks its actor and time', () => {
    const at = new Date('2026-11-02T12:00:00Z');
    expect(policyVersionApproval({ approvedBy: USER, approvedAt: at })).toEqual({
      approvedBy: { type: 'user', id: USER_ID },
      approvedAt: at,
    });
    expect(() =>
      policyVersionApproval({
        approvedBy: { type: 'anonymous' as 'user', id: USER_ID },
        approvedAt: at,
      }),
    ).toThrow('approvedBy: ACTOR_TYPE_NOT_ADMITTED');
    expect(() => policyVersionApproval({ approvedBy: USER, approvedAt: new Date('x') })).toThrow(
      'approvedAt must be a valid Date',
    );
  });
});
