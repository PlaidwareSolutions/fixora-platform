import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import { WORK_ORDER_STATES, type WorkOrderState } from '../value-objects/vocabulary.js';
import {
  customerConcernOptions,
  evidenceWriteOptions,
  findingWriteOptions,
  installedPartWriteOptions,
  prepareCustomerConcern,
  prepareCustomerSignoff,
  prepareEvidence,
  prepareFinding,
  prepareInstalledPart,
  prepareRejectionPathChoice,
  prepareScopeVersion,
  prepareServiceOutcome,
  prepareWorkTask,
  rejectionPathAwaitingConfirmation,
  scopeChangeOptions,
  scopeCommandOptions,
  scopeDecisionOptions,
  workTaskWriteOptions,
} from './child-writes.js';
import {
  CHANGE_ID,
  T0,
  HOMEOWNER_ID,
  OTHER_TECH,
  OTHER_WORK_ORDER_ID,
  STAFF,
  STAFF_ID,
  T1,
  T2,
  TECH,
  TECH_ID,
  V1,
  V2,
  V3,
  V4,
  WORK_ORDER_ID,
  change,
  codeOf,
  completion,
  confirmation,
  confirmedScope,
  draftScope,
  finding,
  history,
  part,
  signoff,
  task,
  version,
  withChange,
  workOrder,
} from './fixtures.test-support.js';
import { type ScopePrice, scopePrice, wouldBeScopePrice } from '../value-objects/price.js';
import type { RejectionPathChoice } from '../aggregates/model.js';
import { type ScopeHistory, authorisedScopeVersion, latestScopeVersion } from './scope.js';
import {
  approveScopeChange,
  confirmScope,
  rejectScopeChange,
  requestScopeChange,
  startWork,
} from './work-order-operations.js';
import { CHILD_WRITE_STATES, type ChildRecord } from './transitions.js';

/**
 * Decision D-12: every child record against every work-order state, through the real rule, with
 * context that satisfies every other check: allowed exactly in its row of `CHILD_WRITE_STATES`.
 */

const scopeFor = (state: WorkOrderState) =>
  state === 'TECH_REVIEW' ? draftScope() : confirmedScope();

const drivers: Record<ChildRecord, (state: WorkOrderState) => unknown> = {
  finding: (s) =>
    prepareFinding(workOrder(s), { actor: TECH, description: 'x', observedAt: T1, findings: [] }),
  scopeVersion: (s) =>
    prepareScopeVersion(workOrder(s), {
      actor: TECH,
      basedOnScopeVersionId: V1,
      workDescription: 'x',
      price: wouldBeScopePrice(),
      scope: scopeFor(s),
    }),
  workTask: (s) =>
    prepareWorkTask(workOrder(s), {
      actor: TECH,
      scopeVersionId: V1,
      description: 'x',
      completedAt: T1,
      scope: confirmedScope(),
    }),
  installedPart: (s) =>
    prepareInstalledPart(workOrder(s), {
      actor: TECH,
      description: 'x',
      quantity: 1,
      installedAt: T1,
      scope: confirmedScope(),
      parts: [],
      tasks: [],
    }),
  serviceOutcome: (s) =>
    prepareServiceOutcome(workOrder(s), {
      outcomeCode: 'RESOLVED',
      recordedByActorId: STAFF_ID,
      recordedAt: T2,
      outcomes: [],
    }),
  customerSignoff: (s) =>
    prepareCustomerSignoff(workOrder(s), {
      completion: completion(),
      existing: undefined,
      signedOffByUserId: HOMEOWNER_ID,
      signedOffAt: T2,
    }),
  customerConcern: (s) =>
    prepareCustomerConcern(workOrder(s), {
      reportedByUserId: HOMEOWNER_ID,
      statement: 'The drain still leaks.',
      reportedAt: T2,
    }),
  rejectionPathChoice: (s) =>
    prepareRejectionPathChoice(workOrder(s), {
      actor: TECH,
      choice: 'RESUME',
      chosenAt: T2,
      scope: withChange('REJECTED'),
      existing: undefined,
    }),
  evidence: (s) =>
    prepareEvidence(workOrder(s), {
      evidenceKind: 'BEFORE',
      bucket: 'fixora-test',
      objectKey: `work-orders/${WORK_ORDER_ID}/before/a.jpg`,
      contentType: 'image/jpeg',
      sizeBytes: 10,
      actor: TECH,
    }),
};

