import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import {
  prepareFinding,
  prepareInstalledPart,
  prepareScopeVersion,
  prepareServiceOutcome,
  prepareWorkTask,
} from './child-writes.js';
import {
  CHANGE_2_ID,
  HOMEOWNER,
  HOMEOWNER_ID,
  OTHER_TECH,
  REQUEST_ID,
  STAFF,
  T0,
  T1,
  TECH,
  TECH_ID,
  V1,
  V2,
  V3,
  ASSIGNMENT_ID,
  change,
  codeOf,
  conditions,
  confirmation,
  confirmedScope,
  evidence,
  finding,
  history,
  outcome,
  part,
  version,
  withChange,
  workOrder,
} from './fixtures.test-support.js';
import { scopePrice } from '../value-objects/price.js';
import {
  approveScopeChange,
  completeWork,
  confirmScope,
  prepareWorkOrder,
  rejectScopeChange,
  requestScopeChange,
} from './work-order-operations.js';

/**
 * AC-2: one `describe` per invariant of specification section 6, each with a test that fails when
 * the rule is removed (the break-by-hand record of plan section 10 names the mutation for each).
 */

describe('invariant 1: a technician-confirmed finding is distinct from the AI preliminary diagnosis', () => {
  const input = { description: 'Clogged drain line', observedAt: T0, findings: [] };

  test("only the work order's own technician records a finding", () => {
    expect(prepareFinding(workOrder('TECH_REVIEW'), { ...input, actor: TECH }).input).toEqual({
      technicianId: TECH_ID,
      description: 'Clogged drain line',
      observedAt: T0,
      supersedesFindingId: null,
    });
  });

  test('a person (staff, homeowner, or anyone relaying the AI result) or another technician is refused', () => {
    for (const actor of [STAFF, HOMEOWNER, OTHER_TECH]) {
      expect(codeOf(() => prepareFinding(workOrder('TECH_REVIEW'), { ...input, actor })).code).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
    }
  });

  test('the prepared finding carries no source or diagnosis field: the source type is fixed by the schema', () => {
    const prepared = prepareFinding(workOrder('TECH_REVIEW'), {
      ...input,
      actor: TECH,
      ...({ sourceType: 'AI_INFERRED', diagnosisId: V1 } as object),
    });
    expect(Object.keys(prepared.input).sort()).toEqual([
      'description',
      'observedAt',
      'supersedesFindingId',
      'technicianId',
    ]);
  });
});

/** A valid price (test data), for the steps that now always need one (FIX-TECH-021 D-1). */
const priced = (() => {
  const outcome = scopePrice(
    [{ kind: 'LABOR', amount: money(12550n, 'USD') }],
    money(12550n, 'USD'),
  );
  if (!outcome.ok) throw new Error('fixture');
  return outcome.price;
})();

describe('invariant 2: every approved scope references an immutable scope version', () => {
  test('a confirmation names the latest scope version of this work order; an older draft is stale', () => {
    const scope = history([version(V1, 1, null), version(V2, 2, V1)]);
    const ok = confirmScope(workOrder('TECH_REVIEW'), {
      actor: TECH,
      scopeVersionId: V2,
      scope,
      confirmedAt: T1,
    });
    expect(ok.confirmation.scopeVersionId).toBe(V2);
    expect(
      codeOf(() =>
        confirmScope(workOrder('TECH_REVIEW'), {
          actor: TECH,
          scopeVersionId: V1,
          scope,
          confirmedAt: T1,
        }),
      ).code,
    ).toBe('SERVICE_SCOPE_VERSION_STALE');
  });

  test('a confirmation with no scope version is refused', () => {
    expect(
      codeOf(() =>
        confirmScope(workOrder('TECH_REVIEW'), {
          actor: TECH,
          scopeVersionId: V1,
          scope: history([]),
          confirmedAt: T1,
        }),
      ).details,
    ).toEqual({ precondition: 'NO_SCOPE_VERSION' });
  });

  test('an approval names the proposed version the person saw; another version is stale', () => {
    const decision = {
      actor: HOMEOWNER,
      expectedChangeVersion: 3,
      proposedScopeVersionId: V3,
      scope: withChange('PENDING'),
      decidedAt: T1,
    };
    expect(
      codeOf(() =>
        approveScopeChange(workOrder('SCOPE_CHANGE_PENDING'), change('PENDING', V1, V2), decision),
      ).code,
    ).toBe('SERVICE_SCOPE_VERSION_STALE');
  });

  test('a scope version in review is based on the latest version, a proposal on the authorised one (D-8)', () => {
    const draft = history([version(V1, 1, null), version(V2, 2, V1)]);
    expect(
      prepareScopeVersion(workOrder('TECH_REVIEW'), {
        actor: TECH,
        basedOnScopeVersionId: V2,
        workDescription: 'v3',
        price: priced,
        scope: draft,
      }).input.basedOnScopeVersionId,
    ).toBe(V2);
    expect(
      codeOf(() =>
        prepareScopeVersion(workOrder('TECH_REVIEW'), {
          actor: TECH,
          basedOnScopeVersionId: V1,
          workDescription: 'branch',
          price: null,
          scope: draft,
        }),
      ).code,
    ).toBe('SERVICE_SCOPE_VERSION_STALE');
    // after a rejected v2, a new proposal is based on the authorised v1, not on v2
    const rejected = withChange('REJECTED');
    expect(
      prepareScopeVersion(workOrder('IN_PROGRESS'), {
        actor: TECH,
        basedOnScopeVersionId: V1,
        workDescription: 'v3',
        price: priced,
        scope: rejected,
      }).input.basedOnScopeVersionId,
    ).toBe(V1);
    expect(
      codeOf(() =>
        prepareScopeVersion(workOrder('IN_PROGRESS'), {
          actor: TECH,
          basedOnScopeVersionId: V2,
          workDescription: 'v3',
          price: null,
          scope: rejected,
        }),
      ).code,
    ).toBe('SERVICE_SCOPE_VERSION_STALE');
  });
});

