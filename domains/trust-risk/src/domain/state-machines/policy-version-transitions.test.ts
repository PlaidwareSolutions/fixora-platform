import { describe, expect, test } from 'vitest';

import {
  POLICY_VERSION_STATES,
  type PolicyVersionAggregate,
} from '../aggregates/policy-version.js';
import { SYSTEM, SYSTEM_ID, TEST_REGISTRY, USER } from '../value-objects/fixtures.test-support.js';
import { PolicyScope } from '../value-objects/policy-scope.js';
import {
  APPROVER,
  AT,
  CREATOR,
  EXACT_VALUES,
  OTHER_POLICY,
  PLACEHOLDER_VALUES,
  SAMPLE,
  US_SCOPE,
  appError,
  day,
  versionIn,
  without,
} from './lifecycle-fixtures.test-support.js';
import {
  abandon,
  activate,
  approve,
  draftCreated,
  editDraft,
  guardCreate,
  retire,
  rollbackDraft,
  validate,
} from './policy-version-transitions.js';

const REASON = 'Reviewed and scheduled by the policy owner';

/** Every field of the saved version that is not the transition's to change. */
function fixed(version: PolicyVersionAggregate) {
  return { id: version.id, version: version.version };
}

describe('create (PE-12 (none) -> DRAFT)', () => {
  test('a declared policy passes with its definition and the checked creator', () => {
    const result = guardCreate({
      declared: [OTHER_POLICY, SAMPLE],
      policyName: SAMPLE.name,
      createdBy: CREATOR,
    });
    expect(result.definition).toBe(SAMPLE);
    expect(result.createdBy).toEqual(CREATOR);
  });

  test('a name declared nowhere is POLICY_NOT_DECLARED, the name not echoed', () => {
    const error = appError(() =>
      guardCreate({ declared: [SAMPLE], policyName: 'fixture.unknown-policy', createdBy: CREATOR }),
    );
    expect(error.code).toBe('POLICY_NOT_DECLARED');
    expect(error.status).toBe(404);
    expect(JSON.stringify(error)).not.toContain('fixture.unknown-policy');
  });

  test('a system creator is RISK_ACTOR_NOT_PERMITTED before the name is read', () => {
    const error = appError(() =>
      guardCreate(
        { declared: [], policyName: 'fixture.unknown-policy', createdBy: SYSTEM },
        { registry: TEST_REGISTRY },
      ),
    );
    expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
  });

  test('the created record names the version, no reason and the creator', () => {
    const version = versionIn('DRAFT', { versionNumber: 3 });
    expect(draftCreated(version, AT)).toEqual({
      operation: 'create',
      policyName: SAMPLE.name,
      policyVersion: 'v3',
      versionId: version.id,
      before: null,
      after: 'DRAFT',
      reason: null,
      actor: CREATOR,
      at: AT,
    });
  });
});