describe('each child record is written only in its listed states', () => {
  test.each(Object.keys(drivers) as ChildRecord[])('%s', (recordKind) => {
    const allowed: readonly string[] = CHILD_WRITE_STATES[recordKind];
    let accepted = 0;
    for (const state of WORK_ORDER_STATES) {
      if (allowed.includes(state)) {
        drivers[recordKind](state);
        accepted += 1;
      } else {
        expect(
          codeOf(() => drivers[recordKind](state)),
          `${recordKind} in ${state}`,
        ).toEqual({
          code: 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE',
          details: { record: recordKind, state },
        });
      }
    }
    expect(accepted).toBe(allowed.length);
  });

  test('the table is as planned (D-12)', () => {
    expect(CHILD_WRITE_STATES).toEqual({
      finding: ['TECH_REVIEW', 'ARRIVED', 'IN_PROGRESS'],
      scopeVersion: ['TECH_REVIEW', 'IN_PROGRESS'],
      workTask: ['IN_PROGRESS'],
      installedPart: ['IN_PROGRESS'],
      serviceOutcome: ['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED'],
      customerSignoff: ['CUSTOMER_REVIEW'],
      customerConcern: ['COMPLETED', 'CUSTOMER_REVIEW'],
      rejectionPathChoice: ['CUSTOMER_REJECTED'],
      evidence: [
        'ARRIVED',
        'IN_PROGRESS',
        'SCOPE_CHANGE_PENDING',
        'CUSTOMER_APPROVED',
        'CUSTOMER_REJECTED',
      ],
    });
  });

  test('FIX-HO-014 H-8: customerConcernOptions offers the statement in exactly the states prepareCustomerConcern accepts', () => {
    for (const state of WORK_ORDER_STATES) {
      const accepted = (() => {
        try {
          drivers.customerConcern(state);
          return true;
        } catch {
          return false;
        }
      })();
      expect(customerConcernOptions(workOrder(state)).canReport, state).toBe(accepted);
    }
    expect(WORK_ORDER_STATES.filter((s) => customerConcernOptions(workOrder(s)).canReport)).toEqual(
      ['COMPLETED', 'CUSTOMER_REVIEW'],
    );
  });

  test('every prepared write carries the version read as its expected version', () => {
    const prepared = prepareFinding(workOrder('TECH_REVIEW', { version: 12 }), {
      actor: TECH,
      description: 'x',
      observedAt: T1,
      findings: [],
    });
    expect(prepared.expectedVersion).toBe(12);
  });
});

describe('the sign-off (OD-W5-09)', () => {
  const base = {
    completion: completion(),
    existing: undefined,
    signedOffByUserId: HOMEOWNER_ID,
    signedOffAt: T2,
  };

  test('a person may record it at the homeowner instruction, never as the signer', () => {
    expect(
      prepareCustomerSignoff(workOrder('CUSTOMER_REVIEW'), { ...base, recordedByUserId: STAFF_ID })
        .input.recordedByUserId,
    ).toBe(STAFF_ID);
    expect(
      codeOf(() =>
        prepareCustomerSignoff(workOrder('CUSTOMER_REVIEW'), {
          ...base,
          recordedByUserId: HOMEOWNER_ID,
        }),
      ).details,
    ).toEqual({ precondition: 'RECORDER_IS_SIGNER' });
  });

  test('it needs the technician completion and is recorded once', () => {
    expect(
      codeOf(() =>
        prepareCustomerSignoff(workOrder('CUSTOMER_REVIEW'), { ...base, completion: undefined }),
      ).details,
    ).toEqual({ precondition: 'NO_TECHNICIAN_COMPLETION' });
    expect(
      codeOf(() =>
        prepareCustomerSignoff(workOrder('CUSTOMER_REVIEW'), { ...base, existing: signoff() }),
      ).code,
    ).toBe('SERVICE_WRITE_CONFLICT');
  });
});

describe('parts name a task of the same work order', () => {
  test("an unknown task is the caller's error; a known one is kept", () => {
    const t = task(1);
    const input = {
      actor: TECH,
      description: 'x',
      quantity: 1,
      installedAt: T1,
      scope: confirmedScope(),
      parts: [],
      tasks: [t],
    };
    expect(
      prepareInstalledPart(workOrder('IN_PROGRESS'), { ...input, workTaskId: t.id }).input
        .workTaskId,
    ).toBe(t.id);
    expect(() =>
      prepareInstalledPart(workOrder('IN_PROGRESS'), { ...input, workTaskId: V1 }),
    ).toThrow(TypeError);
    expect(() =>
      prepareInstalledPart(workOrder('IN_PROGRESS'), {
        ...input,
        tasks: [{ ...t, workOrderId: OTHER_WORK_ORDER_ID }],
      }),
    ).toThrow(TypeError);
  });
});

