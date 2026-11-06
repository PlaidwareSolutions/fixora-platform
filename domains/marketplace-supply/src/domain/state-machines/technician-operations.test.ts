import { describe, expect, test } from 'vitest';

import { TECHNICIAN_STATUSES } from '../value-objects/vocabulary.js';
import type { Technician } from '../aggregates/model.js';
import {
  eligibleInput,
  reviewer,
  satisfied,
  technician,
  CONTRACTOR,
  REVIEWER,
  USER,
} from './fixtures.test-support.js';
import type { StepGate } from './guards.js';
import {
  type TechnicianOperationResult,
  activateTechnician,
  approveTechnician,
  completeTraining,
  confirmDocuments,
  confirmIdentity,
  confirmPaymentReadiness,
  deactivateTechnician,
  passSandboxTest,
  rejectTechnician,
  startProfile,
  submitProfile,
  suspendTechnician,
} from './technician-operations.js';
import {
  TECHNICIAN_OPERATIONS,
  TECHNICIAN_TRANSITIONS,
  type TechnicianOperation,
  technicianTarget,
} from './transitions.js';

/** Every operation with inputs that satisfy every guard but the state check. */
const OPERATIONS: Readonly<
  Record<TechnicianOperation, (t: Technician) => TechnicianOperationResult>
> = {
  startProfile: (t) => startProfile(t, USER),
  submitProfile,
  confirmIdentity: (t) => confirmIdentity(t, satisfied),
  confirmDocuments: (t) => confirmDocuments(t, satisfied),
  confirmPaymentReadiness: (t) => confirmPaymentReadiness(t, satisfied),
  completeTraining: (t) => completeTraining(t, satisfied),
  passSandboxTest: (t) => passSandboxTest(t, satisfied),
  approveTechnician: (t) => approveTechnician(t, { decider: reviewer, gate: satisfied }),
  rejectTechnician: (t) => rejectTechnician(t, { decider: reviewer, reasonCode: 'FIXTURE_REASON' }),
  activateTechnician: (t) => activateTechnician(t, eligibleInput()),
  suspendTechnician: (t) => suspendTechnician(t, 'FIXTURE_REASON'),
  deactivateTechnician,
};

const GATED: readonly (readonly [
  string,
  (t: Technician, g: StepGate | null) => unknown,
  Technician,
])[] = [
  ['confirmIdentity', confirmIdentity, technician('IDENTITY_PENDING')],
  ['confirmDocuments', confirmDocuments, technician('DOCUMENTS_PENDING')],
  ['confirmPaymentReadiness', confirmPaymentReadiness, technician('PAYMENT_PENDING')],
  ['completeTraining', completeTraining, technician('TRAINING_PENDING')],
  ['passSandboxTest', passSandboxTest, technician('SANDBOX_TEST')],
  [
    'approveTechnician',
    (t, gate) => approveTechnician(t, { decider: reviewer, gate }),
    technician('REVIEW'),
  ],
];