describe('AC-02 (PE-13): content is immutable after DRAFT; rollback is a new version', () => {
  test('a DRAFT edit returns the expected version, the checked values and the record', () => {
    const version = versionIn('DRAFT');
    const edit = editDraft(version, { actor: USER, at: AT, conditions: { limit: 4 } });
    expect(edit.expected).toEqual(fixed(version));
    expect(edit.conditions).toEqual({ limit: 4 });
    expect(edit.record).toMatchObject({
      operation: 'edit',
      before: 'DRAFT',
      after: 'DRAFT',
      reason: null,
    });
    expect(Object.isFrozen(edit)).toBe(true);
  });

  test.each(['VALIDATED', 'APPROVED', 'ACTIVE', 'RETIRED'] as const)(
    'an edit of a %s version is POLICY_VERSION_IMMUTABLE',
    (state) => {
      const error = appError(() =>
        editDraft(versionIn(state), { actor: USER, at: AT, conditions: { limit: 4 } }),
      );
      expect(error.code).toBe('POLICY_VERSION_IMMUTABLE');
      expect(error.status).toBe(409);
      expect(error.details).toBeUndefined();
    },
  );

  test('malformed values are a TypeError naming the parameter', () => {
    expect(() =>
      editDraft(versionIn('DRAFT'), { actor: USER, at: AT, conditions: { limit: Number.NaN } }),
    ).toThrow(/limit/);
  });

  test.each(POLICY_VERSION_STATES)(
    'rollback of a %s version copies its scope and values into a new draft',
    (state) => {
      const source = versionIn(state, { scope: US_SCOPE, conditions: PLACEHOLDER_VALUES });
      const before = structuredClone(source);
      // an approved source may be rolled back by anyone; a never-approved one by its creator only
      const author = source.approvedBy === null ? CREATOR : APPROVER;
      const draft = rollbackDraft(source, { createdBy: author });
      expect(draft).toEqual({
        policyDefinitionId: source.policyDefinitionId,
        scope: US_SCOPE,
        conditions: PLACEHOLDER_VALUES,
        effectiveFrom: null,
        effectiveTo: null,
        createdBy: author,
      });
      expect(PolicyScope.sameScope(draft.scope, source.scope)).toBe(true);
      expect(source).toEqual(before);
    },
  );

  test("an edit of a DRAFT by anyone but its creator is RISK_ACTOR_NOT_PERMITTED (PE-19: the values stay the creator's)", () => {
    const version = versionIn('DRAFT');
    const error = appError(() =>
      editDraft(version, { actor: APPROVER, at: AT, conditions: { limit: 4 } }),
    );
    expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
    expect(error.status).toBe(403);
    expect(error.details).toEqual({ operation: 'edit', actorType: 'user' });
    expect(JSON.stringify(error)).not.toContain(APPROVER.id);
    // the creator, in any letter case, still edits
    const upper = { ...CREATOR, id: CREATOR.id.toUpperCase() };
    expect(
      editDraft(version, { actor: upper, at: AT, conditions: { limit: 4 } }).conditions,
    ).toEqual({ limit: 4 });
  });

  test.each([
    ['DRAFT', {}],
    ['VALIDATED', {}],
    ['RETIRED', { approvedBy: null, approvedAt: null, activatedAt: null }],
  ] as const)(
    'rollback of a never-approved %s version by anyone but its creator is RISK_ACTOR_NOT_PERMITTED (PE-19)',
    (state, overrides) => {
      const source = versionIn(state, overrides);
      expect(source.approvedBy).toBeNull();
      const error = appError(() => rollbackDraft(source, { createdBy: APPROVER }));
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.details).toEqual({ operation: 'create', actorType: 'user' });
      expect(rollbackDraft(source, { createdBy: CREATOR }).createdBy).toEqual(CREATOR);
    },
  );

  test('rollback by a system actor is RISK_ACTOR_NOT_PERMITTED', () => {
    expect(
      appError(() =>
        rollbackDraft(versionIn('ACTIVE'), { createdBy: SYSTEM }, { registry: TEST_REGISTRY }),
      ).code,
    ).toBe('RISK_ACTOR_NOT_PERMITTED');
  });
});

describe('validate (PE-15)', () => {
  test('DRAFT -> VALIDATED with the placeholders in the record and nothing else changed', () => {
    const version = versionIn('DRAFT', { conditions: PLACEHOLDER_VALUES });
    const { changes, record } = validate(version, { actor: USER, at: AT, definition: SAMPLE });
    expect(changes).toEqual([
      {
        ...fixed(version),
        state: 'VALIDATED',
        effectiveFrom: null,
        effectiveTo: null,
        approval: null,
        stateChangedAt: AT,
        activatedAt: null,
        retiredAt: null,
      },
    ]);
    expect(record).toEqual({
      operation: 'validate',
      policyName: SAMPLE.name,
      policyVersion: 'v1',
      versionId: version.id,
      before: 'DRAFT',
      after: 'VALIDATED',
      reason: null,
      actor: USER,
      at: AT,
      placeholders: [
        { parameter: 'limit', decision: 'FD-09' },
        { parameter: 'tags', decision: 'FD-14' },
      ],
    });
    expect(Object.isFrozen(changes)).toBe(true);
    expect(Object.isFrozen(changes[0])).toBe(true);
    expect(Object.isFrozen(record)).toBe(true);
  });

  test('values that do not match are POLICY_VERSION_VALUES_INVALID; a VALIDATED version is a transition fault first', () => {
    const rest = without(EXACT_VALUES, 'limit');
    expect(
      appError(() =>
        validate(versionIn('DRAFT', { conditions: rest }), {
          actor: USER,
          at: AT,
          definition: SAMPLE,
        }),
      ).code,
    ).toBe('POLICY_VERSION_VALUES_INVALID');
    expect(
      appError(() =>
        validate(versionIn('VALIDATED', { conditions: rest }), {
          actor: USER,
          at: AT,
          definition: SAMPLE,
        }),
      ).details,
    ).toEqual({
      from: 'VALIDATED',
      operation: 'validate',
    });
  });
});

