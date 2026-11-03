import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import { MAX_VERSION, type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import {
  type Counter,
  type LogFields,
  type Logger,
  type Telemetry,
  defineCounter,
} from '@fixora/platform-observability';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import type { PropertyAggregate, PropertyRepository } from '../../domain/aggregates/property.js';
import { HOME_PROPERTY_NOT_FOUND, HOME_REQUEST_INVALID } from '../../domain/errors/home-errors.js';
import type {
  OperationResult,
  TransitionRecord,
} from '../../domain/state-machines/operation-support.js';
import type { ProvenanceActor } from '../../domain/value-objects/actor.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';

/**
 * What every Home Intelligence command shares (FIX-HOME-002 decisions D6 and D9): the closed-body
 * validation, the load with its expected-version check, the audit write in the caller's
 * transaction, and the outcome counter and domain log line. A command never opens, commits or rolls
 * back a transaction, never authorises (the route's `access` declaration did, ADR-0011 S5), never
 * evaluates a policy (none is declared in Wave 1, OD-HOME-006-01) and never appends to the outbox:
 * FIX-HOME-004 appends from the `transition` each command returns. Handler order (specification
 * section 7): load -> expected version -> invariants (the FIX-HOME-003 operation) -> mutate ->
 * persist state + audit in the request transaction -> stable result or error.
 */

export const DOMAIN = 'home-intelligence';

/** The outcome counter (D6): business counts by operation, result and error code. */
export const HOME_COMMANDS_COUNTER = defineCounter({
  name: 'home.commands',
  unit: '1',
  description:
    'Home Intelligence command outcomes (FIX-HOME-002 D6): properties created, activated and archived, systems, equipment and facts recorded, and every refusal by error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The acting User, resolved by the pipeline from the verified identity (FIX-ID-002 D4). */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

export type CommandOutcome = 'created' | 'changed';

/** What a command returns: the purpose-built DTO and the FIX-HOME-003 transition record. */
export interface CommandResult<D> {
  readonly outcome: CommandOutcome;
  readonly aggregateId: string;
  readonly data: D;
  /** Ids, statuses and the source type only (FIX-HOME-003 D9): FIX-HOME-004 builds events from it. */
  readonly transition: TransitionRecord;
}

/** The clock the commands read for `observedAt` and `disputedAt`; a test fixes it. */
export type Clock = () => Date;

export interface CommandRuntimeOptions {
  readonly repository: PropertyRepository;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: Clock;
  /** Server-generated ids (Data Architecture section 5); a test may fix them. */
  readonly newId?: () => string;
}

export interface CommandRuntime {
  readonly repository: PropertyRepository;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly clock: Clock;
  readonly newId: () => string;
}

export function createCommandRuntime(options: CommandRuntimeOptions): CommandRuntime {
  if (!isRecord(options)) throw new TypeError('createCommandRuntime: options must be an object');
  const { repository, logger, telemetry } = options;
  if (!isRecord(repository) || typeof repository.loadProperty !== 'function') {
    throw new TypeError('createCommandRuntime: repository must be a PropertyRepository');
  }
  if (!isRecord(logger) || typeof logger.child !== 'function') {
    throw new TypeError('createCommandRuntime: logger must be a Logger');
  }
  if (!isRecord(telemetry) || typeof telemetry.counter !== 'function') {
    throw new TypeError('createCommandRuntime: telemetry must be a Telemetry');
  }
  return Object.freeze({
    repository,
    logger: logger.child({ domain: DOMAIN }),
    counter: telemetry.counter(HOME_COMMANDS_COUNTER),
    clock: options.clock ?? (() => new Date()),
    newId: options.newId ?? (() => crypto.randomUUID()),
  });
}

/** `HOME_REQUEST_INVALID` naming the fields at fault, never their values. */
export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(HOME_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

/**
 * A closed request body (D6): an absent body is empty; anything but a plain JSON object, or one
 * with a field outside `allowed`, is refused naming `body`, never the key the client sent (a key is
 * client data and the refusal's details reach the request log line). So `source_type`, `status` or
 * `created_by` can never reach a fact (AC-11).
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

/** A path or body id: a lowercase uuid, or `HOME_REQUEST_INVALID` naming the field. */
export function readId(value: unknown, field: string): string {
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

/** The provenance and audit actor of a user command: the internal user id (ADR-0012 R3). */
export function provenanceActor(actor: UserActor): ProvenanceActor {
  return Object.freeze({ type: 'user', id: actor.userId });
}

/**
 * Loads the aggregate a command changes, in the request transaction, and checks the client's
 * expected version against it before any invariant is evaluated (specification section 7 order):
 * an unknown property is `HOME_PROPERTY_NOT_FOUND`, a stale version `VERSION_CONFLICT` with
 * `details.current_version`, and nothing is written. `saveProperty` locks the row and checks the
 * version again, so a change committed between this read and the save is still refused.
 */
export async function loadForCommand(
  runtime: CommandRuntime,
  tx: Transaction,
  propertyId: string,
  expectedVersion: number,
): Promise<PropertyAggregate> {
  const aggregate = await runtime.repository.loadProperty(tx, propertyId);
  if (aggregate === undefined) throw new AppError(HOME_PROPERTY_NOT_FOUND);
  if (aggregate.property.version !== expectedVersion) {
    throw new AppError(VERSION_CONFLICT, {
      details: { current_version: aggregate.property.version },
    });
  }
  return aggregate;
}

/** Records the one audit row of a change in the caller's transaction (D9). */
export async function audit(tx: Transaction, input: AuditEventInput): Promise<void> {
  await recordAuditEvent(tx, input);
}

/** The D9 summary of the property root: status and version only. */
export function rootSummary(aggregate: PropertyAggregate): { status: string; version: number } {
  return { status: aggregate.property.status, version: aggregate.property.version };
}

export interface ObservedCommand {
  readonly operation: string;
  /** The aggregate id when known before the command runs (a path id); for the log of a refusal. */
  readonly aggregateId?: string;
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
  try {
    runtime.counter.add(1, labels);
  } catch {
    // telemetry never fails the command it observes
  }
  const fields: LogFields = {
    operation: command.operation,
    aggregate_type: 'property',
    ...(aggregateId === undefined ? {} : { aggregate_id: aggregateId }),
    result,
    ...(errorCode === undefined ? {} : { error_code: errorCode }),
  };
  if (result === 'failed') runtime.logger.warn('home command', fields);
  else runtime.logger.info('home command', fields);
}

/**
 * Runs one command body and records its outcome: one domain log line (`domain`, `operation`,
 * `aggregate_type`, `aggregate_id`, `result`, `error_code`; specification section 19) and one
 * `home.commands` count. A refusal (status below 500) is `refused`, anything else `failed`. Never a
 * value, an address line or a serial: the fields are names, ids and codes. The line is written
 * before the caller's transaction ends; the request log line records whether it committed.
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
    const refused = isAppError(error) && error.status < 500;
    observeOutcome(
      runtime,
      command,
      refused ? 'refused' : 'failed',
      command.aggregateId,
      isAppError(error) ? error.code : undefined,
    );
    throw error;
  }
  observeOutcome(runtime, command, result.outcome, result.aggregateId, undefined);
  return Object.freeze(result);
}

/** What a command on an existing property passes to `runOnProperty`. */
export interface PropertyCommandInput {
  readonly actor: UserActor;
  /** The path's property id, validated here. */
  readonly propertyId: string;
  readonly body: unknown;
}

export interface PropertyCommandSpec<P, D> {
  readonly operation: string;
  /** The audit action (D9). */
  readonly action: string;
  readonly outcome: CommandOutcome;
  /** The body fields besides `expected_version`. */
  readonly fields: readonly string[];
  /** Reads and validates the command's own fields before anything is loaded. */
  readonly read: (body: Readonly<Record<string, unknown>>) => P;
  /**
   * Checks the input rules that depend on the loaded aggregate (D6), then runs the FIX-HOME-003
   * operation with server-generated ids and the request time.
   */
  readonly run: (
    aggregate: PropertyAggregate,
    fields: P,
    actor: ProvenanceActor,
  ) => OperationResult;
  /** The ids and statuses the audit summary adds to the root's status and version (D9). */
  readonly summary?: (transition: TransitionRecord) => JsonObject;
  /** The response DTO, from the saved aggregate. */
  readonly respond: (saved: PropertyAggregate, transition: TransitionRecord) => D;
}

/**
 * A command on an existing property, in the section 7 order: the actor, the path id and the closed
 * body (`HOME_REQUEST_INVALID`), the command's fields, then the load at the expected version
 * (`HOME_PROPERTY_NOT_FOUND`, `VERSION_CONFLICT`), the operation (FIX-HOME-003's codes), the save
 * at the version read, one audit row and the DTO, all in the request transaction.
 */
export function runOnProperty<P, D>(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PropertyCommandInput,
  spec: PropertyCommandSpec<P, D>,
): Promise<CommandResult<D>> {
  const id = isRecord(input) ? input.propertyId : undefined;
  return observe(
    runtime,
    { operation: spec.operation, ...(isUuid(id) ? { aggregateId: id } : {}) },
    async () => {
      if (!isRecord(input)) throw new TypeError(`${spec.operation}: input must be an object`);
      const actor = assertUserActor(input.actor, spec.operation);
      const propertyId = readId(input.propertyId, 'property_id');
      const body = readBody(input.body, ['expected_version', ...spec.fields]);
      const expectedVersion = readExpectedVersion(body);
      const fields = spec.read(body);
      const loaded = await loadForCommand(runtime, tx, propertyId, expectedVersion);
      const result = spec.run(loaded, fields, provenanceActor(actor));
      const saved = await runtime.repository.saveProperty(tx, result.state);
      await audit(tx, {
        actor: provenanceActor(actor),
        action: spec.action,
        resource: { type: 'property', id: propertyId },
        before: rootSummary(loaded),
        after: { ...rootSummary(saved), ...(spec.summary?.(result.transition) ?? {}) },
      });
      return {
        outcome: spec.outcome,
        aggregateId: propertyId,
        data: spec.respond(saved, result.transition),
        transition: result.transition,
      };
    },
  );
}

/** The facts a transition created, by id, with their status (D9 summaries). */
export function createdFacts(transition: TransitionRecord): JsonObject[] {
  return transition.facts
    .filter((fact) => fact.from === null)
    .map((fact) => ({ fact_id: fact.factId, status: fact.to }));
}