describe('evidence is attached by the work order own technician (D-9, review m2)', () => {
  const input = {
    evidenceKind: 'BEFORE' as const,
    bucket: 'fixora-test',
    objectKey: `work-orders/${WORK_ORDER_ID}/before/a.jpg`,
    contentType: 'image/jpeg',
    sizeBytes: 10,
  };

  test('the uploader is the technician; any other actor is refused', () => {
    expect(prepareEvidence(workOrder('IN_PROGRESS'), { ...input, actor: TECH }).uploadedBy).toBe(
      TECH_ID,
    );
    for (const actor of [OTHER_TECH, STAFF]) {
      expect(
        codeOf(() => prepareEvidence(workOrder('IN_PROGRESS'), { ...input, actor })).code,
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    }
  });

  test('a caller-supplied uploadedBy is not carried through', () => {
    const prepared = prepareEvidence(workOrder('IN_PROGRESS'), {
      ...input,
      actor: TECH,
      ...({ uploadedBy: STAFF_ID } as object),
    });
    expect(prepared.uploadedBy).toBe(TECH_ID);
  });
});

describe('a wrong actor learns nothing about the state (review m5b)', () => {
  test('the actor is checked before the state gate', () => {
    expect(
      codeOf(() =>
        prepareFinding(workOrder('CLOSED'), {
          actor: OTHER_TECH,
          description: 'x',
          observedAt: T1,
          findings: [],
        }),
      ).code,
    ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
  });
});

describe('a part under a task is under the current authorised scope (invariant 3, review m3)', () => {
  const base = {
    actor: TECH,
    description: 'x',
    quantity: 1,
    installedAt: T1,
    parts: [],
    scope: withChange('APPROVED'),
  };

  test('a task under the approved version is accepted; one under the superseded version is refused', () => {
    const current = task(1, V2);
    const older = task(2, V1);
    expect(
      prepareInstalledPart(workOrder('IN_PROGRESS'), {
        ...base,
        tasks: [current, older],
        workTaskId: current.id,
      }).input.workTaskId,
    ).toBe(current.id);
    expect(
      codeOf(() =>
        prepareInstalledPart(workOrder('IN_PROGRESS'), {
          ...base,
          tasks: [current, older],
          workTaskId: older.id,
        }),
      ).code,
    ).toBe('SERVICE_SCOPE_APPROVAL_REQUIRED');
  });

  test('a part with no task is accepted while work is in progress', () => {
    expect(
      prepareInstalledPart(workOrder('IN_PROGRESS'), { ...base, tasks: [] }).input.workTaskId,
    ).toBe(null);
  });
});

describe('the path after a rejection (OD-W5-06; review M3)', () => {
  const choose = (overrides: Record<string, unknown> = {}) =>
    prepareRejectionPathChoice(workOrder('CUSTOMER_REJECTED'), {
      actor: TECH,
      choice: 'CANCEL',
      chosenAt: T2,
      scope: withChange('REJECTED'),
      existing: undefined,
      ...overrides,
    } as never);

  test("the work order's own technician records it, for the rejected change, under the version read", () => {
    expect(choose()).toEqual({
      expectedVersion: 7,
      input: {
        scopeChangeId: CHANGE_ID,
        choice: 'CANCEL',
        chosenByTechnicianId: TECH_ID,
        chosenAt: T2,
      },
    });
  });

  test('a person, another technician, an unknown choice, no rejected change or a second choice are refused', () => {
    expect(codeOf(() => choose({ actor: STAFF })).code).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    expect(codeOf(() => choose({ actor: OTHER_TECH })).code).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    expect(() => choose({ choice: 'MAYBE' })).toThrow(TypeError);
    expect(codeOf(() => choose({ scope: withChange('APPROVED') }))).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'SCOPE_CHANGE_NOT_PENDING' },
    });
    const existing = {
      id: V3,
      workOrderId: WORK_ORDER_ID,
      scopeChangeId: CHANGE_ID,
      choice: 'RESUME',
      chosenByTechnicianId: TECH_ID,
      chosenAt: T1,
      confirmedByUserId: null,
      confirmedAt: null,
      createdAt: T1,
    };
    expect(codeOf(() => choose({ existing })).code).toBe('SERVICE_WRITE_CONFLICT');
  });
});

describe('FIX-TECH-007 D-3: the read states what RecordTechnicianFinding accepts, by its own rules', () => {
  test('canRecord is exactly the states in which prepareFinding accepts a finding', () => {
    for (const state of WORK_ORDER_STATES) {
      let accepted = true;
      try {
        prepareFinding(workOrder(state), {
          actor: TECH,
          description: 'x',
          observedAt: T1,
          findings: [],
        });
      } catch {
        accepted = false;
      }
      expect(findingWriteOptions(workOrder(state), []).canRecord, state).toBe(accepted);
    }
    expect(
      WORK_ORDER_STATES.filter((s) => findingWriteOptions(workOrder(s), []).canRecord),
    ).toEqual([...CHILD_WRITE_STATES.finding]);
  });

  test('a finding is correctable exactly when prepareFinding would accept it as the one corrected', () => {
    const f1 = finding(30);
    const f2 = finding(31, f1.id);
    const f3 = finding(32);
    const rows = [f1, f2, f3];
    const options = findingWriteOptions(workOrder('IN_PROGRESS'), rows);
    for (const row of rows) {
      let accepted = true;
      try {
        prepareFinding(workOrder('IN_PROGRESS'), {
          actor: TECH,
          description: 'x',
          observedAt: T1,
          supersedesFindingId: row.id,
          findings: rows,
        });
      } catch {
        accepted = false;
      }
      expect(options.correctableIds.includes(row.id), row.id).toBe(accepted);
    }
    expect(options.correctableIds).toEqual([f2.id, f3.id]);
  });

  test('nothing is correctable when no finding may be recorded', () => {
    const options = findingWriteOptions(workOrder('COMPLETED'), [finding(40)]);
    expect(options).toEqual({ canRecord: false, correctableIds: [] });
  });

  test('rows of another work order are a programming error, not an answer', () => {
    expect(() =>
      findingWriteOptions(workOrder('IN_PROGRESS'), [
        { ...finding(41), workOrderId: OTHER_WORK_ORDER_ID },
      ]),
    ).toThrow(TypeError);
  });
});

