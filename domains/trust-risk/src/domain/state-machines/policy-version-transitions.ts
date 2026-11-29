import type { AppEnvironment } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';

import {
  type NewPolicyVersionDraft,
  type PolicyConditions,
  type PolicyVersionAggregate,
  type PolicyVersionState,
  newPolicyVersionDraft,
  policyConditions,
  policyVersionApproval,
} from '../aggregates/policy-version.js';
import type {
  ExpectedPolicyVersion,
  PolicyVersionChanges,
} from '../aggregates/policy-version-repository.js';
import {
  POLICY_NOT_DECLARED,
  POLICY_TEST_VALUES_NOT_PERMITTED,
  POLICY_VERSION_IMMUTABLE,
  POLICY_VERSION_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
} from '../errors/risk-errors.js';
import type { ActorReference } from '../value-objects/actor-reference.js';
import { holdsTestValue, relaxesProductionRules } from '../value-objects/deployment-environment.js';
import { validDate } from '../value-objects/identifiers.js';
import { type LifecycleActorOptions, permittedActor } from './actor-permissions.js';
import { activationWindow, predecessorClose } from './effective-window.js';
import { type DeclaredPolicy, type PlaceholderEntry, validateValues } from './policy-values.js';
import {
  type PolicyVersionOperation,
  isPolicyVersionTransition,
  nextPolicyVersionState,
} from './policy-version-state-machine.js';
import { scopeConflicts, scopeWindow } from './scope-conflict.js';
import { sameActor, separationOfDuties } from './separation-of-duties.js';
import { transitionReason } from './transition-reason.js';

/**
 * The pure `PolicyVersion` transitions (FIX-RISK-003 decisions D2 to D8, D11 and D12). Each takes
 * the loaded version, the caller's input (the clock `at` included, never read here) and the actor
 * options, checks in a fixed order (the actor, D11; the PE-12 pair, D2; the reason, D12; then the
 * operation's own guards) and returns, without writing anything, the ordered
 * `PolicyVersionChanges` the lifecycle saves and a frozen `TransitionRecord` for the FIX-RISK-002
 * audit row (PE-20). The first failing check throws its stable code; nothing is returned then.
 * The persistence of a transition (load, serialise, expected-version check, ordered writes) is
 * the lifecycle's (D9, D14).
 */

/** The closed predecessor an activation reports. */
export interface ClosedPredecessor {
  readonly versionId: string;
  readonly policyVersion: string;
  readonly effectiveTo: Date;
}

/** What a transition returns for the audit row (PE-20). No value, context or subject is in it. */
export interface TransitionRecord {
  readonly operation: PolicyVersionOperation;
  readonly policyName: string;
  /** `v<n>`. */
  readonly policyVersion: string;
  readonly versionId: string;
  readonly before: PolicyVersionState | null;
  readonly after: PolicyVersionState;
  /** Required for approve, activate, retire and abandon; `null` for create, edit and validate. */
  readonly reason: string | null;
  readonly actor: ActorReference;
  readonly at: Date;
  /** Approve only: true for the OD-0010-1 Development self-approval. */
  readonly selfApproval?: boolean;
  /** Validate only: the placeholders of the version, in declaration order. */
  readonly placeholders?: readonly PlaceholderEntry[];
  /** Activate only, when a predecessor was closed (PE-16). */
  readonly closedPredecessor?: ClosedPredecessor;
}

/** A state transition: the writes in order, and the record. */
export interface PolicyVersionTransition {
  readonly changes: readonly PolicyVersionChanges[];
  readonly record: TransitionRecord;
}

/** The writes are ordered; an activation's predecessor close comes first. */
function transition(
  changes: readonly PolicyVersionChanges[],
  record: TransitionRecord,
): PolicyVersionTransition {
  return Object.freeze({
    changes: Object.freeze(changes.map((change) => Object.freeze(change))),
    record,
  });
}

/** The changes that leave a version as it is, for a transition to override. */
function unchanged(version: PolicyVersionAggregate): PolicyVersionChanges {
  return {
    id: version.id,
    version: version.version,
    state: version.state,
    effectiveFrom: version.effectiveFrom,
    effectiveTo: version.effectiveTo,
    approval:
      version.approvedBy === null || version.approvedAt === null
        ? null
        : Object.freeze({ approvedBy: version.approvedBy, approvedAt: version.approvedAt }),
    stateChangedAt: version.stateChangedAt,
    activatedAt: version.activatedAt,
    retiredAt: version.retiredAt,
  };
}

