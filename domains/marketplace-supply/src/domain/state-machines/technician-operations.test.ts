import { describe, expect, test } from 'vitest';

import { TECHNICIAN_STATUSES } from '../value-objects/vocabulary.js';
import type { Technician } from '../aggregates/model.js';
import {
  CONTRACTOR,
  REVIEWER,
  TECHNICIAN_ID,
  USER,
  eligibleInput,
  reviewer,
  satisfiedFor,
  technician,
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

const actor = { actorUserId: REVIEWER, reasonCode: 'FIXTURE_REASON' };

/** Every operation with inputs that satisfy every guard but the state check. */
const OPERATIONS: Readonly<
  Record<TechnicianOperation, (t: Technician) => TechnicianOperationResult>
> = {
  startProfile: (t) => startProfile(t, USER),
  submitProfile,
  confirmIdentity: (t) => confirmIdentity(t, satisfiedFor('confirmIdentity')),
  confirmDocuments: (t) => confirmDocuments(t, satisfiedFor('confirmDocuments')),
  confirmPaymentReadiness: (t) =>
    confirmPaymentReadiness(t, satisfiedFor('confirmPaymentReadiness')),
  completeTraining: (t) => completeTraining(t, satisfiedFor('completeTraining')),
  passSandboxTest: (t) => passSandboxTest(t, satisfiedFor('passSandboxTest')),
  approveTechnician: (t) =>
    approveTechnician(t, { decider: reviewer, gate: satisfiedFor('approveTechnician') }),
  rejectTechnician: (t) => rejectTechnician(t, { decider: reviewer, reasonCode: 'FIXTURE_REASON' }),
  activateTechnician: (t) =>
    activateTechnician(t, { actorUserId: REVIEWER, eligibility: eligibleInput() }),
  suspendTechnician: (t) => suspendTechnician(t, actor),
  deactivateTechnician: (t) => deactivateTechnician(t, actor),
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
    (name, g) => {
      const [, run, t] = g;
      expect(() => run(t, satisfiedFor('otherStep'))).toThrow(
        expect.objectContaining({ code: 'SUPPLY_STEP_GATE_UNDETERMINED' }),
      );
      expect(() => run(t, null)).toThrow(
        expect.objectContaining({ code: 'SUPPLY_STEP_GATE_UNDETERMINED' }),
      );
      expect(() => run(t, { ...satisfiedFor(name), decision: 'UNDETERMINED' })).toThrow(
        expect.objectContaining({ code: 'SUPPLY_STEP_GATE_UNDETERMINED' }),
      );
      expect(() => run(t, { ...satisfiedFor(name), decision: 'NOT_SATISFIED' })).toThrow(
        expect.objectContaining({ code: 'SUPPLY_STEP_GATE_NOT_SATISFIED' }),
      );
    },
  );

  test('a gated move records the policy that allowed it', () => {
    expect(
      confirmDocuments(technician('DOCUMENTS_PENDING'), satisfiedFor('confirmDocuments'))
        .transition,
    ).toMatchObject({
      policyName: 'supply.fixture-policy',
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
      expect(() =>
        approveTechnician(t, { decider, gate: satisfiedFor('approveTechnician') }),
      ).toThrow(expect.objectContaining({ code }));
      expect(() => rejectTechnician(t, { decider, reasonCode: 'FIXTURE_REASON' })).toThrow(
        expect.objectContaining({ code }),
      );
    }
  });

  test('a decision names the decider for the audit (invariant 6)', () => {
    const approved = approveTechnician(technician('REVIEW'), {
      decider: reviewer,
      gate: satisfiedFor('approveTechnician'),
    });
    expect(approved.transition).toMatchObject({ decidedByUserId: REVIEWER, actorUserId: null });
    const rejected = rejectTechnician(technician('REVIEW'), {
      decider: reviewer,
      reasonCode: 'FIXTURE_REASON',
    });
    expect(rejected.transition).toMatchObject({
      decidedByUserId: REVIEWER,
      actorUserId: null,
      reasonCode: 'FIXTURE_REASON',
    });
  });

  test('a rejection, a suspension and a deactivation need a reason code', () => {
    expect(() =>
      rejectTechnician(technician('REVIEW'), { decider: reviewer, reasonCode: 'free text' }),
    ).toThrow(TypeError);
    expect(() => suspendTechnician(technician('ACTIVE'), { ...actor, reasonCode: '' })).toThrow(
      TypeError,
    );
    expect(() => deactivateTechnician(technician('ACTIVE'), { ...actor, reasonCode: '' })).toThrow(
      TypeError,
    );
  });

  test('G-4: activation refuses with the reason codes when any input is a problem', () => {
    expect(() =>
      activateTechnician(technician('APPROVED'), {
        actorUserId: REVIEWER,
        eligibility: eligibleInput({ requirements: null, blockState: 'UNKNOWN' }),
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'SUPPLY_NOT_ELIGIBLE',
        details: { reason_codes: ['NO_ACTIVE_REQUIREMENTS', 'BLOCK_STATE_UNKNOWN'] },
      }),
    );
  });

  test('m-3: a requirement policy name outside the platform grammar refuses at prepare time, before any event', () => {
    for (const policyName of ['Fixture_Policy', 'fixture', 'supply.fixture_policy']) {
      expect(() =>
        activateTechnician(technician('APPROVED'), {
          actorUserId: REVIEWER,
          eligibility: eligibleInput({
            requirements: {
              policyName,
              policyVersion: 2,
              requiredCredentialCodes: ['FIXTURE_CODE'],
              requiredSkillIds: [TECHNICIAN_ID],
            },
          }),
        }),
      ).toThrow(
        expect.objectContaining({
          code: 'SUPPLY_NOT_ELIGIBLE',
          details: { reason_codes: ['NO_ACTIVE_REQUIREMENTS'] },
        }),
      );
    }
  });

  test('an activation records the requirement set it passed', () => {
    expect(
      activateTechnician(technician('APPROVED'), {
        actorUserId: REVIEWER,
        eligibility: eligibleInput(),
      }).transition,
    ).toMatchObject({
      decidedByUserId: null,
      actorUserId: REVIEWER,
      policyName: 'supply.fixture-policy',
      policyVersion: 2,
    });
  });

  test('suspension, deactivation and activation name who did it (invariant 6)', () => {
    for (const outcome of [
      suspendTechnician(technician('ACTIVE'), actor),
      deactivateTechnician(technician('ACTIVE'), actor),
    ]) {
      expect(outcome.transition).toMatchObject({
        decidedByUserId: null,
        actorUserId: REVIEWER,
        reasonCode: 'FIXTURE_REASON',
      });
    }
    expect(() =>
      deactivateTechnician(technician('ACTIVE'), { ...actor, actorUserId: 'nobody' }),
    ).toThrow(TypeError);
  });

  test('a withdrawn invitation keeps a null user', () => {
    expect(
      deactivateTechnician(technician('INVITED', { userId: null }), actor).state.userId,
    ).toBeNull();
  });
});
