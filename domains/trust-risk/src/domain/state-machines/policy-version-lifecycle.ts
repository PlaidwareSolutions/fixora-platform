import type { AppEnvironment } from '@fixora/platform-config';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { SystemActorRegistry } from '@fixora/platform-events';
import type { Logger, Telemetry } from '@fixora/platform-observability';

import type { PolicyDefinitionRepository } from '../aggregates/policy-definition-repository.js';
import {
  type PolicyVersionAggregate,
  newPolicyVersionDraft,
} from '../aggregates/policy-version.js';
import type {
  ExpectedPolicyVersion,
  PolicyVersionChanges,
  PolicyVersionRepository,
} from '../aggregates/policy-version-repository.js';
import { POLICY_DEFINITION_NOT_FOUND, POLICY_VERSION_NOT_FOUND } from '../errors/risk-errors.js';
import { isUuid, validDate } from '../value-objects/identifiers.js';
import { type LifecycleActorOptions, permittedActor } from './actor-permissions.js';
import { type RefusalContext, refusalRecorder } from './lifecycle-metrics.js';
import type { DeclaredPolicy } from './policy-values.js';
import type { PolicyVersionOperation } from './policy-version-state-machine.js';
import * as transitions from './policy-version-transitions.js';
import type { PolicyVersionTransition, TransitionRecord } from './policy-version-transitions.js';

/**
 * The persistence of a `PolicyVersion` transition (FIX-RISK-003 decisions D9, D14 and D15): the
 * one sequence every FIX-RISK-002 lifecycle command calls, inside the caller's `Transaction`. Each
 * method checks the actor (D11) before any read, loads the version (`POLICY_VERSION_NOT_FOUND`),
 * refuses a loaded version different from the expected one with the platform `VERSION_CONFLICT`
 * before any write, and for `activate` and `retire` serialises the policy's lifecycle
 * (`serialiseLifecycle`), reloads the target, checks the expected version again and reads the
 * policy's `ACTIVE` versions; then it runs the pure transition of `policy-version-transitions.ts`,
 * applies its ordered writes through `save` (or `replaceDraftConditions`, or `createDraft`) and
 * returns the saved version and the frozen `TransitionRecord` for the audit row (PE-20).
 *
 * The module holds no repository and imports no infrastructure: the repositories come in `deps`,
 * typed by the domain interfaces, so only a module that imports the PostgreSQL write repository
 * can change a version's state (ADR-0010 PE-12; hand-off H-6). No audit row, outbox event,
 * permission check or idempotency key is written or read here (FIX-RISK-002, FIX-RISK-005). Every
 * refusal is logged once at `warn` and counted (`lifecycle-metrics.ts`); a serialization or
 * availability failure passes through unchanged and uncounted.
 */

export interface PolicyVersionLifecycleDeps {
  readonly definitions: PolicyDefinitionRepository;
  readonly versions: PolicyVersionRepository;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The system-actor registry actors are checked against; defaults to `SYSTEM_ACTORS`. */
  readonly systemActors?: SystemActorRegistry;
  /** Ids of the system actors that may retire a version; empty by default (D11, H-5). */
  readonly retireSystemActors?: readonly string[];
}

/** What a lifecycle method returns: the saved target version and the record for the audit row. */
export interface PolicyVersionLifecycleResult {
  readonly version: PolicyVersionAggregate;
  readonly record: TransitionRecord;
}

export interface CreateDraftInput {
  /** The policies declared in code (`definePolicy`); the name must be one of them. */
  readonly declared: readonly DeclaredPolicy[];
  readonly policyName: string;
  /** A scope input, checked with `PolicyScope.create` (PE-2). */
  readonly scope: unknown;
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly effectiveFrom?: Date | null;
  readonly effectiveTo?: Date | null;
  readonly createdBy: unknown;
  readonly at: Date;
}

export interface RollbackInput {
  /** The version whose scope and values the new draft copies; it is never changed (PE-13). */
  readonly sourceId: string;
  readonly createdBy: unknown;
  readonly at: Date;
}

interface VersionedInput {
  readonly expected: ExpectedPolicyVersion;
  readonly at: Date;
}

export interface EditDraftInput extends VersionedInput {
  readonly actor: unknown;
  readonly conditions: unknown;
}

export interface ValidateInput extends VersionedInput {
  readonly actor: unknown;
  /** The code definition of the version's policy (PE-15). */
  readonly definition: DeclaredPolicy;
}

export interface ApproveVersionInput extends VersionedInput {
  readonly approver: unknown;
  readonly reason: unknown;
  readonly environment: AppEnvironment;
  /** True only when the approver is the sole `ACTIVE` holder of the approve permission (OD-0010-1). */
  readonly approverIsSoleHolder: boolean;
}

export interface ActivateVersionInput extends VersionedInput {
  readonly actor: unknown;
  readonly reason: unknown;
  readonly effectiveFrom?: Date | undefined;
  readonly effectiveTo?: Date | null | undefined;
  /** The deployment environment (founder round 25: TEST_ values only in Development and Staging). */
  readonly environment: AppEnvironment;
}