describe('FIX-TECH-008 D-3: the read states what ConfirmScope and StartWork accept, by their own steps', () => {
  /** The command's own steps, run here exactly as `confirmScopeCommand` runs them. */
  const confirmAccepted = (
    state: WorkOrderState,
    scope: ScopeHistory,
    price: ScopePrice | null,
  ): boolean => {
    try {
      const latest = latestScopeVersion(scope.versions);
      prepareScopeVersion(workOrder(state), {
        actor: TECH,
        basedOnScopeVersionId: latest?.id ?? null,
        workDescription: 'x',
        price,
        scope,
      });
      const appended = version(V3, (latest?.versionNumber ?? 0) + 1, latest?.id ?? null);
      confirmScope(workOrder(state), {
        actor: TECH,
        scopeVersionId: V3,
        scope: { ...scope, versions: [...scope.versions, appended] },
        confirmedAt: T1,
      });
      return true;
    } catch {
      return false;
    }
  };
  const priced = (() => {
    const outcome = scopePrice(
      [{ kind: 'LABOR', amount: money(12550n, 'USD') }],
      money(12550n, 'USD'),
    );
    if (!outcome.ok) throw new Error('fixture');
    return outcome.price;
  })();
  const empty = history([]);

  test('FIX-TECH-021 D-4: canConfirmWithPrice is exactly the states in which the command steps accept a priced scope', () => {
    for (const scope of [empty, confirmedScope(), withChange('PENDING'), withChange('APPROVED')]) {
      for (const state of WORK_ORDER_STATES) {
        expect(scopeCommandOptions(workOrder(state), scope).canConfirmWithPrice, state).toBe(
          confirmAccepted(state, scope, priced),
        );
      }
    }
    // on a work order with no version yet: only the technician's review accepts a confirmation
    expect(
      WORK_ORDER_STATES.filter((s) => scopeCommandOptions(workOrder(s), empty).canConfirmWithPrice),
    ).toEqual(['TECH_REVIEW']);
  });

  test('FIX-TECH-021 D-1: canConfirm (no price) is false in every state and history, as the command steps answer', () => {
    for (const scope of [empty, confirmedScope(), withChange('PENDING'), withChange('APPROVED')]) {
      for (const state of WORK_ORDER_STATES) {
        expect(confirmAccepted(state, scope, null), state).toBe(false);
        expect(scopeCommandOptions(workOrder(state), scope).canConfirm, state).toBe(false);
      }
    }
  });

  test('canStart is exactly the states in which startWork accepts', () => {
    for (const state of WORK_ORDER_STATES) {
      let accepted = true;
      try {
        startWork(workOrder(state), { actor: TECH });
      } catch {
        accepted = false;
      }
      expect(scopeCommandOptions(workOrder(state), confirmedScope()).canStart, state).toBe(
        accepted,
      );
    }
    expect(
      WORK_ORDER_STATES.filter((s) => scopeCommandOptions(workOrder(s), confirmedScope()).canStart),
    ).toEqual(['ARRIVED']);
    // no state before a confirmed scope may start work
    for (const state of ['CREATED', 'ACCEPTED', 'TECH_REVIEW'] as const) {
      expect(scopeCommandOptions(workOrder(state), empty).canStart, state).toBe(false);
    }
  });

  test('a priced history is offered a priced confirmation and never an unpriced one (PRICE_REQUIRED answers false)', () => {
    // not reachable through the commands today (a version exists only after the review ends), held
    // here so the read can never offer what the command refuses
    const pricedScope = history([version(V1, 1, null, { price: priced })], [confirmation(V1)]);
    expect(scopeCommandOptions(workOrder('TECH_REVIEW'), pricedScope).canConfirm).toBe(false);
    expect(scopeCommandOptions(workOrder('TECH_REVIEW'), pricedScope).canConfirmWithPrice).toBe(
      true,
    );
    expect(
      codeOf(() =>
        prepareScopeVersion(workOrder('TECH_REVIEW'), {
          actor: TECH,
          basedOnScopeVersionId: V1,
          workDescription: 'x',
          price: null,
          scope: pricedScope,
        }),
      ),
    ).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'PRICE_REQUIRED' },
    });
  });

  test('rows of another work order, or a malformed work order, are a defect, not an answer', () => {
    expect(() =>
      scopeCommandOptions(
        workOrder('TECH_REVIEW'),
        history([{ ...version(V1, 1, null), workOrderId: OTHER_WORK_ORDER_ID }]),
      ),
    ).toThrow(TypeError);
    expect(() =>
      scopeCommandOptions({ ...workOrder('TECH_REVIEW'), technicianId: 'x' }, empty),
    ).toThrow();
  });
});