describe('FIX-SVC-006 D-4 and FIX-TECH-021 D-1: a price is immutable with its version; every version is priced', () => {
  const pricedConfirmed = history([version(V1, 1, null, { price: priced })], [confirmation(V1)]);

  test('a proposal carries its own price into the new version', () => {
    const write = prepareScopeVersion(workOrder('IN_PROGRESS'), {
      actor: TECH,
      basedOnScopeVersionId: V1,
      workDescription: 'v2',
      price: priced,
      scope: pricedConfirmed,
    });
    expect(write.input.price).toBe(priced);
  });

  test('after a priced version, a proposal without a price is PRICE_REQUIRED', () => {
    const refusal = codeOf(() =>
      prepareScopeVersion(workOrder('IN_PROGRESS'), {
        actor: TECH,
        basedOnScopeVersionId: V1,
        workDescription: 'v2',
        price: null,
        scope: pricedConfirmed,
      }),
    );
    expect(refusal).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'PRICE_REQUIRED' },
    });
  });

  test('FIX-TECH-021 D-1 (OD-SVC-006-02 B): an unpriced history refuses a version without a price too', () => {
    for (const [state, scope, base] of [
      ['TECH_REVIEW', history([]), null],
      ['IN_PROGRESS', confirmedScope(), V1],
    ] as const) {
      expect(
        codeOf(() =>
          prepareScopeVersion(workOrder(state), {
            actor: TECH,
            basedOnScopeVersionId: base,
            workDescription: 'v',
            price: null,
            scope,
          }),
        ),
      ).toEqual({
        code: 'SERVICE_PRECONDITION_NOT_MET',
        details: { precondition: 'PRICE_REQUIRED' },
      });
    }
  });

  test('a price that the price rules did not build is a programming error', () => {
    expect(() =>
      prepareScopeVersion(workOrder('IN_PROGRESS'), {
        actor: TECH,
        basedOnScopeVersionId: V1,
        workDescription: 'v2',
        price: { total: money(1n, 'USD'), lines: [] },
        scope: confirmedScope(),
      }),
    ).toThrow(TypeError);
  });
});

