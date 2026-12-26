import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { OutboxEventInput } from '@fixora/platform-outbox';

import type { Technician, TechnicianAggregate } from '../../domain/aggregates/model.js';
import {
  SUPPLY_ACTOR_NOT_PERMITTED,
  SUPPLY_BACKGROUND_CHECK_UNAVAILABLE,
  SUPPLY_INVALID_STATE_TRANSITION,
  SUPPLY_PROFILE_NOT_CLAIMABLE,
  SUPPLY_REFERENCE_UNKNOWN,
  SUPPLY_SELF_APPROVAL_REFUSED,
  SUPPLY_SERVICE_PROFILE_NOT_APPROVED,
  SUPPLY_SKILLS_LOCKED,
  SUPPLY_TECHNICIAN_NOT_FOUND,
} from '../../domain/errors/supply-errors.js';
import { type StepGate, requireIndependentDecider } from '../../domain/state-machines/guards.js';
import type { TechnicianTransitionRecord } from '../../domain/state-machines/technician-operations.js';
import {
  type TechnicianOperation,
  technicianTarget,
} from '../../domain/state-machines/transitions.js';
import { isDate } from '../../domain/value-objects/checks.js';
import {
  PAYMENT_READINESS_REASONS,
  TECHNICIAN_AVAILABILITY_REASONS,
  TECHNICIAN_REJECTION_REASONS,
  TECHNICIAN_SUSPENSION_REASONS,
} from '../../domain/value-objects/staff-reasons.js';
import type { TechnicianStatus } from '../../domain/value-objects/vocabulary.js';
import { PAYMENT_MANUAL_POLICY_NAME, PAYMENT_MANUAL_POLICY_VERSION } from '../ports/step-gate.js';
import { type TechnicianView, toTechnicianViewOf } from '../queries/dto.js';
import {
  technicianActivatedEvent,
  technicianApprovedEvent,
  technicianAvailabilityChangedEvent,
  technicianCreatedEvent,
  technicianSuspendedEvent,
} from './supply-events.js';
import type { EventContext } from './supply-events.js';
import { readOutsideInputs } from './eligibility-inputs.js';
import {
  type CommandResult,
  type SupplyRuntime,
  type UserActor,
  assertUserActor,
  auditActor,
  claimOperation,
  deciderFor,
  eventContext,
  expectedVersionOf,
  obtainGate,
  observed,
  publishEvents,
  readBody,
  readReasonCode,
  readUuidList,
  requestInvalid,
  runTechnician,
  staleVersion,
  refuseNewlyChosenRetired,
} from './runtime.js';

/**
 * The technician commands (FIX-SUP-002 decisions D5 to D14). Each follows the order of specification
 * section 7 through `runTechnician` (or, for the replace commands, the same steps by hand), writes
 * its audit row from the transition record in the caller's transaction and lets every refusal
 * propagate so the unit of work rolls back.
 */

export interface TechnicianInput {
  readonly actor: UserActor;
  /** A uuid per handler run; a job retry reuses it. */
  readonly operationId: string;
  readonly technicianId: string;
  readonly body: unknown;
}