export interface RetireVersionInput extends VersionedInput {
  readonly actor: unknown;
  readonly reason: unknown;
}

export interface AbandonVersionInput extends VersionedInput {
  readonly actor: unknown;
  readonly reason: unknown;
}

export interface PolicyVersionLifecycle {
  /** `(none) -create-> DRAFT`: `POLICY_NOT_DECLARED`, then `POLICY_DEFINITION_NOT_FOUND`. */
  createDraft(tx: Transaction, input: CreateDraftInput): Promise<PolicyVersionLifecycleResult>;
  /** A rollback: a new draft with the source's scope and values (PE-13); the source is untouched. */
  rollback(tx: Transaction, input: RollbackInput): Promise<PolicyVersionLifecycleResult>;
  editDraft(tx: Transaction, input: EditDraftInput): Promise<PolicyVersionLifecycleResult>;
  validate(tx: Transaction, input: ValidateInput): Promise<PolicyVersionLifecycleResult>;
  approve(tx: Transaction, input: ApproveVersionInput): Promise<PolicyVersionLifecycleResult>;
  activate(tx: Transaction, input: ActivateVersionInput): Promise<PolicyVersionLifecycleResult>;
  retire(tx: Transaction, input: RetireVersionInput): Promise<PolicyVersionLifecycleResult>;
  abandon(tx: Transaction, input: AbandonVersionInput): Promise<PolicyVersionLifecycleResult>;
}

const OWNER = 'createPolicyVersionLifecycle';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasMethods(value: unknown, names: readonly string[]): boolean {
  return isRecord(value) && names.every((name) => typeof value[name] === 'function');
}

/** A well-formed expected version, or a `TypeError` before any statement. */
function expectedVersion(value: unknown): ExpectedPolicyVersion {
  if (!isRecord(value) || !isUuid(value.id)) {
    throw new TypeError('expected must be { id: uuid, version: positive integer }');
  }
  const { version } = value;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new TypeError('expected must be { id: uuid, version: positive integer }');
  }
  return Object.freeze({ id: value.id.toLowerCase(), version });
}

/** The platform `VERSION_CONFLICT`, with the version the record has now, as `versionedUpdate` raises it. */
function checkExpected(loaded: PolicyVersionAggregate, expected: ExpectedPolicyVersion): void {
  if (loaded.version !== expected.version) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: loaded.version } });
  }
}

/**
 * Builds the lifecycle over the repositories it is given. A missing repository, logger or
 * telemetry is a `TypeError` at construction.
 */