describe('FIX-TECH-009 D-3: the read states what RequestScopeChange and RecordRejectionPathChoice accept, by their own steps', () => {
  /** The command's own steps, run here exactly as `requestScopeChangeCommand` runs them. */
  const requestAccepted = (
    state: WorkOrderState,
    scope: ScopeHistory,
    price: ScopePrice | null,
  ): boolean => {
    try {
      if (state === 'SCOPE_CHANGE_PENDING') return false;
      prepareScopeVersion(workOrder(state), {
        actor: TECH,
        basedOnScopeVersionId: authorisedScopeVersion(scope)?.id ?? null,
        workDescription: 'x',
        price,
        scope,
      });
      const latest = latestScopeVersion(scope.versions);
      const appended = version(
        V3,
        (latest?.versionNumber ?? 0) + 1,
        authorisedScopeVersion(scope)?.id ?? null,
      );
      requestScopeChange(workOrder(state), {
        actor: TECH,
        proposedScopeVersionId: V3,
        scope: { ...scope, versions: [...scope.versions, appended] },
        requestedAt: T1,
      });
      return true;
    } catch {
      return false;
    }
  };
  const recordAccepted = (
    state: WorkOrderState,
    scope: ScopeHistory,
    existing: RejectionPathChoice | undefined,
  ): boolean => {
    try {
      prepareRejectionPathChoice(workOrder(state), {
        actor: TECH,
        choice: 'CANCEL',
        chosenAt: T2,
        scope,
        existing,
      });
      return true;
    } catch {
      return false;
    }
  };
  const recorded: RejectionPathChoice = Object.freeze({
    id: '00000000-0000-4000-8000-000000000601',
    workOrderId: WORK_ORDER_ID,
    scopeChangeId: CHANGE_ID,
    choice: 'RESUME',
    chosenByTechnicianId: TECH_ID,
    chosenAt: T2,
    confirmedByUserId: null,
    confirmedAt: null,
    createdAt: T2,
  });
  const priced = (() => {
    const outcome = scopePrice(
      [{ kind: 'LABOR', amount: money(12550n, 'USD') }],
      money(12550n, 'USD'),
    );
    if (!outcome.ok) throw new Error('fixture');
    return outcome.price;
  })();
  const empty = history([]);
  const histories = [
    empty,
    draftScope(),
    confirmedScope(),
    withChange('PENDING'),
    withChange('APPROVED'),
    withChange('REJECTED'),
  ];

  test('FIX-TECH-021 D-4: canRequestChangeWithPrice is exactly the states and histories in which the command steps accept a priced change', () => {
    for (const scope of histories) {
      for (const state of WORK_ORDER_STATES) {
        expect(
          scopeChangeOptions(workOrder(state), scope, undefined).canRequestChangeWithPrice,
          `${state} ${String(scope.changes[0]?.status)}`,
        ).toBe(requestAccepted(state, scope, priced));
      }
    }
    // only work in progress, on an authorised scope, with no change pending
    expect(
      WORK_ORDER_STATES.filter(
        (s) =>
          scopeChangeOptions(workOrder(s), confirmedScope(), undefined).canRequestChangeWithPrice,
      ),
    ).toEqual(['IN_PROGRESS']);
    expect(
      scopeChangeOptions(workOrder('IN_PROGRESS'), empty, undefined).canRequestChangeWithPrice,
    ).toBe(false);
  });

  test('FIX-TECH-021 D-1: canRequestChange (no price) is false in every state and history, as the command steps answer', () => {
    for (const scope of histories) {
      for (const state of WORK_ORDER_STATES) {
        expect(requestAccepted(state, scope, null), state).toBe(false);
        expect(scopeChangeOptions(workOrder(state), scope, undefined).canRequestChange).toBe(false);
      }
    }
  });

  test('OD-W5-06: one pending change per work order: a pending change is never offered a second', () => {
    // the pending history in the state the command would meet it (and, defensively, in progress)
    for (const state of ['SCOPE_CHANGE_PENDING', 'IN_PROGRESS'] as const) {
      expect(
        scopeChangeOptions(workOrder(state), withChange('PENDING'), undefined)
          .canRequestChangeWithPrice,
        state,
      ).toBe(false);
    }
    expect(
      codeOf(() =>
        requestScopeChange(workOrder('IN_PROGRESS'), {
          actor: TECH,
          proposedScopeVersionId: V3,
          scope: {
            ...withChange('PENDING'),
            versions: [...withChange('PENDING').versions, version(V3, 3, V1)],
          },
          requestedAt: T1,
        }),
      ).code,
    ).toBe('SERVICE_SCOPE_CHANGE_PENDING');
  });

  test('a priced history is offered a priced change and never an unpriced one (PRICE_REQUIRED answers false)', () => {
    const pricedScope = history([version(V1, 1, null, { price: priced })], [confirmation(V1)]);
    const options = scopeChangeOptions(workOrder('IN_PROGRESS'), pricedScope, undefined);
    expect(options.canRequestChange).toBe(false);
    expect(options.canRequestChangeWithPrice).toBe(true);
    expect(
      codeOf(() =>
        prepareScopeVersion(workOrder('IN_PROGRESS'), {
          actor: TECH,
          basedOnScopeVersionId: V1,
          workDescription: 'x',
          price: null,
          scope: pricedScope,
        }),
      ),
    ).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'PRICE_REQUIRED' },
    });
  });

  test('canRecordRejectionPath is exactly what prepareRejectionPathChoice accepts, once per rejection', () => {
    for (const scope of histories) {
      for (const existing of [undefined, recorded]) {
        for (const state of WORK_ORDER_STATES) {
          expect(
            scopeChangeOptions(workOrder(state), scope, existing).canRecordRejectionPath,
            `${state} ${String(scope.changes[0]?.status)} ${existing === undefined ? 'none' : 'recorded'}`,
          ).toBe(recordAccepted(state, scope, existing));
        }
      }
    }
    expect(
      WORK_ORDER_STATES.filter(
        (s) =>
          scopeChangeOptions(workOrder(s), withChange('REJECTED'), undefined)
            .canRecordRejectionPath,
      ),
    ).toEqual(['CUSTOMER_REJECTED']);
    expect(
      scopeChangeOptions(workOrder('CUSTOMER_REJECTED'), withChange('REJECTED'), recorded)
        .canRecordRejectionPath,
    ).toBe(false);
  });

  test('rows of another work order, or a malformed work order, are a defect, not an answer', () => {
    expect(() =>
      scopeChangeOptions(
        workOrder('IN_PROGRESS'),
        history([{ ...version(V1, 1, null), workOrderId: OTHER_WORK_ORDER_ID }]),
        undefined,
      ),
    ).toThrow(TypeError);
    expect(() =>
      scopeChangeOptions(workOrder('CUSTOMER_REJECTED'), withChange('REJECTED'), {
        ...recorded,
        workOrderId: OTHER_WORK_ORDER_ID,
      }),
    ).toThrow(TypeError);
    expect(() =>
      scopeChangeOptions({ ...workOrder('IN_PROGRESS'), technicianId: 'x' }, empty, undefined),
    ).toThrow();
  });
});