async function viewOf(
  runtime: SupplyRuntime,
  tx: Transaction,
  technicianId: string,
): Promise<TechnicianView> {
  const aggregate = await runtime.technicians.loadTechnician(tx, technicianId);
  if (aggregate === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
  return toTechnicianViewOf(aggregate);
}

/**
 * The independence check of invariant 4 (G-3), applied by the command to the two staff steps that
 * have no decider in the domain operation: the caller's memberships come from Identity (unknown
 * scope refuses), and neither a person of the technician's contractor nor a technician of it may
 * act (FIX-SUP-002 m-1). `confirmOnboardingStep` was first exempt, on the reading that a policy gate
 * stands behind it; the gate cannot know who the caller is, so FIX-SUP-005 applies the check to the
 * four step confirmations as well: they are decisions of the technician's eligibility.
 */
async function requireIndependentCaller(
  runtime: SupplyRuntime,
  tx: Transaction,
  actor: UserActor,
  aggregate: TechnicianAggregate,
  operation: string,
): Promise<void> {
  const decider = await deciderFor(runtime, actor);
  requireIndependentDecider(
    decider,
    {
      contractorId: aggregate.technician.contractorId,
      technicianUserId: aggregate.technician.userId,
    },
    operation,
  );
  if (
    await runtime.technicians.isTechnicianOf(tx, aggregate.technician.contractorId, actor.userId)
  ) {
    throw new AppError(SUPPLY_SELF_APPROVAL_REFUSED);
  }
}

/** The table refuses a pair it does not hold, before a policy or a port is asked about it. */
function assertMovable(aggregate: TechnicianAggregate, operation: TechnicianOperation): void {
  if (technicianTarget(aggregate.technician.status, operation) === undefined) {
    throw new AppError(SUPPLY_INVALID_STATE_TRANSITION, {
      details: { from: aggregate.technician.status, operation },
    });
  }
}

interface Spec {
  readonly name: string;
  readonly operation: TechnicianOperation;
  readonly action: string;
  readonly allowed: readonly string[];
}

/** Runs one transition command to the end: the service, the audit row, the DTO. */
async function execute(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
  spec: Spec,
  build: (context: {
    readonly body: Readonly<Record<string, unknown>>;
    readonly actor: UserActor;
  }) => {
    readonly prepare?: (aggregate: TechnicianAggregate) => void | Promise<void>;
    readonly command: Parameters<typeof runTechnician>[2]['command'];
    readonly after?: (transition: TechnicianTransitionRecord) => Promise<void>;
    /** The event of the move (decision D-1), built from the saved technician; none for a step with no event. */
    readonly event?: (
      context: EventContext,
      saved: Technician,
      transition: TechnicianTransitionRecord,
    ) => OutboxEventInput;
  },
): Promise<CommandResult<TechnicianView>> {
  const actor = assertUserActor(input.actor, spec.name);
  return observed(runtime, spec.name, input.technicianId, async () => {
    const body = readBody(input.body, spec.allowed);
    const expectedVersion = expectedVersionOf(body);
    const built = build({ body, actor });
    const { outcome } = await runTechnician(runtime, tx, {
      technicianId: input.technicianId,
      operationId: input.operationId,
      expectedVersion,
      operation: spec.operation,
      prepare: async (aggregate) => {
        await built.prepare?.(aggregate);
        assertMovable(aggregate, spec.operation);
      },
      command: built.command,
    });
    if (!outcome.replayed && outcome.transition !== undefined) {
      await built.after?.(outcome.transition);
      await runtime.audit(tx, {
        actor: auditActor(actor),
        action: spec.action,
        resource: { type: 'technician', id: input.technicianId },
        ...(outcome.transition.reasonCode === null
          ? {}
          : { reason: outcome.transition.reasonCode }),
        after: {
          operation: outcome.transition.operation,
          from: outcome.transition.from,
          to: outcome.transition.to,
          version: outcome.technician.version,
          ...(outcome.transition.policyName === null
            ? {}
            : {
                policy_name: outcome.transition.policyName,
                policy_version: outcome.transition.policyVersion,
              }),
        },
      });
      if (built.event !== undefined) {
        await publishEvents(runtime, tx, [
          built.event(
            eventContext(actor, outcome.technician.statusChangedAt),
            outcome.technician,
            outcome.transition,
          ),
        ]);
      }
    }
    return {
      outcome: outcome.replayed ? 'unchanged' : 'changed',
      aggregateId: input.technicianId,
      data: await viewOf(runtime, tx, input.technicianId),
    };
  });
}

const VERSION_ONLY = ['expected_version'] as const;
const WITH_REASON = ['expected_version', 'reason_code'] as const;

/** `CreateTechnicianProfile`: the signed-in caller claims an invited technician (decision D8). */
export function createTechnicianProfile(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return execute(
    runtime,
    tx,
    input,
    {
      name: 'CreateTechnicianProfile',
      operation: 'startProfile',
      action: 'technician.profile-start',
      allowed: VERSION_ONLY,
    },
    ({ actor }) => ({
      prepare: (aggregate) => {
        if (aggregate.technician.status !== 'INVITED' || aggregate.technician.userId !== null) {
          throw new AppError(SUPPLY_PROFILE_NOT_CLAIMABLE);
        }
      },
      command: () => Promise.resolve({ operation: 'startProfile', userId: actor.userId }),
      after: async () => {
        await runtime.technicians.ensureServiceProfile(tx, input.technicianId);
      },
      event: (context, saved) => technicianCreatedEvent(context, saved),
    }),
  );
}

/** `SubmitTechnicianProfile`: only the technician themself. */
export function submitTechnicianProfile(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return execute(
    runtime,
    tx,
    input,
    {
      name: 'SubmitTechnicianProfile',
      operation: 'submitProfile',
      action: 'technician.profile-submit',
      allowed: VERSION_ONLY,
    },
    ({ actor }) => ({
      prepare: (aggregate) => {
        if (aggregate.technician.userId !== actor.userId) {
          throw new AppError(SUPPLY_ACTOR_NOT_PERMITTED);
        }
      },
      command: () => Promise.resolve({ operation: 'submitProfile' }),
    }),
  );
}

export const ONBOARDING_STEPS = Object.freeze({
  identity: { operation: 'confirmIdentity', name: 'ConfirmIdentity' },
  documents: { operation: 'confirmDocuments', name: 'ConfirmDocuments' },
  training: { operation: 'completeTraining', name: 'CompleteTraining' },
  sandbox: { operation: 'passSandboxTest', name: 'PassSandboxTest' },
} as const);
export type OnboardingStep = keyof typeof ONBOARDING_STEPS;

export interface StepInput extends TechnicianInput {
  readonly step: string;
}

/** `ConfirmOnboardingStep`: a staff person asks the step's policy; the answer is the gate. */
export function confirmOnboardingStep(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: StepInput,
): Promise<CommandResult<TechnicianView>> {
  const step = Object.hasOwn(ONBOARDING_STEPS, input.step)
    ? ONBOARDING_STEPS[input.step as OnboardingStep]
    : undefined;
  if (step === undefined) return Promise.reject(requestInvalid(['step']));
  return execute(
    runtime,
    tx,
    input,
    {
      name: step.name,
      operation: step.operation,
      action: 'technician.step-confirm',
      allowed: VERSION_ONLY,
    },
    ({ actor }) => ({
      command: async (aggregate) => {
        // after the state check, so a refused state asks Identity nothing; before the policy is asked,
        // so a person of the technician's company never reaches the gate (invariant 4, FIX-SUP-005)
        if (aggregate !== undefined) {
          await requireIndependentCaller(runtime, tx, actor, aggregate, step.name);
        }
        const gate: StepGate | null =
          aggregate === undefined
            ? null
            : await obtainGate(runtime, {
                step: step.operation,
                technicianId: input.technicianId,
                contractorId: aggregate.technician.contractorId,
                actor,
                operationId: input.operationId,
              });
        return { operation: step.operation, gate };
      },
    }),
  );
}

/**
 * `ConfirmPaymentReadiness`: the recorded manual confirmation of founder round 8 (W3-C5). The
 * confirmation (who, a closed reason code, when) is written in this transaction and the gate is
 * built from the stored row; a refusal rolls both back.
 */
export function confirmPaymentReadiness(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return execute(
    runtime,
    tx,
    input,
    {
      name: 'ConfirmPaymentReadiness',
      operation: 'confirmPaymentReadiness',
      action: 'technician.payment-readiness-confirm',
      allowed: WITH_REASON,
    },
    ({ body, actor }) => {
      const reasonCode = readReasonCode(body, PAYMENT_READINESS_REASONS);
      return {
        command: async (aggregate) => {
          if (aggregate === undefined) return { operation: 'confirmPaymentReadiness', gate: null };
          // after the state check, so a refused state asks Identity nothing (N-2)
          await requireIndependentCaller(runtime, tx, actor, aggregate, 'confirmPaymentReadiness');
          await runtime.app.recordManualConfirmation(tx, {
            technicianId: input.technicianId,
            step: 'PAYMENT_READINESS',
            confirmedByUserId: actor.userId,
            reasonCode,
            confirmedAt: runtime.clock(),
          });
          const row = await runtime.app.findManualConfirmation(
            tx,
            input.technicianId,
            'PAYMENT_READINESS',
          );
          const gate: StepGate | null =
            row === undefined
              ? null
              : Object.freeze({
                  step: 'confirmPaymentReadiness',
                  technicianId: input.technicianId,
                  policyName: PAYMENT_MANUAL_POLICY_NAME,
                  policyVersion: PAYMENT_MANUAL_POLICY_VERSION,
                  decision: 'SATISFIED',
                  reasonCodes: Object.freeze(['MANUAL_CONFIRMATION']),
                });
          return { operation: 'confirmPaymentReadiness', gate };
        },
      };
    },
  );
}

/** `ApproveTechnician`: invariant 4 and the approval gate; writes `service_profiles.approved_at` (D12). */
export function approveTechnician(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return execute(
    runtime,
    tx,
    input,
    {
      name: 'ApproveTechnician',
      operation: 'approveTechnician',
      action: 'technician.approve',
      allowed: VERSION_ONLY,
    },
    ({ actor }) => ({
      command: async (aggregate) => {
        if (aggregate === undefined) {
          return {
            operation: 'approveTechnician',
            decider: { userId: actor.userId, contractorIds: null },
            gate: null,
          };
        }
        const decider = await deciderFor(runtime, actor);
        const gate = await obtainGate(runtime, {
          step: 'approveTechnician',
          technicianId: input.technicianId,
          contractorId: aggregate.technician.contractorId,
          actor,
          operationId: input.operationId,
        });
        return { operation: 'approveTechnician', decider, gate };
      },
      after: async () => {
        await runtime.app.approveServiceProfile(tx, {
          technicianId: input.technicianId,
          userId: actor.userId,
          at: runtime.clock(),
        });
      },
      event: technicianApprovedEvent,
    }),
  );
}

/** `RejectTechnician`: invariant 4 and a reason code. */
export function rejectTechnician(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return execute(
    runtime,
    tx,
    input,
    {
      name: 'RejectTechnician',
      operation: 'rejectTechnician',
      action: 'technician.reject',
      allowed: WITH_REASON,
    },
    ({ body, actor }) => {
      const reasonCode = readReasonCode(body, TECHNICIAN_REJECTION_REASONS);
      return {
        command: async (aggregate) => ({
          operation: 'rejectTechnician',
          decider:
            aggregate === undefined
              ? { userId: actor.userId, contractorIds: null }
              : await deciderFor(runtime, actor),
          reasonCode,
        }),
      };
    },
  );
}

/** `ActivateTechnician`: an approved profile and the eligibility check (invariants 1 and 3). */
export function activateTechnician(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return execute(
    runtime,
    tx,
    input,
    {
      name: 'ActivateTechnician',
      operation: 'activateTechnician',
      action: 'technician.activate',
      allowed: VERSION_ONLY,
    },
    ({ actor }) => ({
      prepare: (aggregate) => {
        if (
          aggregate.serviceProfile?.approvedAt === undefined ||
          aggregate.serviceProfile.approvedAt === null
        ) {
          throw new AppError(SUPPLY_SERVICE_PROFILE_NOT_APPROVED);
        }
      },
      command: async (aggregate) => {
        if (aggregate === undefined) {
          return {
            operation: 'activateTechnician',
            actorUserId: actor.userId,
            eligibility: { requirements: null, blockState: 'UNKNOWN', serviceArea: 'UNKNOWN' },
          };
        }
        // after the state check, so a refused state asks Identity nothing (N-2)
        await requireIndependentCaller(runtime, tx, actor, aggregate, 'activateTechnician');
        return {
          operation: 'activateTechnician',
          actorUserId: actor.userId,
          eligibility: await readOutsideInputs(runtime, tx, aggregate),
        };
      },
      event: technicianActivatedEvent,
    }),
  );
}

function reasoned(
  name: string,
  operation: 'suspendTechnician' | 'deactivateTechnician',
  action: string,
  reasons: readonly string[] | undefined,
  event?: (
    context: EventContext,
    saved: Technician,
    transition: TechnicianTransitionRecord,
  ) => OutboxEventInput,
) {
  return (
    runtime: SupplyRuntime,
    tx: Transaction,
    input: TechnicianInput,
  ): Promise<CommandResult<TechnicianView>> =>
    execute(
      runtime,
      tx,
      input,
      { name, operation, action, allowed: WITH_REASON },
      ({ body, actor }) => {
        const reasonCode = readReasonCode(body, reasons);
        return {
          command: () => Promise.resolve({ operation, actorUserId: actor.userId, reasonCode }),
          ...(event === undefined ? {} : { event }),
        };
      },
    );
}

/** `SuspendTechnician`: staff, manual, a reason (OD-W3-13: no threshold suspends anyone). */
export const suspendTechnician = reasoned(
  'SuspendTechnician',
  'suspendTechnician',
  'technician.suspend',
  TECHNICIAN_SUSPENSION_REASONS,
  technicianSuspendedEvent,
);
/** `DeactivateTechnician`: the contractor administrator or staff, a reason. */
export const deactivateTechnician = reasoned(
  'DeactivateTechnician',
  'deactivateTechnician',
  'technician.deactivate',
  undefined,
);

// replace commands ----------------------------------------------------------------------------------

const SKILLS_OPEN: readonly TechnicianStatus[] = [
  'INVITED',
  'PROFILE_STARTED',
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
];

/** `AssignSkill`: replaces the set; locked from review on (decision D14); ids checked before the write. */
export function assignTechnicianSkills(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  const name = 'AssignSkill';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.technicianId, async () => {
    const body = readBody(input.body, ['expected_version', 'skill_ids']);
    const expectedVersion = expectedVersionOf(body);
    const skillIds = readUuidList(body.skill_ids, 'skill_ids');
    const fresh = await claimOperation(
      runtime,
      tx,
      { type: 'Technician', id: input.technicianId },
      input.operationId,
      name,
    );
    const aggregate = await runtime.technicians.loadTechnician(tx, input.technicianId);
    if (aggregate === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
    if (!fresh) {
      return {
        outcome: 'unchanged',
        aggregateId: input.technicianId,
        data: toTechnicianViewOf(aggregate),
      };
    }
    if (aggregate.technician.version !== expectedVersion) {
      throw staleVersion(aggregate.technician.version);
    }
    if (!SKILLS_OPEN.includes(aggregate.technician.status))
      throw new AppError(SUPPLY_SKILLS_LOCKED);
    const known = await runtime.app.existingSkillIds(tx, skillIds);
    if (skillIds.some((id) => !known.has(id))) {
      throw new AppError(SUPPLY_REFERENCE_UNKNOWN, { details: { fields: ['skill_ids'] } });
    }
    await refuseNewlyChosenRetired(runtime, tx, {
      kind: 'skill',
      ids: skillIds,
      kept: aggregate.skillIds,
      field: 'skill_ids',
    });
    await runtime.technicians.replaceSkills(
      tx,
      { technicianId: input.technicianId, version: expectedVersion },
      skillIds,
    );
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'technician.skills-set',
      resource: { type: 'technician', id: input.technicianId },
      after: { skill_count: skillIds.length, status: aggregate.technician.status },
    });
    return {
      outcome: 'changed',
      aggregateId: input.technicianId,
      data: await viewOf(runtime, tx, input.technicianId),
    };
  });
}