describe('approve (PE-19)', () => {
  const input = {
    approver: APPROVER,
    at: AT,
    reason: REASON,
    environment: 'production' as const,
    approverIsSoleHolder: false,
  };

  test('VALIDATED -> APPROVED writes the approval pair and records the reason', () => {
    const version = versionIn('VALIDATED');
    const { changes, record } = approve(version, input);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      ...fixed(version),
      state: 'APPROVED',
      approval: { approvedBy: APPROVER, approvedAt: AT },
      stateChangedAt: AT,
    });
    expect(record).toMatchObject({
      operation: 'approve',
      before: 'VALIDATED',
      after: 'APPROVED',
      reason: REASON,
      actor: APPROVER,
      selfApproval: false,
    });
  });

  test('a Development self-approval by the sole holder is marked selfApproval', () => {
    const { record } = approve(versionIn('VALIDATED'), {
      ...input,
      approver: CREATOR,
      environment: 'development',
      approverIsSoleHolder: true,
    });
    expect(record.selfApproval).toBe(true);
  });

  test('the creator in Production is POLICY_APPROVAL_SEPARATION_REQUIRED; a missing reason is RISK_TRANSITION_REASON_REQUIRED', () => {
    expect(
      appError(() => approve(versionIn('VALIDATED'), { ...input, approver: CREATOR })).details,
    ).toEqual({
      reason: 'self-approval-environment',
    });
    expect(appError(() => approve(versionIn('VALIDATED'), { ...input, reason: ' ' })).code).toBe(
      'RISK_TRANSITION_REASON_REQUIRED',
    );
  });

  // founder round 25 (2026-11-28): TEST lists are activated in Development and Staging only
  const withTest = (conditions: Record<string, unknown>) =>
    versionIn('VALIDATED', { conditions: conditions as PolicyVersionAggregate['conditions'] });

  test.each([['production', 'production']])(
    '%s: a version with a TEST_ list entry or string is POLICY_TEST_VALUES_NOT_PERMITTED, no value echoed',
    (_name, environment) => {
      for (const conditions of [
        { outcomeCodes: ['TEST_CLAIM_OUTCOME_A', 'TEST_CLAIM_OUTCOME_B'] },
        { outcomeCodes: ['REAL_LOOKING', 'TEST_HIDDEN'] },
        { label: 'TEST_LABEL' },
        { amount: 5_000, placeholder: true },
        { amount: { kind: 'unresolved', decision: 'OD-W6-05' }, placeholder: false },
      ]) {
        const error = appError(() =>
          approve(withTest(conditions), {
            ...input,
            environment: environment as 'production',
          }),
        );
        expect(error.code).toBe('POLICY_TEST_VALUES_NOT_PERMITTED');
        expect(error.status).toBe(422);
        expect(JSON.stringify(error)).not.toMatch(/TEST_CLAIM|TEST_HIDDEN|TEST_LABEL|REAL_LOOKING/);
      }
    },
  );

  test.each([undefined, 'local', 'Staging', ''])(
    'an unset or unknown environment (%s) approves nothing (fail closed, before the test values)',
    (environment) => {
      expect(() =>
        approve(withTest({ outcomeCodes: ['TEST_A'] }), {
          ...input,
          environment: environment as 'production',
        }),
      ).toThrow(TypeError);
    },
  );

  test.each(['development', 'staging'] as const)(
    '%s: a version with TEST_ values is approved',
    (environment) => {
      const { changes } = approve(withTest({ outcomeCodes: ['TEST_CLAIM_OUTCOME_A'] }), {
        ...input,
        environment,
      });
      expect(changes[0]).toMatchObject({ state: 'APPROVED' });
    },
  );

  test('in Production a version with no TEST_ value is approved', () => {
    const { changes } = approve(withTest({ outcomeCodes: ['A_TEST_B', 'TESTX'] }), input);
    expect(changes[0]).toMatchObject({ state: 'APPROVED' });
  });

  test('separation of duties is checked before the test values', () => {
    expect(
      appError(() =>
        approve(withTest({ outcomeCodes: ['TEST_A'] }), { ...input, approver: CREATOR }),
      ).code,
    ).toBe('POLICY_APPROVAL_SEPARATION_REQUIRED');
  });

  test('approving a DRAFT is a transition fault (validation cannot be skipped)', () => {
    expect(appError(() => approve(versionIn('DRAFT'), input)).details).toEqual({
      from: 'DRAFT',
      operation: 'approve',
    });
  });
});

