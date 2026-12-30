import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import { MAX_VERSION, type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import {
  type Counter,
  type LogFields,
  type Logger,
  type Telemetry,
  defineCounter,
} from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { PrivacyExportStorage } from '@fixora/platform-storage';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import {
  IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
  IDENTITY_REASON_REQUIRED,
  IDENTITY_REQUEST_INVALID,
  IDENTITY_USER_VERSION_CONFLICT,
} from '../../domain/errors/identity-errors.js';
import { isReason } from '../../domain/state-machines/account.js';
import { isUuid, isVersionIdentifier } from '../../domain/value-objects/identifiers.js';
import { WORDING_NOT_FOR_RELEASE } from '../../domain/value-objects/voice-input-wording.draft.js';
import type { IdentityStore } from './store.js';

/**
 * What every Customer & Identity command shares (FIX-ID-002 decisions D6, D10 and D14): the
 * closed-body validation, the refusal and version-conflict mapping, the audit write in the
 * caller's transaction, the system-actor check, and the outcome counter and domain log line. A
 * command never opens, commits or rolls back a transaction, never authorises (the route's `access`
 * declaration did, ADR-0011 S5). Since FIX-ID-004 (D6) each command appends its events through
 * `appendCommandEvents` (`identity-events.ts`) after its audit row, from the `event` facts it returns.
 */

export const DOMAIN = 'customer-identity';

/** The outcome counter (D14): business counts by operation, result, error code and consent type. */
export const IDENTITY_COMMANDS_COUNTER = defineCounter({
  name: 'identity.commands',
  unit: '1',
  description:
    'Customer & Identity command outcomes (FIX-ID-002 D14): registrations, households, consents by type, closures and every refusal by error code.',
  labels: ['operation', 'result', 'error_code', 'consent_type'],
});

/** The acting User, resolved by the pipeline from the verified identity (D4). */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/** A registered system actor (ADR-0012 R4), by its registry `actor_id`. */
export interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

/** The operations a system actor may invoke, each with the registry keys it names (D10). */
export type SystemOperation =
  | 'VerifyUser'
  | 'GrantPropertyAccess'
  | 'EraseUser'
  // FIX-ID-008 (plan D-4): no production key until OD-ID-008-01 names a verifier
  | 'VerifyContactAddress'
  // FIX-ENG-007 (hand-off H-4 item 3): Engagement's opt-out forward job only
  | 'RecordMarketingOptOut';

/**
 * Test-only (D10): a registry and per-operation keys that replace the production ones, in the
 * manner of FIX-DATA-007's `createHttpIdempotencyRetention({ registry })`. Production compositions
 * pass neither, and the operation's own key list over `SYSTEM_ACTORS` applies.
 */
export interface SystemActorsOverride {
  readonly registry: SystemActorRegistry;
  readonly keys: Readonly<Partial<Record<SystemOperation, readonly string[]>>>;
}

export type CommandOutcome = 'created' | 'changed' | 'unchanged';

/**
 * The facts FIX-ID-004 builds an event from (requirement, Events Published): the specification
 * section 9 event the change stands for, or `null` where section 9 names none (`ReinstateUser`),
 * and ids and states only.
 */
export interface IdentityEventFacts {
  readonly eventType: string | null;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly facts: JsonObject;
}

/**
 * What a command returns: the purpose-built DTO and the event-ready facts (`null` when unchanged).
 * `additionalEvents` (FIX-ID-005 D8, a shape frozen for FIX-ID-004) carries the facts of further
 * changes the same command made, in outbox order after `event`; absent means none. `RegisterUser`
 * returns the automatic homeowner assignment's `ROLE_ASSIGNED` facts there (OD-ID-002-03).
 */
export interface CommandResult<D> {
  readonly outcome: CommandOutcome;
  readonly aggregateId: string;
  readonly data: D;
  readonly event: IdentityEventFacts | null;
  readonly additionalEvents?: readonly IdentityEventFacts[];
}

export interface CommandRuntimeOptions {
  readonly store: IdentityStore;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** FIX-ID-004 D6: the process's one outbox (FIX-HOME-004 H-2); required, so no event is dropped. */
  readonly outbox: Outbox;
  /** The `occurred_at` clock of the events (D6); the system clock by default. */
  readonly clock?: () => Date;
  readonly systemActors?: SystemActorsOverride;
  /**
   * FIX-ID-007 AC-06: the organization invitation lifetime (OD-W3-08), a governed setting with no
   * default in code. Absent, creating an invitation fails closed with
   * `IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE` and writes nothing. Production reads it from
   * configuration; the suites pass a test-only value.
   */
  readonly organizationInvitationLifetimeMs?: number;
  /**
   * FIX-ID-006 Part C (plan C9): the private export-object storage. Absent, `RequestDataExport` fails
   * closed with `IDENTITY_EXPORT_UNAVAILABLE` and nothing is written; production compositions pass none
   * until the owner-cued deployment change (runbook `account-erasure.md`, export section).
   */
  readonly privacyExport?: PrivacyExportRuntime;
  /**
   * FIX-ID-010 D-4: the version of the current wording of the `voice_input` consent. Absent, which is
   * every composition that ships, the consent cannot be granted and voice input is not offered. No
   * environment variable supplies it: opening it is a reviewed change with counsel's wording.
   */
  readonly voiceInputWordingVersion?: string;
}

/** The export storage and the bound on one storage call (an engineering bound, not a business value). */
export interface PrivacyExportRuntime {
  readonly storage: PrivacyExportStorage;
  readonly storageTimeoutMs: number;
  /**
   * REQUIRED, 1 to `MAX_EXPORT_DOWNLOAD_LINK_SECONDS`: the download link's lifetime. There is no
   * fallback to the store-wide signed-URL cap (security review: that cap can be days). Compositions use
   * a few minutes (300 recommended).
   */
  readonly downloadLinkSeconds: number;
  /**
   * REQUIRED, a positive whole number of milliseconds: a request that still lacks a section this long
   * after it was made becomes FAILED. Founder data (round 15: 24-hour target, 30-day outer deadline)
   * supplied by the composition, never a code default; required so no export can sit PREPARING forever.
   */
  readonly failAfterMs: number;
  /**
   * REQUIRED, a positive whole number of milliseconds: a READY export is downloadable this long after
   * `ready_at` (founder round 15: 7 days), enforced at download whatever the retention job has done.
   */
  readonly readyWindowMs: number;
}

/** The code-level ceiling on a download link's lifetime (security review of FIX-ID-006 Part C). */
export const MAX_EXPORT_DOWNLOAD_LINK_SECONDS = 600;

export interface CommandRuntime {
  readonly store: IdentityStore;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly outbox: Outbox;
  readonly clock: () => Date;
  readonly systemActors: SystemActorsOverride | undefined;
  /** Milliseconds, or `undefined` while OD-W3-08 is open. */
  readonly organizationInvitationLifetimeMs: number | undefined;
  readonly privacyExport: PrivacyExportRuntime | undefined;
  /** `undefined` while the `voice_input` consent is not offered (FIX-ID-010 D-4). */
  readonly voiceInputWordingVersion: string | undefined;
}

/**
 * The current wording version a composition passes, or `undefined` (FIX-ID-010 D-4). A version marked
 * not for release is refused, so the draft in the repository cannot be opened by naming it.
 */
export function assertWordingVersion(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!isVersionIdentifier(value) || value.includes(WORDING_NOT_FOR_RELEASE)) {
    throw new TypeError(
      'voiceInputWordingVersion must be a version identifier of at most 64 characters, not marked not-for-release, when given',
    );
  }
  return value;
}