/**
 * The states in which staff may revise the skills (FIX-SUP-006, D-5 of the exit-readiness plan): from
 * review on, where `AssignSkill` is locked (decision D14), and not after an account ended
 * (`REJECTED` and `INACTIVE` are terminal, so nothing could use the skills).
 */
export const SKILLS_REVISABLE: readonly TechnicianStatus[] = [
  'REVIEW',
  'APPROVED',
  'ACTIVE',
  'SUSPENDED',
];

/**
 * `ReviseTechnicianSkills` (FIX-SUP-006): staff replace the skills of a technician in review or
 * later. FIX-SUP-002 D14 keeps the company's own `AssignSkill` locked from review on ("re-review does
 * not exist yet"); this is the staff-only path the exit needs, and it never bypasses invariant 4: the
 * caller must be independent of the technician's company exactly as the approval is (an Identity
 * member of the company, a Supply technician of it, the technician, or an unreadable scope are
 * refused), and every change carries a reason code. Order: operation record, load, version, state
 * (a refused state asks Identity nothing), independence, skill ids, write, audit with the set before
 * and after. No event: section 9 names none for skills, and eligibility reads the skills on every
 * read (invariants 1 and 3), so nothing downstream holds a stale copy.
 */
export function reviseTechnicianSkills(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  const name = 'ReviseTechnicianSkills';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.technicianId, async () => {
    const body = readBody(input.body, ['expected_version', 'skill_ids', 'reason_code']);
    const expectedVersion = expectedVersionOf(body);
    const skillIds = readUuidList(body.skill_ids, 'skill_ids');
    const reasonCode = readReasonCode(body);
    const fresh = await claimOperation(
      runtime,
      tx,
      { type: 'Technician', id: input.technicianId },
      input.operationId,
      name,
    );
    const aggregate = await runtime.technicians.loadTechnician(tx, input.technicianId);
    if (aggregate === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
    if (!fresh) {
      return {
        outcome: 'unchanged',
        aggregateId: input.technicianId,
        data: toTechnicianViewOf(aggregate),
      };
    }
    if (aggregate.technician.version !== expectedVersion) {
      throw staleVersion(aggregate.technician.version);
    }
    if (!SKILLS_REVISABLE.includes(aggregate.technician.status)) {
      throw new AppError(SUPPLY_INVALID_STATE_TRANSITION, {
        details: { from: aggregate.technician.status, operation: 'reviseSkills' },
      });
    }
    await requireIndependentCaller(runtime, tx, actor, aggregate, name);
    const known = await runtime.app.existingSkillIds(tx, skillIds);
    if (skillIds.some((id) => !known.has(id))) {
      throw new AppError(SUPPLY_REFERENCE_UNKNOWN, { details: { fields: ['skill_ids'] } });
    }
    await refuseNewlyChosenRetired(runtime, tx, {
      kind: 'skill',
      ids: skillIds,
      kept: aggregate.skillIds,
      field: 'skill_ids',
    });
    const nextVersion = await runtime.technicians.replaceSkills(
      tx,
      { technicianId: input.technicianId, version: expectedVersion },
      skillIds,
    );
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'technician.skills-revise',
      resource: { type: 'technician', id: input.technicianId },
      reason: reasonCode,
      before: {
        skill_ids: [...aggregate.skillIds].sort(),
        version: expectedVersion,
      },
      after: {
        skill_ids: [...skillIds].sort(),
        version: nextVersion,
        status: aggregate.technician.status,
      },
    });
    return {
      outcome: 'changed',
      aggregateId: input.technicianId,
      data: await viewOf(runtime, tx, input.technicianId),
    };
  });
}