export function createPolicyVersionLifecycle(
  deps: PolicyVersionLifecycleDeps,
): PolicyVersionLifecycle {
  if (!isRecord(deps)) throw new TypeError(`${OWNER}: deps must be an object`);
  if (!hasMethods(deps.definitions, ['findByName'])) {
    throw new TypeError(`${OWNER}: definitions must be a PolicyDefinitionRepository`);
  }
  if (
    !hasMethods(deps.versions, [
      'createDraft',
      'replaceDraftConditions',
      'load',
      'listByPolicyAndState',
      'save',
      'serialiseLifecycle',
    ])
  ) {
    throw new TypeError(`${OWNER}: versions must be a PolicyVersionRepository`);
  }
  const recorder = refusalRecorder(OWNER, deps.logger, deps.telemetry);
  const { definitions, versions } = deps;
  const options: LifecycleActorOptions = Object.freeze({
    ...(deps.systemActors === undefined ? {} : { registry: deps.systemActors }),
    retireSystemActors: Object.freeze([...(deps.retireSystemActors ?? [])]),
  });

  async function load(
    tx: Transaction,
    id: string,
    context: RefusalContext,
  ): Promise<PolicyVersionAggregate> {
    const version = await versions.load(tx, id);
    if (version === undefined) throw new AppError(POLICY_VERSION_NOT_FOUND);
    context.policy_name = version.policyName;
    return version;
  }

  /** Applies the ordered writes and returns the saved target. */
  async function apply(
    tx: Transaction,
    target: string,
    changes: readonly PolicyVersionChanges[],
  ): Promise<PolicyVersionAggregate> {
    let saved: PolicyVersionAggregate | undefined;
    for (const change of changes) {
      const result = await versions.save(tx, change);
      if (change.id === target) saved = result;
    }
    if (saved === undefined) throw new TypeError('a transition must change its target version');
    return saved;
  }

  function result(
    version: PolicyVersionAggregate,
    record: TransitionRecord,
  ): PolicyVersionLifecycleResult {
    return Object.freeze({ version, record });
  }

  /**
   * The shared sequence of the transitions that change a stored version: the actor, the expected
   * version's form, the load, the expected-version check, then (for `activate` and `retire`) the
   * serialisation, the reload, the second check and the `ACTIVE` read; then the pure transition
   * and its ordered writes.
   */
  function versioned<I extends VersionedInput>(
    operation: Exclude<PolicyVersionOperation, 'create' | 'edit'>,
    actorOf: (input: I) => unknown,
    serialise: boolean,
    run: (
      version: PolicyVersionAggregate,
      input: I,
      active: readonly PolicyVersionAggregate[],
    ) => PolicyVersionTransition,
  ) {
    return (tx: Transaction, input: I): Promise<PolicyVersionLifecycleResult> => {
      const context: RefusalContext = {};
      return recorder.observe(operation, context, async () => {
        permittedActor(operation, actorOf(input), options);
        const expected = expectedVersion(input.expected);
        context.policy_version_id = expected.id;
        validDate(input.at, 'at');
        let version = await load(tx, expected.id, context);
        checkExpected(version, expected);
        let active: readonly PolicyVersionAggregate[] = [];
        if (serialise) {
          await versions.serialiseLifecycle(tx, version.policyDefinitionId);
          version = await load(tx, expected.id, context);
          checkExpected(version, expected);
          active = await versions.listByPolicyAndState(tx, version.policyDefinitionId, ['ACTIVE']);
        }
        const { changes, record } = run(version, input, active);
        return result(await apply(tx, version.id, changes), record);
      });
    };
  }

  return Object.freeze({
    createDraft(tx: Transaction, input: CreateDraftInput): Promise<PolicyVersionLifecycleResult> {
      const context: RefusalContext = {};
      return recorder.observe('create', context, async () => {
        const { definition, createdBy } = transitions.guardCreate(
          { declared: input.declared, policyName: input.policyName, createdBy: input.createdBy },
          options,
        );
        context.policy_name = definition.name;
        const at = validDate(input.at, 'at');
        const stored = await definitions.findByName(tx, definition.name);
        if (stored === undefined) throw new AppError(POLICY_DEFINITION_NOT_FOUND);
        const draft = newPolicyVersionDraft(
          {
            policyDefinitionId: stored.id,
            scope: input.scope,
            conditions: input.conditions,
            effectiveFrom: input.effectiveFrom ?? null,
            effectiveTo: input.effectiveTo ?? null,
            createdBy,
          },
          options.registry,
        );
        const version = await versions.createDraft(tx, draft);
        context.policy_version_id = version.id;
        return result(version, transitions.draftCreated(version, at));
      });
    },

    rollback(tx: Transaction, input: RollbackInput): Promise<PolicyVersionLifecycleResult> {
      const context: RefusalContext = {};
      return recorder.observe('create', context, async () => {
        permittedActor('create', input.createdBy, options);
        if (!isUuid(input.sourceId)) throw new TypeError('sourceId must be a uuid');
        context.policy_version_id = input.sourceId.toLowerCase();
        const at = validDate(input.at, 'at');
        const source = await load(tx, input.sourceId.toLowerCase(), context);
        const draft = transitions.rollbackDraft(source, { createdBy: input.createdBy }, options);
        const version = await versions.createDraft(tx, draft);
        context.policy_version_id = version.id;
        return result(version, transitions.draftCreated(version, at));
      });
    },

    editDraft(tx: Transaction, input: EditDraftInput): Promise<PolicyVersionLifecycleResult> {
      const context: RefusalContext = {};
      return recorder.observe('edit', context, async () => {
        permittedActor('edit', input.actor, options);
        const expected = expectedVersion(input.expected);
        context.policy_version_id = expected.id;
        const version = await load(tx, expected.id, context);
        checkExpected(version, expected);
        const edit = transitions.editDraft(
          version,
          { actor: input.actor, at: input.at, conditions: input.conditions },
          options,
        );
        const saved = await versions.replaceDraftConditions(tx, edit.expected, edit.conditions);
        return result(saved, edit.record);
      });
    },

    validate: versioned<ValidateInput>(
      'validate',
      (input) => input.actor,
      false,
      (version, input) =>
        transitions.validate(
          version,
          { actor: input.actor, at: input.at, definition: input.definition },
          options,
        ),
    ),

    approve: versioned<ApproveVersionInput>(
      'approve',
      (input) => input.approver,
      false,
      (version, input) =>
        transitions.approve(
          version,
          {
            approver: input.approver,
            at: input.at,
            reason: input.reason,
            environment: input.environment,
            approverIsSoleHolder: input.approverIsSoleHolder,
          },
          options,
        ),
    ),

    activate: versioned<ActivateVersionInput>(
      'activate',
      (input) => input.actor,
      true,
      (version, input, active) =>
        transitions.activate(
          version,
          {
            actor: input.actor,
            at: input.at,
            reason: input.reason,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo,
            active,
            environment: input.environment,
          },
          options,
        ),
    ),

    retire: versioned<RetireVersionInput>(
      'retire',
      (input) => input.actor,
      true,
      (version, input, active) =>
        transitions.retire(
          version,
          { actor: input.actor, at: input.at, reason: input.reason, active },
          options,
        ),
    ),

    abandon: versioned<AbandonVersionInput>(
      'abandon',
      (input) => input.actor,
      false,
      (version, input) =>
        transitions.abandon(
          version,
          { actor: input.actor, at: input.at, reason: input.reason },
          options,
        ),
    ),
  });
}