export function createCommandRuntime(options: CommandRuntimeOptions): CommandRuntime {
  if (!isRecord(options)) throw new TypeError('createCommandRuntime: options must be an object');
  const {
    store,
    logger,
    telemetry,
    systemActors,
    outbox,
    clock,
    organizationInvitationLifetimeMs,
    privacyExport,
  } = options;
  const voiceInputWordingVersion = assertWordingVersion(options.voiceInputWordingVersion);
  if (
    organizationInvitationLifetimeMs !== undefined &&
    (!Number.isSafeInteger(organizationInvitationLifetimeMs) ||
      organizationInvitationLifetimeMs < 1)
  ) {
    throw new TypeError(
      'createCommandRuntime: organizationInvitationLifetimeMs must be a positive integer when given',
    );
  }
  if (privacyExport !== undefined) {
    if (
      !isRecord(privacyExport) ||
      !isRecord(privacyExport.storage) ||
      !Number.isSafeInteger(privacyExport.storageTimeoutMs) ||
      privacyExport.storageTimeoutMs < 1 ||
      !Number.isSafeInteger(privacyExport.downloadLinkSeconds) ||
      privacyExport.downloadLinkSeconds < 1 ||
      privacyExport.downloadLinkSeconds > MAX_EXPORT_DOWNLOAD_LINK_SECONDS ||
      !Number.isSafeInteger(privacyExport.failAfterMs) ||
      privacyExport.failAfterMs < 1 ||
      !Number.isSafeInteger(privacyExport.readyWindowMs) ||
      privacyExport.readyWindowMs < 1
    ) {
      throw new TypeError(
        `createCommandRuntime: privacyExport needs storage, storageTimeoutMs, downloadLinkSeconds (1 to ${String(MAX_EXPORT_DOWNLOAD_LINK_SECONDS)}), failAfterMs and readyWindowMs (positive), all explicit`,
      );
    }
  }
  if (!isRecord(store)) throw new TypeError('createCommandRuntime: store must be an IdentityStore');
  if (!isRecord(logger) || typeof logger.child !== 'function') {
    throw new TypeError('createCommandRuntime: logger must be a Logger');
  }
  if (!isRecord(telemetry) || typeof telemetry.counter !== 'function') {
    throw new TypeError('createCommandRuntime: telemetry must be a Telemetry');
  }
  if (!isRecord(outbox) || typeof outbox.append !== 'function') {
    throw new TypeError('createCommandRuntime: outbox must be an Outbox (FIX-ID-004 D6)');
  }
  if (clock !== undefined && typeof clock !== 'function') {
    throw new TypeError('createCommandRuntime: clock must be a function');
  }
  if (
    systemActors !== undefined &&
    (!isRecord(systemActors) ||
      !isRecord(systemActors.registry) ||
      !Array.isArray(systemActors.registry.entries) ||
      !isRecord(systemActors.keys))
  ) {
    throw new TypeError('createCommandRuntime: systemActors must be { registry, keys }');
  }
  return Object.freeze({
    store,
    logger: logger.child({ domain: DOMAIN }),
    counter: telemetry.counter(IDENTITY_COMMANDS_COUNTER),
    outbox,
    clock: clock ?? (() => new Date()),
    systemActors,
    organizationInvitationLifetimeMs,
    privacyExport,
    voiceInputWordingVersion,
  });
}