describe('invariant 3: no extra work needing approval proceeds without a current valid approval', () => {
  const taskInput = (scopeVersionId: string, scope = withChange('PENDING')) => ({
    actor: TECH,
    scopeVersionId,
    description: 'Replace the valve',
    completedAt: T1,
    scope,
  });

  test('a task under the current authorised version is accepted', () => {
    expect(
      prepareWorkTask(workOrder('IN_PROGRESS'), taskInput(V1, confirmedScope())).input,
    ).toMatchObject({ scopeVersionId: V1 });
    expect(
      prepareWorkTask(workOrder('IN_PROGRESS'), taskInput(V2, withChange('APPROVED'))).input,
    ).toMatchObject({ scopeVersionId: V2 });
  });

  test('a task under a proposal that is pending or rejected, or a superseded version, is refused', () => {
    // pending: the work order is not IN_PROGRESS (fail closed even for the base scope)
    expect(
      codeOf(() => prepareWorkTask(workOrder('SCOPE_CHANGE_PENDING'), taskInput(V1))).code,
    ).toBe('SERVICE_WRITE_NOT_ALLOWED_IN_STATE');
    // an inconsistent caller that still says IN_PROGRESS: the pending proposal is not authorised
    expect(codeOf(() => prepareWorkTask(workOrder('IN_PROGRESS'), taskInput(V2))).code).toBe(
      'SERVICE_SCOPE_APPROVAL_REQUIRED',
    );
    expect(
      codeOf(() => prepareWorkTask(workOrder('IN_PROGRESS'), taskInput(V2, withChange('REJECTED'))))
        .code,
    ).toBe('SERVICE_SCOPE_APPROVAL_REQUIRED');
    expect(
      codeOf(() => prepareWorkTask(workOrder('IN_PROGRESS'), taskInput(V1, withChange('APPROVED'))))
        .code,
    ).toBe('SERVICE_SCOPE_APPROVAL_REQUIRED');
  });

  test('a part is recorded only while work is in progress', () => {
    const partInput = {
      actor: TECH,
      description: 'Valve',
      quantity: 1,
      installedAt: T1,
      scope: confirmedScope(),
      parts: [],
      tasks: [],
    };
    expect(prepareInstalledPart(workOrder('IN_PROGRESS'), partInput).expectedVersion).toBe(7);
    for (const state of [
      'SCOPE_CHANGE_PENDING',
      'CUSTOMER_REJECTED',
      'CUSTOMER_APPROVED',
    ] as const) {
      expect(codeOf(() => prepareInstalledPart(workOrder(state), partInput)).code).toBe(
        'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
      );
    }
  });

  test('a scope change is created PENDING and nothing approves it automatically (OD-W5-03)', () => {
    const result = requestScopeChange(workOrder('IN_PROGRESS'), {
      actor: TECH,
      proposedScopeVersionId: V2,
      scope: history([version(V1, 1, null), version(V2, 2, V1)], [confirmation(V1)]),
      requestedAt: T1,
    });
    expect(result.change.state).toBe('SCOPE_CHANGE_PENDING');
    expect(Object.keys(result.scopeChange)).not.toContain('status');
  });

  test('a technician cannot approve their own change (a decision needs a person)', () => {
    expect(
      codeOf(() =>
        approveScopeChange(workOrder('SCOPE_CHANGE_PENDING'), change('PENDING', V1, V2), {
          actor: TECH,
          expectedChangeVersion: 3,
          proposedScopeVersionId: V2,
          scope: withChange('PENDING'),
          decidedAt: T1,
        }),
      ).code,
    ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
  });
});

describe('invariant 4: a stale scope-version approval returns a conflict', () => {
  const base = {
    actor: HOMEOWNER,
    expectedChangeVersion: 3,
    proposedScopeVersionId: V2,
    scope: withChange('PENDING'),
    decidedAt: T1,
  };
  const pending = () => change('PENDING', V1, V2);

  test('the version the person saw is the current one: accepted, and the decision carries it for the compare-and-set', () => {
    const result = approveScopeChange(workOrder('SCOPE_CHANGE_PENDING'), pending(), base);
    expect(result.decision).toMatchObject({
      status: 'APPROVED',
      version: 3,
      decidedByUserId: HOMEOWNER_ID,
    });
  });

  test('an older change version is stale, for an approval and for a rejection', () => {
    for (const decide of [approveScopeChange, rejectScopeChange]) {
      expect(
        codeOf(() =>
          decide(workOrder('SCOPE_CHANGE_PENDING'), pending(), {
            ...base,
            expectedChangeVersion: 2,
          }),
        ).code,
      ).toBe('SERVICE_SCOPE_VERSION_STALE');
    }
  });

  test('a change whose base is no longer the authorised scope is stale', () => {
    const moved = history(
      [version(V1, 1, null), version(V2, 2, V1), version(V3, 3, V1)],
      [confirmation(V1)],
      [change('APPROVED', V1, V3, { id: CHANGE_2_ID }), change('PENDING', V1, V2)],
    );
    expect(
      codeOf(() =>
        approveScopeChange(workOrder('SCOPE_CHANGE_PENDING'), pending(), { ...base, scope: moved }),
      ).code,
    ).toBe('SERVICE_SCOPE_VERSION_STALE');
  });
});

describe('invariant 5: completion requires the configured evidence conditions', () => {
  const complete = (
    evidenceRows: ReturnType<typeof evidence>[],
    configured: unknown = conditions(),
  ) =>
    completeWork(workOrder('IN_PROGRESS'), {
      actor: TECH,
      conditions: configured as ReturnType<typeof conditions>,
      evidence: evidenceRows,
      completedAt: T1,
    });

  test('met: completion recorded by the technician, the applied configuration returned', () => {
    const result = complete([evidence('BEFORE'), evidence('AFTER')]);
    expect(result.completion).toEqual({ completedByTechnicianId: TECH_ID, completedAt: T1 });
    expect(result.conditionsApplied.policyName).toBe('service.completion');
  });

  test('a missing kind is refused, naming the kinds', () => {
    expect(codeOf(() => complete([evidence('BEFORE')]))).toEqual({
      code: 'SERVICE_COMPLETION_CONDITIONS_NOT_MET',
      details: { missing_kinds: ['AFTER'] },
    });
  });

  test('no configuration is refused and goes to a person, never allowed by default (OD-W5-08)', () => {
    expect(codeOf(() => complete([evidence('BEFORE'), evidence('AFTER')], null))).toEqual({
      code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
      details: { ops_review: true },
    });
  });
});

describe('invariant 6: installed parts and the final outcome are append and history friendly', () => {
  const p1 = part(1);
  const p2 = part(2, p1.id);
  const partInput = (supersedes: string | null) => ({
    actor: TECH,
    description: 'Valve',
    quantity: 1,
    installedAt: T1,
    supersedesInstalledPartId: supersedes,
    scope: confirmedScope(),
    parts: [p1, p2],
    tasks: [],
  });

  test('a correction supersedes the latest row; a row already superseded or unknown is refused', () => {
    expect(
      prepareInstalledPart(workOrder('IN_PROGRESS'), partInput(p2.id)).input
        .supersedesInstalledPartId,
    ).toBe(p2.id);
    expect(
      codeOf(() => prepareInstalledPart(workOrder('IN_PROGRESS'), partInput(p1.id))).details,
    ).toEqual({
      precondition: 'ROW_ALREADY_SUPERSEDED',
    });
    expect(
      codeOf(() => prepareInstalledPart(workOrder('IN_PROGRESS'), partInput(V3))).details,
    ).toEqual({
      precondition: 'SUPERSEDED_ROW_UNKNOWN',
    });
  });

  test('the outcome is corrected the same way and only after completion', () => {
    const o1 = outcome(10);
    const input = (supersedes: string | null) => ({
      outcomeCode: 'RESOLVED',
      recordedByActorId: TECH_ID,
      recordedAt: T1,
      supersedesOutcomeId: supersedes,
      outcomes: [o1, outcome(11, o1.id)],
    });
    expect(codeOf(() => prepareServiceOutcome(workOrder('CLOSED'), input(o1.id))).details).toEqual({
      precondition: 'ROW_ALREADY_SUPERSEDED',
    });
    expect(
      prepareServiceOutcome(workOrder('CLOSED'), input(outcome(11, o1.id).id)).expectedVersion,
    ).toBe(7);
    expect(codeOf(() => prepareServiceOutcome(workOrder('IN_PROGRESS'), input(null))).code).toBe(
      'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
    );
  });

  test('findings follow the same linear history', () => {
    const f1 = finding(20);
    expect(
      codeOf(() =>
        prepareFinding(workOrder('IN_PROGRESS'), {
          actor: TECH,
          description: 'x',
          observedAt: T1,
          supersedesFindingId: f1.id,
          findings: [f1, finding(21, f1.id)],
        }),
      ).details,
    ).toEqual({ precondition: 'ROW_ALREADY_SUPERSEDED' });
  });
});

describe('OD-W5-06 and decision D-6: one pending change per work order, one open work order per request', () => {
  test('a second change while one is pending is refused', () => {
    const scope = history(
      [version(V1, 1, null), version(V2, 2, V1), version(V3, 3, V1)],
      [confirmation(V1)],
      [change('PENDING', V1, V2)],
    );
    expect(
      codeOf(() =>
        requestScopeChange(workOrder('IN_PROGRESS'), {
          actor: TECH,
          proposedScopeVersionId: V3,
          scope,
          requestedAt: T1,
        }),
      ).code,
    ).toBe('SERVICE_SCOPE_CHANGE_PENDING');
  });

  test('a work order is refused while the request has one that is not CLOSED or CANCELLED', () => {
    const input = {
      serviceRequestId: REQUEST_ID,
      assignmentId: ASSIGNMENT_ID,
      technicianId: TECH_ID,
    };
    expect(prepareWorkOrder(input, [])).toEqual(input);
    expect(prepareWorkOrder(input, [workOrder('CLOSED'), workOrder('CANCELLED')])).toEqual(input);
    for (const state of ['CREATED', 'COMPLETED', 'CUSTOMER_REJECTED'] as const) {
      expect(codeOf(() => prepareWorkOrder(input, [workOrder(state)])).code).toBe(
        'SERVICE_OPEN_WORK_ORDER_EXISTS',
      );
    }
  });
});