describe('FIX-TECH-011 D-3: the parts read states what RecordInstalledPart accepts, by its own rule', () => {
  /** `prepareInstalledPart` run here as the command runs it for a task-less part from the screen. */
  const accepted = (
    state: WorkOrderState,
    parts: readonly ReturnType<typeof part>[],
    scope: ScopeHistory,
    supersedes: string | null,
  ): boolean => {
    try {
      prepareInstalledPart(workOrder(state), {
        actor: TECH,
        description: 'x',
        quantity: 1,
        installedAt: T1,
        workTaskId: null,
        supersedesInstalledPartId: supersedes,
        parts,
        tasks: [task(70)],
        scope,
      });
      return true;
    } catch {
      return false;
    }
  };
  const p1 = part(60);
  const p2 = part(61, p1.id);
  const p3 = part(62);
  const histories = [[], [p1], [p1, p2], [p1, p2, p3]] as const;
  const scopes = [
    draftScope(),
    confirmedScope(),
    withChange('PENDING'),
    withChange('APPROVED'),
    withChange('REJECTED'),
  ];

  test('the state cross-product: every state, part history and scope answers without a defect, exactly as the command would', () => {
    for (const state of WORK_ORDER_STATES) {
      for (const parts of histories) {
        for (const scope of scopes) {
          const options = installedPartWriteOptions(workOrder(state), parts, [task(70)], scope);
          expect(options.canRecord, state).toBe(accepted(state, parts, scope, null));
          const correctable = options.canRecord
            ? parts.filter((p) => accepted(state, parts, scope, p.id)).map((p) => p.id)
            : [];
          expect(options.correctableIds, state).toEqual(correctable);
        }
      }
    }
    expect(
      WORK_ORDER_STATES.filter(
        (s) => installedPartWriteOptions(workOrder(s), [], [], confirmedScope()).canRecord,
      ),
    ).toEqual([...CHILD_WRITE_STATES.installedPart]);
  });

  test('invariant 6: a part is correctable exactly once; the corrected one is not offered again', () => {
    const options = installedPartWriteOptions(
      workOrder('IN_PROGRESS'),
      [p1, p2, p3],
      [],
      confirmedScope(),
    );
    expect(options).toEqual({ canRecord: true, correctableIds: [p2.id, p3.id] });
  });

  test('nothing is correctable when no part may be recorded', () => {
    expect(installedPartWriteOptions(workOrder('COMPLETED'), [p1], [], confirmedScope())).toEqual({
      canRecord: false,
      correctableIds: [],
    });
  });

  test('a defect propagates: rows of another work order, a malformed work order', () => {
    expect(() =>
      installedPartWriteOptions(
        workOrder('IN_PROGRESS'),
        [{ ...p1, workOrderId: OTHER_WORK_ORDER_ID }],
        [],
        confirmedScope(),
      ),
    ).toThrow(TypeError);
    // a malformed work order is a programming error, never a false
    expect(() =>
      installedPartWriteOptions(
        { ...workOrder('IN_PROGRESS'), technicianId: 'x' },
        [],
        [],
        confirmedScope(),
      ),
    ).toThrow();
  });
});