/** `IDENTITY_REQUEST_INVALID` naming the fields at fault, never their values. */
export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(IDENTITY_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

/**
 * A closed request body (requirement, API Contracts: unknown fields are refused): an absent body is
 * empty; anything but a plain JSON object, or one with a field outside `allowed`, is refused. A
 * refusal for an unknown field names `body`, never the key the client sent: a key is client data
 * (it may hold an address or a token, and be kilobytes long), and the refusal's details reach the
 * request log line (review finding on FIX-ID-002). The operation's contract lists its fields.
 */
export function readBody(
  body: unknown,
  allowed: readonly string[],
): Readonly<Record<string, unknown>> {
  if (body === undefined) return Object.freeze({});
  if (!isRecord(body) || Array.isArray(body)) throw requestInvalid(['body']);
  if (Object.keys(body).some((field) => !allowed.includes(field))) throw requestInvalid(['body']);
  return body;
}

/** The body's `expected_version` (FIX-API-004): the pipeline has validated it; read once more here. */
export function readExpectedVersion(body: Readonly<Record<string, unknown>>): number {
  const value = body.expected_version;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_VERSION) {
    throw requestInvalid(['expected_version']);
  }
  return value;
}

/** A required reason (requirement, Audit Requirements): not blank, at most 500 characters. */
export function readReason(body: Readonly<Record<string, unknown>>): string {
  const reason = body.reason;
  if (!isReason(reason)) throw new AppError(IDENTITY_REASON_REQUIRED);
  return reason;
}

/** A path id: a lowercase uuid, or `IDENTITY_REQUEST_INVALID` naming the parameter. */
export function readPathId(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value;
}

/** The acting User the route passes; anything else is a programming error of the composition. */
export function assertUserActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/**
 * D10 (ADR-0012, "System-actor registry": the operation names the system actors that may invoke
 * it): the actor must be `system` with the `actor_id` of one of `keys` in the registry. A `user`,
 * the anonymous actor, an unregistered id and a registered actor the operation does not name are
 * refused with a `TypeError` naming the rule, never the value, before any statement.
 */