/** An ISO-8601 instant from a body field. */
function readInstant(value: unknown, field: string): Date {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    throw requestInvalid([field]);
  }
  const date = new Date(value);
  if (!isDate(date)) throw requestInvalid([field]);
  return date;
}

/**
 * `SetAvailability` by staff, the fallback of FIX-SUP-006: supply intent only (invariant 5); replaces
 * the windows. Refused to a person of the technician's company (`requireIndependentCaller`). It
 * needs a reason from `TECHNICIAN_AVAILABILITY_REASONS` (owner decision 2026-12-25, statement 3).
 */
export function setTechnicianAvailability(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return replaceAvailability(runtime, tx, input, false);
}

/**
 * The states in which a technician may not declare availability for themself (FIX-SUP-006 review m1,
 * lead ruling): the terminal ones. `SUSPENDED` and the onboarding states may still set it (supply
 * intent; matching needs `ACTIVE` anyway). The route resolves no organization for such a record, so
 * the refusal is the route's one non-participant answer; this list is shared with that resolver.
 */
export const SELF_AVAILABILITY_CLOSED: readonly TechnicianStatus[] = ['REJECTED', 'INACTIVE'];

/**
 * `SetAvailability` by the technician themself (FIX-SUP-006; OD-W4-11 A): the same command, refused
 * unless the technician record is the caller's own. The route already resolved the organization only
 * for the caller's own record, so this check is the domain's own guard behind it, not the gate. No
 * reason is asked, and one that is sent is refused as an unknown field: the staff reasons say why
 * somebody else acted for the technician.
 */