function transitionRecord(
  version: Pick<PolicyVersionAggregate, 'id' | 'policyName' | 'label'>,
  fields: Omit<TransitionRecord, 'policyName' | 'policyVersion' | 'versionId'>,
): TransitionRecord {
  return Object.freeze({
    operation: fields.operation,
    policyName: version.policyName,
    policyVersion: version.label,
    versionId: version.id,
    before: fields.before,
    after: fields.after,
    reason: fields.reason,
    actor: fields.actor,
    at: fields.at,
    ...(fields.selfApproval === undefined ? {} : { selfApproval: fields.selfApproval }),
    ...(fields.placeholders === undefined ? {} : { placeholders: fields.placeholders }),
    ...(fields.closedPredecessor === undefined
      ? {}
      : { closedPredecessor: fields.closedPredecessor }),
  });
}

/** The checks every operation starts with: the actor (D11), the PE-12 pair (D2) and the clock. */
function begin(
  operation: PolicyVersionOperation,
  version: PolicyVersionAggregate,
  actor: unknown,
  at: Date,
  options: LifecycleActorOptions,
): { readonly actor: ActorReference; readonly after: PolicyVersionState; readonly at: Date } {
  const checked = permittedActor(operation, actor, options);
  const after = nextPolicyVersionState(version.state, operation);
  return { actor: checked, after, at: validDate(at, 'at') };
}

/** The `ACTIVE` versions of the target's policy, the target excluded; anything else is a `TypeError`. */
function otherActive(
  version: PolicyVersionAggregate,
  active: readonly PolicyVersionAggregate[],
): readonly PolicyVersionAggregate[] {
  for (const other of active) {
    if (other.state !== 'ACTIVE' || other.policyDefinitionId !== version.policyDefinitionId) {
      throw new TypeError('active must hold only ACTIVE versions of the same policy');
    }
  }
  return active.filter((other) => other.id !== version.id);
}

/**
 * The create guard (PE-12 `(none) -create-> DRAFT`): the creator must be a `user` (D11) and the
 * policy name must be declared in code among `declared` (`POLICY_NOT_DECLARED`, with no name
 * echoed). Returns the declared definition and the checked creator. Whether the declared policy is
 * registered (`POLICY_DEFINITION_NOT_FOUND`) is read by the lifecycle.
 */
export function guardCreate<D extends DeclaredPolicy>(
  input: {
    readonly declared: readonly D[];
    readonly policyName: string;
    readonly createdBy: unknown;
  },
  options: LifecycleActorOptions = {},
): { readonly definition: D; readonly createdBy: ActorReference } {
  const createdBy = permittedActor('create', input.createdBy, options);
  nextPolicyVersionState(null, 'create');
  const definition = input.declared.find((candidate) => candidate.name === input.policyName);
  if (definition === undefined) throw new AppError(POLICY_NOT_DECLARED);
  return Object.freeze({ definition, createdBy });
}

/** The record of a created draft, once the repository has allocated its id and `v<n>`. */
export function draftCreated(version: PolicyVersionAggregate, at: Date): TransitionRecord {
  return transitionRecord(version, {
    operation: 'create',
    before: null,
    after: 'DRAFT',
    reason: null,
    actor: version.createdBy,
    at: validDate(at, 'at'),
  });
}

/** An edit of a draft's values: the expected version, the checked values, and the record. */
export interface DraftEdit {
  readonly expected: ExpectedPolicyVersion;
  readonly conditions: PolicyConditions;
  readonly record: TransitionRecord;
}

/**
 * The author of a version's values is its creator (PE-19 "separate approval from drafting"): only
 * the creator edits a draft, and only the creator rolls back a version that was never approved, so
 * the stored `createdBy` that `separationOfDuties` compares with the approver is the only person
 * who set the values. Anyone else is `RISK_ACTOR_NOT_PERMITTED` with
 * `details { operation, actorType: 'user' }`, never the id.
 */
function requireAuthor(
  operation: 'create' | 'edit',
  actor: ActorReference,
  author: ActorReference,
): void {
  if (!sameActor(actor, author)) {
    throw new AppError(RISK_ACTOR_NOT_PERMITTED, {
      details: { operation, actorType: actor.type },
    });
  }
}

/**
 * `DRAFT -edit-> DRAFT` (PE-13; D4): a version that has left `DRAFT` is `POLICY_VERSION_IMMUTABLE`;
 * an editor other than the creator is `RISK_ACTOR_NOT_PERMITTED` (PE-19, `requireAuthor`). The
 * values are checked with `policyConditions` (a malformed one is a `TypeError` naming the
 * parameter) and are upserted by `replaceDraftConditions`: changed or added, never deleted, so a
 * draft holding an undeclared parameter is abandoned and replaced (FIX-RISK-001 hand-off H-2).
 */