describe('activate (PE-16, PE-7)', () => {
  const input = {
    actor: USER,
    at: AT,
    reason: REASON,
    active: [] as PolicyVersionAggregate[],
    environment: 'production' as const,
  };

  // founder round 25, review of #494: the TEST_ rule of approve is repeated at activation
  const approvedWith = (conditions: Record<string, unknown>) =>
    versionIn('APPROVED', { conditions: conditions as PolicyVersionAggregate['conditions'] });

  test.each([
    ['production', 'production'],
    ['an unset environment', undefined],
    ['an unknown environment', 'local'],
    ['another letter case', 'Development'],
  ])(
    '%s: activating a version with TEST_ values is POLICY_TEST_VALUES_NOT_PERMITTED, no value echoed',
    (_name, environment) => {
      for (const conditions of [
        { outcomeCodes: ['TEST_CLAIM_OUTCOME_A'] },
        { outcomeCodes: ['REAL_LOOKING', ' test_hidden'] },
        { label: 'Test_Label' },
        { amount: 5_000, placeholder: true },
        { amount: { kind: 'unresolved', decision: 'OD-W6-05' }, placeholder: false },
      ]) {
        const error = appError(() =>
          activate(approvedWith(conditions), {
            ...input,
            environment: environment as 'production',
          }),
        );
        expect(error.code).toBe('POLICY_TEST_VALUES_NOT_PERMITTED');
        expect(JSON.stringify(error)).not.toMatch(/CLAIM_OUTCOME_A|hidden|Label|REAL_LOOKING/);
      }
    },
  );

  test.each(['development', 'staging'] as const)(
    '%s: a version with TEST_ values is activated',
    (environment) => {
      const { changes } = activate(approvedWith({ outcomeCodes: ['TEST_CLAIM_OUTCOME_A'] }), {
        ...input,
        environment,
      });
      expect(changes.at(-1)).toMatchObject({ state: 'ACTIVE' });
    },
  );

  test('in Production a version with no TEST_ value is activated', () => {
    const { changes } = activate(approvedWith({ outcomeCodes: ['A_TEST_B', 'TESTX'] }), input);
    expect(changes.at(-1)).toMatchObject({ state: 'ACTIVE' });
  });

  test('APPROVED -> ACTIVE with the default window, approval kept, activation time recorded', () => {
    const version = versionIn('APPROVED');
    const { changes, record } = activate(version, input);
    expect(changes).toEqual([
      {
        ...fixed(version),
        state: 'ACTIVE',
        effectiveFrom: AT,
        effectiveTo: null,
        approval: { approvedBy: APPROVER, approvedAt: version.approvedAt },
        stateChangedAt: AT,
        activatedAt: AT,
        retiredAt: null,
      },
    ]);
    expect(record).toMatchObject({
      operation: 'activate',
      before: 'APPROVED',
      after: 'ACTIVE',
      reason: REASON,
    });
    expect(record).not.toHaveProperty('closedPredecessor');
  });

  test('an open-ended predecessor at the same exact scope is closed first, in the same result', () => {
    const predecessor = versionIn('ACTIVE', {
      versionNumber: 1,
      effectiveFrom: day(-30),
      effectiveTo: null,
    });
    const version = versionIn('APPROVED', { versionNumber: 2 });
    const { changes, record } = activate(version, {
      ...input,
      effectiveFrom: day(2),
      active: [predecessor],
    });
    expect(changes.map(({ id }) => id)).toEqual([predecessor.id, version.id]);
    expect(changes[0]).toEqual({
      ...fixed(predecessor),
      state: 'ACTIVE',
      effectiveFrom: day(-30),
      effectiveTo: day(2),
      approval: { approvedBy: APPROVER, approvedAt: predecessor.approvedAt },
      stateChangedAt: predecessor.stateChangedAt,
      activatedAt: predecessor.activatedAt,
      retiredAt: null,
    });
    expect(changes[1]).toMatchObject({ effectiveFrom: day(2), effectiveTo: null });
    expect(record.closedPredecessor).toEqual({
      versionId: predecessor.id,
      policyVersion: 'v1',
      effectiveTo: day(2),
    });
  });

  test('a later-starting predecessor and a bounded overlap are POLICY_SCOPE_CONFLICT', () => {
    const later = versionIn('ACTIVE', {
      versionNumber: 1,
      effectiveFrom: day(9),
      effectiveTo: null,
    });
    const boundedOverlap = versionIn('ACTIVE', {
      versionNumber: 1,
      effectiveFrom: day(-9),
      effectiveTo: day(9),
    });
    const version = versionIn('APPROVED', { versionNumber: 2 });
    expect(appError(() => activate(version, { ...input, active: [later] })).details).toEqual({
      rule: 'predecessor-starts-later',
      versions: ['v1', 'v2'],
    });
    expect(
      appError(() => activate(version, { ...input, active: [boundedOverlap] })).details,
    ).toEqual({
      rule: 'exclusive-scope',
      versions: ['v1', 'v2'],
    });
  });

  test('a back-dated window and a missing reason are refused before PE-7 is read', () => {
    const version = versionIn('APPROVED');
    expect(appError(() => activate(version, { ...input, effectiveFrom: day(-1) })).code).toBe(
      'POLICY_EFFECTIVE_WINDOW_INVALID',
    );
    expect(appError(() => activate(version, { ...input, reason: undefined })).code).toBe(
      'RISK_TRANSITION_REASON_REQUIRED',
    );
  });

  test('a nested scope is accepted alongside; the target in the active list is ignored', () => {
    const country = versionIn('ACTIVE', {
      versionNumber: 1,
      scope: US_SCOPE,
      effectiveFrom: day(-30),
    });
    const version = versionIn('APPROVED', { versionNumber: 2 });
    expect(
      activate(version, { ...input, active: [country, { ...version, state: 'ACTIVE' }] }).changes,
    ).toHaveLength(1);
  });

  test('a non-ACTIVE version or one of another policy in the active list is a TypeError', () => {
    const version = versionIn('APPROVED', { versionNumber: 2 });
    expect(() => activate(version, { ...input, active: [versionIn('RETIRED')] })).toThrow(
      TypeError,
    );
    expect(() =>
      activate(version, {
        ...input,
        active: [
          versionIn('ACTIVE', { policyDefinitionId: '4f2c6a8e-0b1d-4e3f-9a5c-7d9e1b3f5a7c' }),
        ],
      }),
    ).toThrow(TypeError);
  });

  test.each(['DRAFT', 'VALIDATED', 'ACTIVE', 'RETIRED'] as const)(
    'activating a %s version is a transition fault',
    (state) => {
      expect(appError(() => activate(versionIn(state), input)).details).toEqual({
        from: state,
        operation: 'activate',
      });
    },
  );
});