export function assertSystemActor(
  runtime: CommandRuntime,
  operation: SystemOperation,
  productionKeys: readonly string[],
  value: unknown,
): SystemActor {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  const keys = runtime.systemActors?.keys[operation] ?? productionKeys;
  const candidate = isRecord(value) ? value : {};
  const id = candidate.id;
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    actorViolation(candidate.type, id, registry) !== undefined ||
    !keys.some(
      (key) =>
        registry.entries.some((entry) => entry.key === key) &&
        systemActorId(key, registry).toLowerCase() === id.toLowerCase(),
    )
  ) {
    throw new TypeError(
      `${operation}: actor must be a registered system actor this operation names (ADR-0012; FIX-ID-002 D10)`,
    );
  }
  return Object.freeze({ type: 'system', id: id.toLowerCase() });
}

/** Records the one audit row of a change in the caller's transaction, with the test registry if any. */
export async function audit(
  runtime: CommandRuntime,
  tx: Transaction,
  input: AuditEventInput,
): Promise<void> {
  const registry = runtime.systemActors?.registry;
  await recordAuditEvent(tx, input, registry === undefined ? {} : { registry });
}

/**
 * D6: the FIX-ID-001 version conflicts become FIX-API-004's `VERSION_CONFLICT` (AC-05). A user
 * conflict keeps its `details.current_version`. A household conflict arises only inside a closure,
 * which no client versions by household: it carries the user's version the client sent, which is
 * the current one once the closure has rolled back, so a retry with it converges.
 */
export function mapCommandError(error: unknown, expectedVersion?: number): unknown {
  if (!isAppError(error)) return error;
  if (error.code === IDENTITY_USER_VERSION_CONFLICT.code) {
    const current = error.details?.current_version;
    if (typeof current === 'number') {
      return new AppError(VERSION_CONFLICT, {
        details: { current_version: current },
        cause: error,
      });
    }
  }
  if (error.code === IDENTITY_HOUSEHOLD_VERSION_CONFLICT.code && expectedVersion !== undefined) {
    return new AppError(VERSION_CONFLICT, {
      details: { current_version: expectedVersion },
      cause: error,
    });
  }
  return error;
}

export interface ObservedCommand {
  readonly operation: string;
  readonly aggregateType: string;
  /** The aggregate id when known before the command runs (a path id); for the log of a refusal. */
  readonly aggregateId?: string;
  readonly consentType?: string;
  /** The user version a versioned command sent, for the household-conflict mapping (D6). */
  readonly expectedVersion?: () => number | undefined;
}

function observeOutcome(
  runtime: CommandRuntime,
  command: ObservedCommand,
  result: string,
  aggregateId: string | undefined,
  errorCode: string | undefined,
): void {
  const labels: Record<string, string> = { operation: command.operation, result };
  if (errorCode !== undefined) labels.error_code = errorCode;
  if (command.consentType !== undefined) labels.consent_type = command.consentType;
  try {
    runtime.counter.add(1, labels);
  } catch {
    // telemetry never fails the command it observes
  }
  const fields: LogFields = {
    operation: command.operation,
    aggregate_type: command.aggregateType,
    ...(aggregateId === undefined ? {} : { aggregate_id: aggregateId }),
    result,
    ...(errorCode === undefined ? {} : { error_code: errorCode }),
  };
  if (result === 'failed') runtime.logger.warn('identity command', fields);
  else runtime.logger.info('identity command', fields);
}

/**
 * Runs one command body and records its outcome: one domain log line (`domain`, `operation`,
 * `aggregate_type`, `aggregate_id`, `result`, `error_code`; specification section 19) and one
 * `identity.commands` count. A thrown error is mapped (D6) and rethrown; a refusal (status below
 * 500) is `refused`, anything else `failed`. The line is written before the caller's transaction
 * ends; the request log line records whether it committed.
 */
export async function observe<D>(
  runtime: CommandRuntime,
  command: ObservedCommand,
  run: () => Promise<CommandResult<D>>,
): Promise<CommandResult<D>> {
  let result: CommandResult<D>;
  try {
    result = await run();
  } catch (error) {
    const mapped = mapCommandError(error, command.expectedVersion?.());
    const refused = isAppError(mapped) && mapped.status < 500;
    observeOutcome(
      runtime,
      command,
      refused ? 'refused' : 'failed',
      command.aggregateId,
      isAppError(mapped) ? mapped.code : undefined,
    );
    throw mapped;
  }
  observeOutcome(runtime, command, result.outcome, result.aggregateId, undefined);
  return Object.freeze(result);
}

/** A timestamp in a DTO: ISO 8601 UTC. */
export function iso(value: Date): string {
  return value.toISOString();
}