export function editDraft(
  version: PolicyVersionAggregate,
  input: { readonly actor: unknown; readonly at: Date; readonly conditions: unknown },
  options: LifecycleActorOptions = {},
): DraftEdit {
  const actor = permittedActor('edit', input.actor, options);
  if (!isPolicyVersionTransition(version.state, 'edit')) {
    throw new AppError(POLICY_VERSION_IMMUTABLE);
  }
  requireAuthor('edit', actor, version.createdBy);
  const at = validDate(input.at, 'at');
  const conditions = policyConditions(input.conditions);
  return Object.freeze({
    expected: Object.freeze({ id: version.id, version: version.version }),
    conditions,
    record: transitionRecord(version, {
      operation: 'edit',
      before: 'DRAFT',
      after: 'DRAFT',
      reason: null,
      actor,
      at,
    }),
  });
}

/**
 * A rollback (PE-13 "rollback means creating a new version"; D4): the input of a new draft at the
 * source's scope with the source's values, for a source in any state, created by a `user`. A source
 * that was never approved holds values no one but its creator has reviewed, so only its creator
 * may roll it back (PE-19, `requireAuthor`); an approved source may be rolled back by any `user`.
 * The source is untouched; the window is chosen again at activation.
 */
export function rollbackDraft(
  source: PolicyVersionAggregate,
  input: { readonly createdBy: unknown },
  options: LifecycleActorOptions = {},
): NewPolicyVersionDraft {
  const createdBy = permittedActor('create', input.createdBy, options);
  if (source.approvedBy === null) requireAuthor('create', createdBy, source.createdBy);
  return newPolicyVersionDraft(
    {
      policyDefinitionId: source.policyDefinitionId,
      scope: source.scope,
      conditions: source.conditions,
      createdBy,
    },
    options.registry,
  );
}

/**
 * `DRAFT -validate-> VALIDATED` (PE-15; D5): the values must match `definition`, the code
 * definition of the version's policy (`validateValues`); the record lists the placeholders.
 */
export function validate(
  version: PolicyVersionAggregate,
  input: { readonly actor: unknown; readonly at: Date; readonly definition: DeclaredPolicy },
  options: LifecycleActorOptions = {},
): PolicyVersionTransition {
  const { actor, after, at } = begin('validate', version, input.actor, input.at, options);
  const placeholders = validateValues(version, input.definition);
  return transition(
    [{ ...unchanged(version), state: after, stateChangedAt: at }],
    transitionRecord(version, {
      operation: 'validate',
      before: version.state,
      after,
      reason: null,
      actor,
      at,
      placeholders,
    }),
  );
}

export interface ApproveInput {
  readonly approver: unknown;
  readonly at: Date;
  readonly reason: unknown;
  readonly environment: AppEnvironment;
  /** True only when the approver is the sole `ACTIVE` holder of the approve permission. */
  readonly approverIsSoleHolder: boolean;
}

/**
 * `VALIDATED -approve-> APPROVED` (PE-19; D6): separation of duties with the OD-0010-1
 * Development exception (`separationOfDuties`) and a reason; then, founder round 25 (2026-11-28,
 * the TEST lists), a version holding a value that begins `TEST_` is refused outside Development and
 * Staging (`POLICY_TEST_VALUES_NOT_PERMITTED`; an unset or unknown environment is Production); the
 * approval pair is written.
 */
export function approve(
  version: PolicyVersionAggregate,
  input: ApproveInput,
  options: LifecycleActorOptions = {},
): PolicyVersionTransition {
  const { actor, after, at } = begin('approve', version, input.approver, input.at, options);
  const { selfApproval, reason } = separationOfDuties({
    creator: version.createdBy,
    approver: actor,
    environment: input.environment,
    approverIsSoleHolder: input.approverIsSoleHolder,
    reason: input.reason,
  });
  if (!relaxesProductionRules(input.environment) && holdsTestValue(version.conditions)) {
    throw new AppError(POLICY_TEST_VALUES_NOT_PERMITTED);
  }
  const approval = policyVersionApproval({ approvedBy: actor, approvedAt: at }, options.registry);
  return transition(
    [{ ...unchanged(version), state: after, approval, stateChangedAt: at }],
    transitionRecord(version, {
      operation: 'approve',
      before: version.state,
      after,
      reason,
      actor,
      at,
      selfApproval,
    }),
  );
}

export interface ActivateInput {
  readonly actor: unknown;
  readonly at: Date;
  readonly reason: unknown;
  /** Defaults to the stored start, else `at`. */
  readonly effectiveFrom?: Date | undefined;
  /** `undefined` keeps the stored end; `null` makes the window open-ended. */
  readonly effectiveTo?: Date | null | undefined;
  /** The `ACTIVE` versions of the policy, read after serialisation (D9); the target is ignored. */
  readonly active: readonly PolicyVersionAggregate[];
  /** The deployment environment (`APP_ENV`, route input): TEST_ values only in Development and Staging. */
  readonly environment: AppEnvironment;
}

