import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { PermissionDefinition } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { Outbox } from '@fixora/platform-outbox';
import { type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import type {
  Counter,
  InstrumentDefinition,
  LogFields,
  Logger,
  Telemetry,
} from '@fixora/platform-observability';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import type { PolicyVersionRepository } from '../../domain/aggregates/policy-version-repository.js';
import type { RetentionHoldAggregate } from '../../domain/aggregates/retention-hold.js';
import { POLICY_VERSION_VALUES_INVALID } from '../../domain/errors/risk-errors.js';
import type { LifecycleActorOptions } from '../../domain/state-machines/actor-permissions.js';
import {
  COMMAND_FAILED,
  POLICY_VERSION_RETIRED_COUNT,
} from '../../domain/state-machines/lifecycle-metrics.js';
import {
  type PolicyVersionLifecycle,
  createPolicyVersionLifecycle,
} from '../../domain/state-machines/policy-version-lifecycle.js';
import type { TransitionRecord } from '../../domain/state-machines/policy-version-transitions.js';
import {
  type DeclaredPolicies,
  isDeclaredPolicies,
} from '../../domain/value-objects/declared-policies.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import type { TrustRiskResourceType } from './permissions.js';

/**
 * What every Trust & Risk command and query shares (FIX-RISK-002 decisions D2, D5 and D19): the
 * descriptor shape, the injected clock and audit writer, the test-only system-actor override, the
 * one `trust_risk.command` log line per outcome and the `trust_risk.command.failed` counter, and
 * the audit summaries and DTOs. A command never opens, commits or rolls back a transaction (the
 * route's pipeline does, FIX-API-003 D2) and never authorizes (the route does, with the
 * descriptor's permission and resource; ADR-0011 S5). `ActivatePolicyVersion` and
 * `RetirePolicyVersion` append their canonical event to the outbox in the caller's transaction,
 * after the state change and the audit row (FIX-RISK-004 D4; ADR-0010 PE-20).
 */

export const TRUST_RISK_DOMAIN = 'trust-risk';

/** The fixed message of the one line each command or query writes per outcome (D19). */
export const COMMAND_LOG_MESSAGE = 'trust_risk.command';

/** The resource a route authorizes a command or query against. */
export interface CommandResource {
  readonly type: TrustRiskResourceType;
  readonly id: string;
}

/**
 * A command or query (D2): its operation name, the permission the route authorizes with, the
 * resource of the request (`undefined` where the permission has no resource type, D3) and the
 * handler that runs inside the route's transaction.
 */
export interface TrustRiskOperation<I, O> {
  readonly name: string;
  readonly permission: PermissionDefinition;
  resource(input: I): CommandResource | undefined;
  handle(tx: Transaction, input: I): Promise<O>;
}

/** Writes one audit row in the caller's transaction; `recordAuditEvent` in production. */
export type AuditWriter = (tx: Transaction, input: AuditEventInput) => Promise<unknown>;

/**
 * Test-only (D5): a system-actor registry that replaces `SYSTEM_ACTORS`, and the registry keys of
 * the system actors that may retire a version (PE-16). Production compositions pass none, and no
 * system actor may retire until FIX-RISK-004 registers the effective-date job and lists it in
 * `RETIRE_SYSTEM_ACTOR_KEYS` (FIX-RISK-003 hand-off H-5).
 */
export interface TestSystemActors {
  readonly registry: SystemActorRegistry;
  readonly keys: readonly string[];
  /** The registry keys of the system actors that may call `EvaluatePolicy`; none by default. */
  readonly evaluateKeys?: readonly string[];
}

/**
 * The registry key of the `PolicyEffectiveDateActivation` job's system actor (FIX-RISK-004 D6;
 * ADR-0010 PE-16; ADR-0012), appended to `contracts/schemas/system-actors.json` by FIX-RISK-004.
 */
export const POLICY_EFFECTIVE_DATE_ACTOR_KEY = 'trust-risk.policy-effective-date-activation';

/**
 * The registry keys of the system actors that may retire a version: exactly the PE-16 job's
 * (FIX-RISK-004 D6, closing FIX-RISK-003 hand-off H-5). `RetirePolicyVersion` accepts no other
 * system actor, only with `EFFECTIVE_WINDOW_CLOSED` and only once the version's window has closed.
 */
export const RETIRE_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([
  POLICY_EFFECTIVE_DATE_ACTOR_KEY,
]);

/**
 * The registry key of the requirement-set read's system actor (FIX-RISK-013 D-7; ADR-0012 R4),
 * appended to `contracts/schemas/system-actors.json`. The read evaluates the technician compliance
 * policy on behalf of Marketplace Supply's eligibility evaluation.
 */
export const COMPLIANCE_REQUIREMENTS_ACTOR_KEY = 'trust-risk.compliance-requirements';

/**
 * The registry keys of the system actors `EvaluatePolicy` admits (ADR-0012: the operation names
 * which system actors may invoke it): the requirement-set read's (FIX-RISK-013 D-7, closing
 * FIX-RISK-002 hand-off H-14), Fulfillment's matching job (FIX-FUL-002), Growth's two recipient
 * jobs (FIX-GROW-004 D-12: the promotional-frequency policy, OD-W9-05) and Commerce's payout
 * evaluation (G-COM-004-11: the payout release policy). Any other system actor is
 * `RISK_ACTOR_NOT_PERMITTED`.
 */
export const EVALUATE_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([
  COMPLIANCE_REQUIREMENTS_ACTOR_KEY,
  // FIX-FUL-002: the matching job's policy evaluations (offer rules, booking, eligibility freshness)
  'fulfillment.matching-job',
  // FIX-GROW-004 D-12: the frequency policy of EvaluateRecipient and RequestCampaignSend
  'growth.evaluate-campaign-audience',
  'growth.process-campaign-recipients',
  // G-COM-004-11 (FIX-COM-002 Part 9): EvaluatePayouts reads the payout release rule, no other policy
  'commerce.reconcile-payments',
]);

/**
 * The registry key of the `SAFETY_ESCALATED` consumer's system actor (FIX-RISK-006 D-8; ADR-0012
 * R4), appended to `contracts/schemas/system-actors.json`. `RecordRiskFinding` accepts no other
 * system actor.
 */
export const SAFETY_ESCALATED_ACTOR_KEY = 'trust-risk.safety-escalated';

/**
 * The registry key of the `CREDENTIAL_EXPIRED` consumer's system actor (FIX-RISK-010 D-13; ADR-0012
 * R4), appended to `contracts/schemas/system-actors.json`. `CreateEligibilityBlock` accepts no other
 * system actor, and it admits this one only for the two credential reason codes.
 */
export const CREDENTIAL_EXPIRED_ACTOR_KEY = 'trust-risk.credential-expired';

/**
 * The registry key of the three Commerce payment consumers' system actor (FIX-RISK-011 D-7; ADR-0012
 * R4), appended to `contracts/schemas/system-actors.json`. It records the payment facts and the fraud
 * signals RiskSignalEvaluation derives from them, and nothing else.
 */
export const FRAUD_SIGNALS_ACTOR_KEY = 'trust-risk.fraud-signals';

/** The dependencies every command and query takes. */
export interface CommandDeps {
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** The command clock; the system clock by default. Read once per command. */
  readonly clock?: () => Date;
  /** The audit writer; `recordAuditEvent` by default. Tests inject a failing or capturing one. */
  readonly audit?: AuditWriter;
  readonly systemActors?: TestSystemActors;
}

/** What a command or query may add to its log line: closed, non-personal facts only. */
export interface CommandLogContext {
  policy_name?: string;
  policy_version_id?: string;
  hold_id?: string;
  /** A finding's id, its closed kind and severity token, and whether the call replayed (FIX-RISK-006). */
  finding_id?: string;
  finding_kind?: string;
  finding_severity?: string;
  replayed?: boolean;
  /** An eligibility block's id and its closed reason code (FIX-RISK-010). */
  block_id?: string;
  block_reason_code?: string;
  /** An incident's id (FIX-RISK-007); never its reason code or work order. */
  incident_id?: string;
  /** A complaint's id (FIX-RISK-008); never its category code or work order. */
  complaint_id?: string;
  /** A claim's id (FIX-RISK-009); never its outcome code or work order. */
  claim_id?: string;
  /** A manual override's id and closed kind (FIX-RISK-012). */
  override_id?: string;
  override_kind?: string;
  /** A recorded payment fact's closed kind (FIX-RISK-011); never a work order or payment id. */
  fact_kind?: string;
  outcome?: string;
}

export interface CommandRuntime {
  readonly logger: Logger;
  /** The clock, read once; a clock that returns no valid `Date` is a `TypeError`. */
  now(): Date;
  readonly audit: AuditWriter;
  /** The test registry, or `undefined` for `SYSTEM_ACTORS`. */
  readonly registry: SystemActorRegistry | undefined;
  /** The actor options of the FIX-RISK-003 lifecycle units. */
  readonly actorOptions: LifecycleActorOptions;
  /** The lower-cased ids of the system actors `EvaluatePolicy` admits. */
  readonly evaluateSystemActors: readonly string[];
  /**
   * Runs one command or query, writes its `trust_risk.command` line (info `ok`, warn `refused` for
   * a non-retryable `AppError`, error `failed` otherwise) and counts a refusal or failure on
   * `failures` with `error_code` (and `command` where it declares one); the outcome is returned or rethrown unchanged, and a
   * failing logger or telemetry never changes it.
   */
  observe<T>(operation: string, context: CommandLogContext, work: () => Promise<T>): Promise<T>;
}

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** The closed code of a failure: an `AppError`'s code, else the error's class name, else `unknown`. */
export function errorCodeOf(error: unknown): string {
  if (isAppError(error)) return error.code;
  try {
    if (error instanceof Error && ERROR_NAME.test(error.name)) return error.name;
  } catch {
    // a hostile value is described as unknown
  }
  return 'unknown';
}

function isLogger(value: unknown): value is Logger {
  return (
    isRecord(value) &&
    typeof value.child === 'function' &&
    typeof value.info === 'function' &&
    typeof value.warn === 'function' &&
    typeof value.error === 'function'
  );
}

/** The lower-cased ids of the registry keys; a key the registry does not hold is a `TypeError`. */
function retireActorIds(
  registry: SystemActorRegistry | undefined,
  keys: readonly string[],
): readonly string[] {
  return Object.freeze(keys.map((key) => systemActorId(key, registry)));
}

/**
 * Checks the shared dependencies and builds the runtime of one command or query. A missing logger
 * or telemetry, a clock or audit writer that is not a function, or a malformed `systemActors` is a
 * `TypeError` at construction. `failures` is the counter refusals and failures are added to
 * (`trust_risk.command.failed` by default).
 */
export function commandRuntime(
  deps: CommandDeps,
  owner: string,
  failures: InstrumentDefinition = COMMAND_FAILED,
): CommandRuntime {
  if (!isRecord(deps)) throw new TypeError(`${owner}: deps must be an object`);
  if (!isLogger(deps.logger)) throw new TypeError(`${owner}: deps.logger must be a Logger`);
  const { telemetry } = deps;
  if (!isRecord(telemetry) || typeof telemetry.counter !== 'function') {
    throw new TypeError(`${owner}: deps.telemetry must be a Telemetry`);
  }
  const clock = deps.clock ?? (() => new Date());
  if (typeof clock !== 'function') throw new TypeError(`${owner}: deps.clock must be a function`);
  const audit = deps.audit ?? recordAuditEvent;
  if (typeof audit !== 'function') throw new TypeError(`${owner}: deps.audit must be a function`);
  const { systemActors } = deps;
  if (
    systemActors !== undefined &&
    (!isRecord(systemActors) ||
      !isRecord(systemActors.registry) ||
      !Array.isArray(systemActors.registry.entries) ||
      !Array.isArray(systemActors.keys) ||
      (systemActors.evaluateKeys !== undefined && !Array.isArray(systemActors.evaluateKeys)))
  ) {
    throw new TypeError(`${owner}: deps.systemActors must be { registry, keys, evaluateKeys? }`);
  }
  const registry = systemActors?.registry;
  const actorOptions: LifecycleActorOptions = Object.freeze({
    ...(registry === undefined ? {} : { registry }),
    retireSystemActors: retireActorIds(registry, systemActors?.keys ?? RETIRE_SYSTEM_ACTOR_KEYS),
  });
  const evaluateSystemActors = retireActorIds(
    registry,
    // a test registry replaces the production registry, so the production keys do not apply to it
    systemActors?.evaluateKeys ?? (registry === undefined ? EVALUATE_SYSTEM_ACTOR_KEYS : []),
  );
  const logger = deps.logger.child({ domain: TRUST_RISK_DOMAIN });
  const counter: Counter = telemetry.counter(failures);
  const withCommand = failures.labels.includes('command');

  function line(level: 'info' | 'warn' | 'error', fields: LogFields): void {
    try {
      logger[level](COMMAND_LOG_MESSAGE, fields);
    } catch {
      // the log never changes an outcome
    }
  }

  return Object.freeze({
    logger,
    now(): Date {
      const at: unknown = clock();
      if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
        throw new TypeError(`${owner}: deps.clock must return a valid Date`);
      }
      return new Date(at.getTime());
    },
    audit,
    registry,
    actorOptions,
    evaluateSystemActors,
    async observe<T>(
      operation: string,
      context: CommandLogContext,
      work: () => Promise<T>,
    ): Promise<T> {
      try {
        const result = await work();
        line('info', { operation, result: 'ok', ...context });
        return result;
      } catch (error) {
        const code = errorCodeOf(error);
        const refused = isAppError(error) && !error.retryable;
        line(refused ? 'warn' : 'error', {
          operation,
          result: refused ? 'refused' : 'failed',
          error_code: code,
          ...context,
        });
        try {
          counter.add(
            1,
            withCommand ? { command: operation, error_code: code } : { error_code: code },
          );
        } catch {
          // telemetry never changes an outcome
        }
        throw error;
      }
    },
  });
}