describe('the technician operations', () => {
  test.each(TECHNICIAN_TRANSITIONS.map((t) => [t.from, t.operation, t.to] as const))(
    '%s -> %s -> %s',
    (from, operation, to) => {
      const t = technician(from, from === 'INVITED' ? { userId: null } : {});
      const outcome = OPERATIONS[operation](t);
      expect(outcome.state).toMatchObject({ id: t.id, status: to, version: t.version });
      expect(outcome.transition).toMatchObject({ operation, from, to, versionRead: t.version });
    },
  );

  test('every (status, operation) pair is allowed by the table or refused, never undefined', () => {
    for (const status of TECHNICIAN_STATUSES) {
      for (const operation of TECHNICIAN_OPERATIONS) {
        const run = () => OPERATIONS[operation](technician(status));
        if (technicianTarget(status, operation) === undefined) {
          expect(run, `${status} ${operation}`).toThrow(
            expect.objectContaining({
              code: 'SUPPLY_INVALID_STATE_TRANSITION',
              details: { from: status, operation },
            }),
          );
        } else {
          expect(run().state.status, `${status} ${operation}`).toBe(
            technicianTarget(status, operation),
          );
        }
      }
    }
  });

  test('startProfile attaches the user and refuses a malformed id', () => {
    const t = technician('INVITED', { userId: null });
    expect(startProfile(t, USER).state.userId).toBe(USER);
    expect(() => startProfile(t, 'nobody')).toThrow(TypeError);
  });

  test.each(GATED.map((g) => [g[0], g] as const))(
    '%s never moves without a satisfied gate',
    (_name, g) => {
      const [, run, t] = g;
      expect(() => run(t, null)).toThrow(
        expect.objectContaining({ code: 'SUPPLY_STEP_GATE_UNDETERMINED' }),
      );
      expect(() => run(t, { ...satisfied, decision: 'UNDETERMINED' })).toThrow(
        expect.objectContaining({ code: 'SUPPLY_STEP_GATE_UNDETERMINED' }),
      );
      expect(() => run(t, { ...satisfied, decision: 'NOT_SATISFIED' })).toThrow(
        expect.objectContaining({ code: 'SUPPLY_STEP_GATE_NOT_SATISFIED' }),
      );
    },
  );

  test('a gated move records the policy that allowed it', () => {
    expect(confirmDocuments(technician('DOCUMENTS_PENDING'), satisfied).transition).toMatchObject({
      policyName: 'fixture_policy',
      policyVersion: 2,
    });
  });

  test('invariant 4: approval and rejection refuse the contractor, the technician and an unknown scope', () => {
    const t = technician('REVIEW');
    const own = { userId: REVIEWER, contractorIds: [CONTRACTOR] };
    const self = { userId: USER, contractorIds: [] };
    const unknown = { userId: REVIEWER, contractorIds: null };
    for (const [decider, code] of [
      [own, 'SUPPLY_SELF_APPROVAL_REFUSED'],
      [self, 'SUPPLY_SELF_APPROVAL_REFUSED'],
      [unknown, 'SUPPLY_DECIDER_SCOPE_UNKNOWN'],
    ] as const) {
      expect(() => approveTechnician(t, { decider, gate: satisfied })).toThrow(
        expect.objectContaining({ code }),
      );
      expect(() => rejectTechnician(t, { decider, reasonCode: 'FIXTURE_REASON' })).toThrow(
        expect.objectContaining({ code }),
      );
    }
  });

  test('a decision names the decider for the audit (invariant 6)', () => {
    const approved = approveTechnician(technician('REVIEW'), {
      decider: reviewer,
      gate: satisfied,
    });
    expect(approved.transition.decidedByUserId).toBe(REVIEWER);
    const rejected = rejectTechnician(technician('REVIEW'), {
      decider: reviewer,
      reasonCode: 'FIXTURE_REASON',
    });
    expect(rejected.transition).toMatchObject({
      decidedByUserId: REVIEWER,
      reasonCode: 'FIXTURE_REASON',
    });
  });

  test('a rejection and a suspension need a reason code', () => {
    expect(() =>
      rejectTechnician(technician('REVIEW'), { decider: reviewer, reasonCode: 'free text' }),
    ).toThrow(TypeError);
    expect(() => suspendTechnician(technician('ACTIVE'), '')).toThrow(TypeError);
  });

  test('G-4: activation refuses with the reason codes when any input is a problem', () => {
    expect(() =>
      activateTechnician(
        technician('APPROVED'),
        eligibleInput({ requirements: null, blockState: 'UNKNOWN' }),
      ),
    ).toThrow(
      expect.objectContaining({
        code: 'SUPPLY_NOT_ELIGIBLE',
        details: { reason_codes: ['NO_ACTIVE_REQUIREMENTS', 'BLOCK_STATE_UNKNOWN'] },
      }),
    );
  });

  test('an activation records the requirement set it passed', () => {
    expect(activateTechnician(technician('APPROVED'), eligibleInput()).transition).toMatchObject({
      policyName: 'fixture_policy',
      policyVersion: 2,
    });
  });

  test('a withdrawn invitation keeps a null user', () => {
    expect(deactivateTechnician(technician('INVITED', { userId: null })).state.userId).toBeNull();
  });
});