describe('retire (PE-7(b) for the remaining versions)', () => {
  const input = { actor: USER, at: AT, reason: REASON, active: [] as PolicyVersionAggregate[] };

  test('ACTIVE -> RETIRED keeps the window and records the retirement time', () => {
    const version = versionIn('ACTIVE');
    const { changes, record } = retire(version, input);
    expect(changes).toEqual([
      {
        ...fixed(version),
        state: 'RETIRED',
        effectiveFrom: version.effectiveFrom,
        effectiveTo: null,
        approval: { approvedBy: APPROVER, approvedAt: version.approvedAt },
        stateChangedAt: AT,
        activatedAt: version.activatedAt,
        retiredAt: AT,
      },
    ]);
    expect(record).toMatchObject({
      operation: 'retire',
      before: 'ACTIVE',
      after: 'RETIRED',
      reason: REASON,
    });
  });

  test('a system actor retires only when listed in retireSystemActors', () => {
    const version = versionIn('ACTIVE');
    expect(
      appError(() => retire(version, { ...input, actor: SYSTEM }, { registry: TEST_REGISTRY }))
        .code,
    ).toBe('RISK_ACTOR_NOT_PERMITTED');
    const { record } = retire(
      version,
      { ...input, actor: SYSTEM },
      { registry: TEST_REGISTRY, retireSystemActors: [SYSTEM_ID] },
    );
    expect(record.actor).toEqual(SYSTEM);
  });

  test('retire needs a reason and an ACTIVE version', () => {
    expect(appError(() => retire(versionIn('ACTIVE'), { ...input, reason: '' })).code).toBe(
      'RISK_TRANSITION_REASON_REQUIRED',
    );
    for (const state of ['DRAFT', 'VALIDATED', 'APPROVED', 'RETIRED'] as const) {
      expect(appError(() => retire(versionIn(state), input)).code).toBe(
        'POLICY_VERSION_TRANSITION_INVALID',
      );
    }
  });
});