export function setMyAvailability(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<TechnicianView>> {
  return replaceAvailability(runtime, tx, input, true);
}

/** The most windows one request may hold, and the most one audit summary lists. */
const MAX_WINDOWS = 200;

/**
 * The windows of an audit summary: `start/end` in UTC, in time order. At most `MAX_WINDOWS` are
 * listed, beside the true count, so a summary stays under the 16 KiB the audit store accepts even if
 * the store holds more; a larger summary would refuse the change itself.
 */
const auditedWindows = (
  windows: readonly { readonly startsAt: Date; readonly endsAt: Date }[],
): readonly string[] =>
  [...windows]
    .sort(
      (a, b) =>
        a.startsAt.getTime() - b.startsAt.getTime() || a.endsAt.getTime() - b.endsAt.getTime(),
    )
    .slice(0, MAX_WINDOWS)
    .map((window) => `${window.startsAt.toISOString()}/${window.endsAt.toISOString()}`);

function replaceAvailability(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
  ownOnly: boolean,
): Promise<CommandResult<TechnicianView>> {
  const name = 'SetAvailability';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.technicianId, async () => {
    const body = readBody(
      input.body,
      ownOnly ? ['expected_version', 'windows'] : ['expected_version', 'windows', 'reason_code'],
    );
    const expectedVersion = expectedVersionOf(body);
    const reasonCode = ownOnly ? undefined : readReasonCode(body, TECHNICIAN_AVAILABILITY_REASONS);
    if (!Array.isArray(body.windows) || body.windows.length > MAX_WINDOWS)
      throw requestInvalid(['windows']);
    const windows = Array.from(body.windows as readonly unknown[]).map((raw) => {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        throw requestInvalid(['windows']);
      const record = raw as Record<string, unknown>;
      if (Object.keys(record).some((key) => key !== 'starts_at' && key !== 'ends_at')) {
        throw requestInvalid(['windows']);
      }
      const startsAt = readInstant(record.starts_at, 'windows');
      const endsAt = readInstant(record.ends_at, 'windows');
      if (endsAt.getTime() <= startsAt.getTime()) throw requestInvalid(['windows']);
      return Object.freeze({ startsAt, endsAt });
    });
    const fresh = await claimOperation(
      runtime,
      tx,
      { type: 'Technician', id: input.technicianId },
      input.operationId,
      name,
    );
    const aggregate = await runtime.technicians.loadTechnician(tx, input.technicianId);
    if (aggregate === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
    if (
      ownOnly &&
      (aggregate.technician.userId !== actor.userId ||
        SELF_AVAILABILITY_CLOSED.includes(aggregate.technician.status))
    ) {
      throw new AppError(SUPPLY_ACTOR_NOT_PERMITTED);
    }
    if (!fresh) {
      return {
        outcome: 'unchanged',
        aggregateId: input.technicianId,
        data: toTechnicianViewOf(aggregate),
      };
    }
    if (aggregate.technician.version !== expectedVersion) {
      throw staleVersion(aggregate.technician.version);
    }
    // the staff fallback only: matching ranks by soonest availability, so nobody sets it for a
    // technician of their own company through the staff route (FIX-OPSW-007; invariant 4)
    if (!ownOnly) await requireIndependentCaller(runtime, tx, actor, aggregate, name);
    const nextVersion = await runtime.technicians.replaceAvailability(
      tx,
      { technicianId: input.technicianId, version: expectedVersion },
      windows,
    );
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'technician.availability-set',
      resource: { type: 'technician', id: input.technicianId },
      ...(reasonCode === undefined ? {} : { reason: reasonCode }),
      // the times before and after (owner decision 2026-12-25, statement 3: this replaces the rule of
      // FIX-SUP-006, "counts and versions only"). The replaced rows are deleted, so without them
      // nobody could say afterwards which times were changed. The event still carries a count only.
      before: {
        window_count: aggregate.availability.length,
        version: expectedVersion,
        windows: auditedWindows(aggregate.availability),
      },
      after: {
        window_count: windows.length,
        version: nextVersion,
        windows: auditedWindows(windows),
      },
    });
    await publishEvents(runtime, tx, [
      technicianAvailabilityChangedEvent(
        eventContext(actor, runtime.clock()),
        aggregate.technician,
        {
          windowCount: windows.length,
          technicianVersion: nextVersion,
        },
      ),
    ]);
    return {
      outcome: 'changed',
      aggregateId: input.technicianId,
      data: await viewOf(runtime, tx, input.technicianId),
    };
  });
}