/**
 * `APPROVED -activate-> ACTIVE` (PE-16, PE-7; D7, D8): a reason, a window that is not back-dated
 * and ends after it starts, the predecessor close at the same exact scope, and no new PE-7
 * violation among the `ACTIVE` versions from `at` onward. A version holding a value that begins
 * `TEST_` is refused outside Development and Staging (`POLICY_TEST_VALUES_NOT_PERMITTED`, founder
 * round 25, review of pull request #494: the same rule as `approve`, repeated here). The changes
 * are ordered: the closed predecessor first, then the target.
 */
export function activate(
  version: PolicyVersionAggregate,
  input: ActivateInput,
  options: LifecycleActorOptions = {},
): PolicyVersionTransition {
  const { actor, after, at } = begin('activate', version, input.actor, input.at, options);
  const reason = transitionReason(input.reason);
  if (!relaxesProductionRules(input.environment) && holdsTestValue(version.conditions)) {
    throw new AppError(POLICY_TEST_VALUES_NOT_PERMITTED);
  }
  const window = activationWindow({
    stored: version,
    at,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: input.effectiveTo,
  });
  const active = otherActive(version, input.active);
  const close = predecessorClose(version, window, active);
  const target = { ...version, ...window };
  const afterActive = active.map((other) =>
    other.id === close?.predecessor.id ? { ...other, effectiveTo: close.effectiveTo } : other,
  );
  scopeConflicts(active.map(scopeWindow), [...afterActive, target].map(scopeWindow), at);

  const changes: PolicyVersionChanges[] = [];
  if (close !== undefined) {
    changes.push({ ...unchanged(close.predecessor), effectiveTo: close.effectiveTo });
  }
  changes.push({
    ...unchanged(version),
    state: after,
    effectiveFrom: window.effectiveFrom,
    effectiveTo: window.effectiveTo,
    stateChangedAt: at,
    activatedAt: at,
  });
  return transition(
    changes,
    transitionRecord(version, {
      operation: 'activate',
      before: version.state,
      after,
      reason,
      actor,
      at,
      ...(close === undefined
        ? {}
        : {
            closedPredecessor: Object.freeze({
              versionId: close.predecessor.id,
              policyVersion: close.predecessor.label,
              effectiveTo: close.effectiveTo,
            }),
          }),
    }),
  );
}

export interface RetireInput {
  /** A `user`, or a `system` actor listed in `retireSystemActors` (D11, H-5). */
  readonly actor: unknown;
  readonly at: Date;
  readonly reason: unknown;
  /** The `ACTIVE` versions of the policy, read after serialisation (D9); the target is ignored. */
  readonly active: readonly PolicyVersionAggregate[];
}

/**
 * `ACTIVE -retire-> RETIRED` (PE-7(b); D8): a reason, and PE-7 must still hold for the remaining
 * `ACTIVE` versions (retiring the version that covered a combined scope is refused). The window is
 * left as stored.
 */
export function retire(
  version: PolicyVersionAggregate,
  input: RetireInput,
  options: LifecycleActorOptions = {},
): PolicyVersionTransition {
  const { actor, after, at } = begin('retire', version, input.actor, input.at, options);
  const reason = transitionReason(input.reason);
  const active = otherActive(version, input.active);
  const remaining = active.map(scopeWindow);
  scopeConflicts([...remaining, scopeWindow(version)], remaining, at);
  return transition(
    [{ ...unchanged(version), state: after, stateChangedAt: at, retiredAt: at }],
    transitionRecord(version, {
      operation: 'retire',
      before: version.state,
      after,
      reason,
      actor,
      at,
    }),
  );
}

/**
 * `DRAFT`, `VALIDATED` or `APPROVED -abandon-> RETIRED`: a reason, and the version was never
 * `ACTIVE`. Abandoning cannot change the `ACTIVE` set, so PE-7 is not read.
 */
export function abandon(
  version: PolicyVersionAggregate,
  input: { readonly actor: unknown; readonly at: Date; readonly reason: unknown },
  options: LifecycleActorOptions = {},
): PolicyVersionTransition {
  const { actor, after, at } = begin('abandon', version, input.actor, input.at, options);
  if (version.activatedAt !== null) {
    throw new AppError(POLICY_VERSION_TRANSITION_INVALID, {
      details: { from: version.state, operation: 'abandon' },
    });
  }
  const reason = transitionReason(input.reason);
  return transition(
    [{ ...unchanged(version), state: after, stateChangedAt: at, retiredAt: at }],
    transitionRecord(version, {
      operation: 'abandon',
      before: version.state,
      after,
      reason,
      actor,
      at,
    }),
  );
}