describe('FIX-TECH-022 D-3: the task read states what RecordWorkTask accepts, by its own rule', () => {
  /** `prepareWorkTask` run here as the command runs it, under the given version id (the oracle). */
  const accepted = (state: WorkOrderState, scope: ScopeHistory, versionId: string): boolean => {
    try {
      prepareWorkTask(workOrder(state), {
        actor: TECH,
        scopeVersionId: versionId,
        description: 'x',
        completedAt: T1,
        scope,
      });
      return true;
    } catch {
      return false;
    }
  };
  const scopes = [
    draftScope(),
    confirmedScope(),
    withChange('PENDING'),
    withChange('APPROVED'),
    withChange('REJECTED'),
  ];
  const candidates = [V1, V2, V3];

  test('the state cross-product: every state and scope answers without a defect, exactly as the command would', () => {
    for (const state of WORK_ORDER_STATES) {
      for (const scope of scopes) {
        const options = workTaskWriteOptions(workOrder(state), scope);
        // the command accepts some version id exactly when the read offers a task
        const acceptedIds = candidates.filter((id) => accepted(state, scope, id));
        expect(options.canRecord, state).toBe(acceptedIds.length > 0);
        // and the version the read names is the one the command accepts, null when none
        expect(options.scopeVersionId, state).toBe(options.canRecord ? acceptedIds[0] : null);
        expect(acceptedIds.length, state).toBeLessThanOrEqual(1);
      }
    }
    expect(
      WORK_ORDER_STATES.filter(
        (s) => workTaskWriteOptions(workOrder(s), confirmedScope()).canRecord,
      ),
    ).toEqual([...CHILD_WRITE_STATES.workTask]);
  });

  test('invariant 3: the version is the current customer-approved one (an approved change moves it)', () => {
    expect(workTaskWriteOptions(workOrder('IN_PROGRESS'), confirmedScope())).toEqual({
      canRecord: true,
      scopeVersionId: V1,
    });
    expect(workTaskWriteOptions(workOrder('IN_PROGRESS'), withChange('APPROVED'))).toEqual({
      canRecord: true,
      scopeVersionId: V2,
    });
    expect(workTaskWriteOptions(workOrder('IN_PROGRESS'), withChange('REJECTED'))).toEqual({
      canRecord: true,
      scopeVersionId: V1,
    });
  });

  test('no task and no version while nothing is approved, or outside IN_PROGRESS', () => {
    expect(workTaskWriteOptions(workOrder('IN_PROGRESS'), draftScope())).toEqual({
      canRecord: false,
      scopeVersionId: null,
    });
    expect(workTaskWriteOptions(workOrder('COMPLETED'), confirmedScope())).toEqual({
      canRecord: false,
      scopeVersionId: null,
    });
  });

  test('a defect propagates: a scope of another work order, a malformed work order', () => {
    expect(() =>
      workTaskWriteOptions(
        workOrder('IN_PROGRESS'),
        history([{ ...version(V1, 1, null), workOrderId: OTHER_WORK_ORDER_ID }]),
      ),
    ).toThrow();
    expect(() =>
      workTaskWriteOptions({ ...workOrder('IN_PROGRESS'), technicianId: 'x' }, confirmedScope()),
    ).toThrow();
  });
});

describe('FIX-TECH-010 D-3: the evidence read states what the evidence commands accept, by their own rule', () => {
  /** What `prepareEvidence` itself answers for the work order's own technician (the oracle). */
  const accepted = (state: WorkOrderState): boolean => {
    try {
      drivers.evidence(state);
      return true;
    } catch {
      return false;
    }
  };

  test('the state cross-product: every state answers without a defect, exactly as prepareEvidence would', () => {
    for (const state of WORK_ORDER_STATES) {
      expect(evidenceWriteOptions(workOrder(state)), state).toEqual({ canAdd: accepted(state) });
    }
    expect(WORK_ORDER_STATES.filter((s) => evidenceWriteOptions(workOrder(s)).canAdd)).toEqual([
      ...CHILD_WRITE_STATES.evidence,
    ]);
  });

  test('a defect propagates: a malformed work order is a programming error, never a false', () => {
    expect(() =>
      evidenceWriteOptions({ ...workOrder('IN_PROGRESS'), technicianId: 'x' }),
    ).toThrow();
    expect(() => evidenceWriteOptions({ ...workOrder('IN_PROGRESS'), id: 'x' })).toThrow();
  });
});

describe('G-TECH-009-1: the recorded path awaiting a person, the rule ConfirmRejectionPath and the staff list share', () => {
  const recorded = (overrides: Partial<RejectionPathChoice> = {}): RejectionPathChoice =>
    Object.freeze({
      id: V3,
      workOrderId: WORK_ORDER_ID,
      scopeChangeId: CHANGE_ID,
      choice: 'RESUME',
      chosenByTechnicianId: TECH_ID,
      chosenAt: T2,
      confirmedByUserId: null,
      confirmedAt: null,
      createdAt: T2,
      ...overrides,
    });
  const awaiting = (
    state: WorkOrderState,
    scope: ScopeHistory,
    choice: RejectionPathChoice | undefined,
  ) => rejectionPathAwaitingConfirmation(workOrder(state), scope, choice);

  test('a recorded, unconfirmed choice for the latest change, a rejection, of a CUSTOMER_REJECTED work order awaits (either path)', () => {
    for (const path of ['RESUME', 'CANCEL'] as const) {
      const choice = recorded({ choice: path });
      expect(awaiting('CUSTOMER_REJECTED', withChange('REJECTED'), choice)).toBe(choice);
    }
  });

  test('in every other state nothing awaits', () => {
    for (const state of WORK_ORDER_STATES.filter((s) => s !== 'CUSTOMER_REJECTED')) {
      expect(awaiting(state, withChange('REJECTED'), recorded()), state).toBeUndefined();
    }
  });

  test('no choice, a confirmed choice, a choice for another change or of another work order: nothing awaits', () => {
    const scope = withChange('REJECTED');
    expect(awaiting('CUSTOMER_REJECTED', scope, undefined)).toBeUndefined();
    expect(
      awaiting(
        'CUSTOMER_REJECTED',
        scope,
        recorded({ confirmedAt: T2, confirmedByUserId: STAFF_ID }),
      ),
    ).toBeUndefined();
    expect(awaiting('CUSTOMER_REJECTED', scope, recorded({ scopeChangeId: V4 }))).toBeUndefined();
    expect(
      awaiting('CUSTOMER_REJECTED', scope, recorded({ workOrderId: OTHER_WORK_ORDER_ID })),
    ).toBeUndefined();
  });

  test('a pending or approved change, a later approval after the rejection, or a history of another work order: nothing awaits', () => {
    expect(awaiting('CUSTOMER_REJECTED', withChange('PENDING'), recorded())).toBeUndefined();
    expect(awaiting('CUSTOMER_REJECTED', withChange('APPROVED'), recorded())).toBeUndefined();
    const later = history(
      [version(V1, 1, null), version(V2, 2, V1), version(V3, 3, V1)],
      [confirmation(V1)],
      [
        change('REJECTED', V1, V2),
        change('APPROVED', V1, V3, { id: V4, requestedAt: T1, decidedAt: T2 }),
      ],
    );
    expect(awaiting('CUSTOMER_REJECTED', later, recorded())).toBeUndefined();
    const foreign = history(
      [version(V1, 1, null), version(V2, 2, V1)],
      [confirmation(V1)],
      [change('REJECTED', V1, V2, { workOrderId: OTHER_WORK_ORDER_ID })],
    );
    expect(awaiting('CUSTOMER_REJECTED', foreign, recorded())).toBeUndefined();
  });
});