/**
 * `RecordBackgroundCheck`: the outcome is read from the provider port, never taken from the caller
 * (decision D16). A rejected read records nothing and answers `SUPPLY_BACKGROUND_CHECK_UNAVAILABLE`.
 */
export async function recordBackgroundCheck(
  runtime: SupplyRuntime,
  tx: Transaction,
  input: TechnicianInput,
): Promise<CommandResult<{ technician_id: string; outcome_code: string; occurred_at: string }>> {
  const name = 'RecordBackgroundCheck';
  const actor = assertUserActor(input.actor, name);
  return observed(runtime, name, input.technicianId, async () => {
    const body = readBody(input.body, ['provider_key', 'provider_reference']);
    const providerKey = body.provider_key;
    const providerReference = body.provider_reference;
    if (typeof providerKey !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(providerKey)) {
      throw requestInvalid(['provider_key']);
    }
    if (
      typeof providerReference !== 'string' ||
      providerReference.length < 1 ||
      providerReference.length > 256 ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f-\u009f]/.test(providerReference)
    ) {
      throw requestInvalid(['provider_reference']);
    }
    const fresh = await claimOperation(
      runtime,
      tx,
      { type: 'Technician', id: input.technicianId },
      input.operationId,
      name,
    );
    const aggregate = await runtime.technicians.loadTechnician(tx, input.technicianId);
    if (aggregate === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
    if (!fresh) {
      const latest = aggregate.backgroundChecks.at(-1);
      if (latest === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
      return {
        outcome: 'unchanged',
        aggregateId: input.technicianId,
        data: {
          technician_id: input.technicianId,
          outcome_code: latest.outcomeCode,
          occurred_at: latest.occurredAt.toISOString(),
        },
      };
    }
    let reading;
    try {
      reading = await runtime.backgroundCheck.readOutcome({ providerKey, providerReference });
    } catch (error) {
      throw new AppError(SUPPLY_BACKGROUND_CHECK_UNAVAILABLE, { cause: error });
    }
    const recorded = await runtime.technicians.recordBackgroundCheck(tx, {
      technicianId: input.technicianId,
      providerKey,
      providerReference,
      outcomeCode: reading.outcomeCode,
      occurredAt: reading.occurredAt,
    });
    await runtime.audit(tx, {
      actor: auditActor(actor),
      action: 'background-check.record',
      resource: { type: 'technician', id: input.technicianId },
      after: { provider_key: providerKey, outcome_code: recorded.outcomeCode },
    });
    return {
      outcome: 'created',
      aggregateId: input.technicianId,
      data: {
        technician_id: input.technicianId,
        outcome_code: recorded.outcomeCode,
        occurred_at: recorded.occurredAt.toISOString(),
      },
    };
  });
}