/** A route-supplied identifier: a uuid, lower-cased; anything else is a `TypeError` naming `field`. */
export function inputId(value: unknown, field: string, owner: string): string {
  if (!isUuid(value)) throw new TypeError(`${owner}: ${field} must be a uuid`);
  return value.toLowerCase();
}

/** A route-supplied expected version: a positive safe integer, else a `TypeError`. */
export function inputVersion(value: unknown, owner: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${owner}: expectedVersion must be a positive integer`);
  }
  return value;
}

/** The input object, or a `TypeError`. */
export function inputRecord(value: unknown, owner: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new TypeError(`${owner}: input must be an object`);
  }
  return value;
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

/** A policy version as a command returns it: identifiers, state, version and window, no values. */
export interface PolicyVersionDto {
  readonly id: string;
  readonly policyName: string;
  /** `v<n>`. */
  readonly policyVersion: string;
  readonly state: PolicyVersionAggregate['state'];
  /** The optimistic-concurrency version the next transition expects. */
  readonly version: number;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
}

export function policyVersionDto(version: PolicyVersionAggregate): PolicyVersionDto {
  return Object.freeze({
    id: version.id,
    policyName: version.policyName,
    policyVersion: version.label,
    state: version.state,
    version: version.version,
    effectiveFrom: iso(version.effectiveFrom),
    effectiveTo: iso(version.effectiveTo),
  });
}

/** A retention hold as a command returns it: no subject, reason or actor. */
export interface RetentionHoldDto {
  readonly id: string;
  readonly kind: RetentionHoldAggregate['kind'];
  readonly state: RetentionHoldAggregate['state'];
  readonly version: number;
  readonly placedAt: string;
}

export function retentionHoldDto(hold: RetentionHoldAggregate): RetentionHoldDto {
  return Object.freeze({
    id: hold.id,
    kind: hold.kind,
    state: hold.state,
    version: hold.version,
    placedAt: hold.placedAt.toISOString(),
  });
}

/**
 * The audit row of a policy version transition (D5; ADR-0010 PE-20): the actor, the permission key
 * as action, the version as resource, the reason where the transition takes one, and `before` and
 * `after` summaries `{ state, operation, policyName, policyVersion }` plus `extra` on `after`. No
 * value, context, subject or personal data.
 */
export function versionAudit(
  action: string,
  record: TransitionRecord,
  extra: JsonObject = {},
): AuditEventInput {
  const names = { policyName: record.policyName, policyVersion: record.policyVersion };
  return {
    actor: { type: record.actor.type, id: record.actor.id },
    action,
    resource: { type: 'policy_version', id: record.versionId },
    ...(record.reason === null ? {} : { reason: record.reason }),
    ...(record.before === null ? {} : { before: { state: record.before, ...names } }),
    after: { state: record.after, operation: record.operation, ...names, ...extra },
  };
}

/** The dependencies of a policy version lifecycle command. */
export interface PolicyCommandDeps extends CommandDeps {
  /** The declared policies (D7), from `createDeclaredPolicies`. */
  readonly declared: DeclaredPolicies;
  /**
   * Test-only: the version repository the lifecycle writes through, a fault-injecting wrapper over
   * the PostgreSQL one. Each lifecycle command module imports the PostgreSQL write repository itself
   * as its default (D2), so no composition module needs it (ADR-0010 PE-12; D16).
   */
  readonly versions?: PolicyVersionRepository;
}

/** The dependencies of a command that publishes a canonical event (FIX-RISK-004 D4). */
export interface EventCommandDeps extends PolicyCommandDeps {
  /**
   * The transactional outbox (`createOutbox` of `@fixora/platform-outbox` over the loaded event
   * contracts). Required: a composition without one is a `TypeError` at construction, so an event
   * can never be silently dropped.
   */
  readonly outbox: Outbox;
}

/** The checked outbox of an event-publishing command, or a `TypeError`. */
export function outboxOf(deps: { readonly outbox?: unknown }, owner: string): Outbox {
  const outbox: unknown = isRecord(deps) ? deps.outbox : undefined;
  if (!isRecord(outbox) || typeof outbox.append !== 'function') {
    throw new TypeError(`${owner}: deps.outbox must be an Outbox`);
  }
  return outbox as unknown as Outbox;
}

/**
 * Counts one retirement on `trust_risk.policy_version.retired` by path (D11, review finding R3);
 * a failing telemetry never changes the outcome. Called only after the retiring transaction has
 * committed, never inside it, so the count can never outlive a rollback: the job counts
 * `path=window` after each version's commit, and the FIX-RISK-005 route counts `path=command` after
 * its request transaction commits (hand-off H-3).
 */
export function countRetired(telemetry: Telemetry, path: 'command' | 'window'): void {
  try {
    telemetry.counter(POLICY_VERSION_RETIRED_COUNT).add(1, { path });
  } catch {
    // telemetry never changes an outcome
  }
}

/** The checked declared set of a policy command, or a `TypeError`. */
export function declaredOf(
  deps: { readonly declared: DeclaredPolicies },
  owner: string,
): DeclaredPolicies {
  if (!isRecord(deps) || !isDeclaredPolicies(deps.declared)) {
    throw new TypeError(`${owner}: deps.declared must come from createDeclaredPolicies`);
  }
  return deps.declared;
}

/**
 * Refuses a version that holds a value its policy allows no version to hold (`wrongValues`; ADR-0010
 * PE-15 as amended 2026-12-29). Every step towards use asks, not validation alone: a version that was
 * validated or approved before its policy declared the check is stopped too. Retiring never asks, so
 * such a version can always be taken out of use. The refusal undoes the step with the caller's
 * transaction.
 */
export function refuseWrongValues(
  declared: DeclaredPolicies,
  { policyName, conditions }: Pick<PolicyVersionAggregate, 'policyName' | 'conditions'>,
): void {
  const wrong = declared.get(policyName)?.wrongValues?.(conditions) ?? [];
  if (wrong.length === 0) return;
  throw new AppError(POLICY_VERSION_VALUES_INVALID, {
    details: { reason: 'value-not-allowed', parameters: Object.freeze([...wrong]) },
  });
}

/**
 * The FIX-RISK-003 lifecycle a policy command calls (D2): over the definition repository and
 * `versions` (the injected test wrapper, else the module's PostgreSQL write repository), with the
 * runtime's actor options.
 */
export function policyLifecycle(
  deps: PolicyCommandDeps,
  runtime: CommandRuntime,
  versions: PolicyVersionRepository,
): PolicyVersionLifecycle {
  return createPolicyVersionLifecycle({
    definitions: policyDefinitionRepository,
    versions: deps.versions ?? versions,
    logger: runtime.logger,
    telemetry: deps.telemetry,
    ...(runtime.registry === undefined ? {} : { systemActors: runtime.registry }),
    retireSystemActors: runtime.actorOptions.retireSystemActors ?? [],
  });
}

/** `{ systemActors }` for a repository factory: the test registry, or nothing for production. */
export function repositoryOptions(runtime: CommandRuntime): {
  readonly systemActors?: SystemActorRegistry;
} {
  return runtime.registry === undefined ? {} : { systemActors: runtime.registry };
}