describe('abandon (DRAFT, VALIDATED, APPROVED -> RETIRED)', () => {
  const input = { actor: USER, at: AT, reason: 'Superseded before activation' };

  test.each(['DRAFT', 'VALIDATED', 'APPROVED'] as const)('%s -> RETIRED with a reason', (state) => {
    const version = versionIn(state);
    const { changes, record } = abandon(version, input);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      ...fixed(version),
      state: 'RETIRED',
      retiredAt: AT,
      activatedAt: null,
      stateChangedAt: AT,
    });
    expect(record).toMatchObject({
      operation: 'abandon',
      before: state,
      after: 'RETIRED',
      reason: input.reason,
    });
  });

  test('ACTIVE and RETIRED cannot be abandoned; a missing reason is refused', () => {
    for (const state of ['ACTIVE', 'RETIRED'] as const) {
      expect(appError(() => abandon(versionIn(state), input)).details).toEqual({
        from: state,
        operation: 'abandon',
      });
    }
    expect(appError(() => abandon(versionIn('DRAFT'), { ...input, reason: null })).code).toBe(
      'RISK_TRANSITION_REASON_REQUIRED',
    );
  });

  test('a version that was ever ACTIVE is never abandoned', () => {
    expect(
      appError(() => abandon(versionIn('APPROVED', { activatedAt: day(-3) }), input)).code,
    ).toBe('POLICY_VERSION_TRANSITION_INVALID');
  });
});

describe('D11: every operation refuses an unlisted system actor before any other check', () => {
  const options = { registry: TEST_REGISTRY };
  const cases: readonly (readonly [string, () => unknown])[] = [
    [
      'edit',
      () => editDraft(versionIn('RETIRED'), { actor: SYSTEM, at: AT, conditions: {} }, options),
    ],
    [
      'validate',
      () => validate(versionIn('RETIRED'), { actor: SYSTEM, at: AT, definition: SAMPLE }, options),
    ],
    [
      'approve',
      () =>
        approve(
          versionIn('RETIRED'),
          {
            approver: SYSTEM,
            at: AT,
            reason: REASON,
            environment: 'development',
            approverIsSoleHolder: true,
          },
          options,
        ),
    ],
    [
      'activate',
      () =>
        activate(
          versionIn('RETIRED'),
          { actor: SYSTEM, at: AT, reason: REASON, active: [], environment: 'production' },
          options,
        ),
    ],
    [
      'retire',
      () =>
        retire(
          versionIn('RETIRED'),
          { actor: SYSTEM, at: AT, reason: REASON, active: [] },
          options,
        ),
    ],
    [
      'abandon',
      () => abandon(versionIn('RETIRED'), { actor: SYSTEM, at: AT, reason: REASON }, options),
    ],
  ];
  test.each(cases)('%s', (operation, run) => {
    const error = appError(run);
    expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
    expect(error.details).toEqual({ operation, actorType: 'system' });
  });
});