describe('FIX-HO-012 D-2: the approval status states what the two decision commands accept, by their own steps', () => {
  /** The pure command run as `decide` runs it, with the pending change's own version and proposal. */
  const accepted = (
    run: typeof approveScopeChange,
    state: WorkOrderState,
    scope: ScopeHistory,
  ): boolean => {
    const pending = scope.changes.find((c) => c.status === 'PENDING');
    if (pending === undefined) return false;
    try {
      run(workOrder(state), pending, {
        actor: { kind: 'PERSON', userId: HOMEOWNER_ID },
        expectedChangeVersion: pending.version,
        proposedScopeVersionId: pending.proposedScopeVersionId,
        scope,
        decidedAt: T1,
      });
      return true;
    } catch {
      return false;
    }
  };
  const histories = [
    history([]),
    draftScope(),
    confirmedScope(),
    withChange('PENDING'),
    withChange('APPROVED'),
    withChange('REJECTED'),
  ];

  test('both answers are exactly what the commands accept, over every state and history', () => {
    for (const scope of histories) {
      for (const state of WORK_ORDER_STATES) {
        const options = scopeDecisionOptions(workOrder(state), scope, T1);
        const label = `${state} ${String(scope.changes[0]?.status)}`;
        expect(options.canApprove, label).toBe(accepted(approveScopeChange, state, scope));
        expect(options.canReject, label).toBe(accepted(rejectScopeChange, state, scope));
      }
    }
    // only a pending change on a work order waiting for it
    expect(
      WORK_ORDER_STATES.filter(
        (s) => scopeDecisionOptions(workOrder(s), withChange('PENDING'), T1).canApprove,
      ),
    ).toEqual(['SCOPE_CHANGE_PENDING']);
    expect(
      WORK_ORDER_STATES.filter(
        (s) => scopeDecisionOptions(workOrder(s), withChange('PENDING'), T1).canReject,
      ),
    ).toEqual(['SCOPE_CHANGE_PENDING']);
  });

  test('a decided change, no change, a stale base and a decision before the request are never offered', () => {
    const waiting = workOrder('SCOPE_CHANGE_PENDING');
    for (const status of ['APPROVED', 'REJECTED'] as const) {
      expect(scopeDecisionOptions(waiting, withChange(status), T1)).toEqual({
        canApprove: false,
        canReject: false,
      });
    }
    expect(scopeDecisionOptions(waiting, confirmedScope(), T1)).toEqual({
      canApprove: false,
      canReject: false,
    });
    // invariant 4: a change no longer based on the current authorised version is stale
    const staleBase = history(
      [version(V1, 1, null), version(V2, 2, V1), version(V3, 3, V1)],
      [confirmation(V1)],
      [change('PENDING', V3, V2)],
    );
    expect(scopeDecisionOptions(waiting, staleBase, T1)).toEqual({
      canApprove: false,
      canReject: false,
    });
    expect(
      codeOf(() =>
        approveScopeChange(waiting, change('PENDING', V3, V2), {
          actor: { kind: 'PERSON', userId: HOMEOWNER_ID },
          expectedChangeVersion: 3,
          proposedScopeVersionId: V2,
          scope: staleBase,
          decidedAt: T1,
        }),
      ).code,
    ).toBe('SERVICE_SCOPE_VERSION_STALE');
    // the read's clock before the request (a skewed clock): the command would refuse it too
    expect(
      scopeDecisionOptions(waiting, withChange('PENDING'), new Date(T0.getTime() - 1)),
    ).toEqual({ canApprove: false, canReject: false });
    expect(scopeDecisionOptions(waiting, withChange('PENDING'), T1)).toEqual({
      canApprove: true,
      canReject: true,
    });
  });

  test('rows of another work order, or a malformed work order, are a defect, not an answer', () => {
    expect(() =>
      scopeDecisionOptions(
        workOrder('SCOPE_CHANGE_PENDING'),
        history([], [], [change('PENDING', V1, V2, { workOrderId: OTHER_WORK_ORDER_ID })]),
        T1,
      ),
    ).toThrow(TypeError);
    expect(() =>
      scopeDecisionOptions(
        { ...workOrder('SCOPE_CHANGE_PENDING'), id: 'x' },
        withChange('PENDING'),
        T1,
      ),
    ).toThrow();
  });
});
