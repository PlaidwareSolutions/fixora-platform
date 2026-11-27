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
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import type { PropertyAggregate, PropertyRepository } from '../../domain/aggregates/property.js';
import { HOME_PROPERTY_NOT_FOUND, HOME_REQUEST_INVALID } from '../../domain/errors/home-errors.js';
import type {
  OperationResult,
  TransitionRecord,
} from '../../domain/state-machines/operation-support.js';
import type { ProvenanceActor } from '../../domain/value-objects/actor.js';
import { addressZipCode } from '../../domain/value-objects/geography.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type GeographyRepository,
  NO_GEOGRAPHY,
  type PropertyGeography,
  geographyRepository,
} from '../../infrastructure/repositories/geography-repository.js';
import { type WaitlistConsentPort, isWaitlistConsentPort } from '../ports/waitlist-consent.js';

/**
 * What every Home Intelligence command shares (FIX-HOME-002 decisions D6 and D9): the closed-body
 * validation, the load with its expected-version check, the audit write in the caller's
 * transaction, and the outcome counter and domain log line. A command never opens, commits or rolls
 * back a transaction, never authorises (the route's `access` declaration did, ADR-0011 S5), never
 * evaluates a policy (none is declared in Wave 1, OD-HOME-006-01). Since FIX-HOME-004 (D5) every
 * property command appends its one canonical event through the required `outbox`, built from the
 * `transition` its operation returns, as the last write of the request transaction, so the state,
 * the market record, the audit row and the event commit or roll back together. Handler order
 * (specification section 7): load -> expected version -> invariants (the FIX-HOME-003 operation) ->
 * mutate -> persist state + market + audit + event in the request transaction -> stable result or
 * error.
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

/** A registered system actor (ADR-0012 R4), by its registry `actor_id` (FIX-HOME-006 D10). */
export interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

/** The operations a system actor may invoke, each with the registry keys it names (FIX-HOME-006 D10). */
export type SystemOperation = 'RemoveUserWaitlistEntries';

/**
 * Test-only (FIX-HOME-006 D10, in the FIX-ID-002 D10 pattern): a registry and per-operation keys
 * that replace the production ones. Production compositions pass neither.
 */
export interface SystemActorsOverride {
  readonly registry: SystemActorRegistry;
  readonly keys: Readonly<Partial<Record<SystemOperation, readonly string[]>>>;
}

/**
 * `created` and `changed` as before; `unchanged` when a command found its result already in place
 * (a second `JoinWaitlist` for the same ZIP, FIX-HOME-006 D10); `deleted` when it removed rows.
 */
export type CommandOutcome = 'created' | 'changed' | 'unchanged' | 'deleted';

/** What a command returns: the purpose-built DTO and the FIX-HOME-003 transition record. */
export interface CommandResult<D> {
  readonly outcome: CommandOutcome;
  readonly aggregateId: string;
  readonly data: D;
  /**
   * Ids, statuses and the source type only (FIX-HOME-003 D9): FIX-HOME-004 builds events from it.
   * `null` for the geography and waitlist commands, which publish no event (FIX-HOME-006).
   */
  readonly transition: TransitionRecord | null;
  /** The market the change concerns, when known: `market_id` on the domain log line (FIX-HOME-006 D12). */
  readonly marketId?: string | null;
  /** The type of the one event the command appended (FIX-HOME-004 D7): on the domain log line. */
  readonly eventType?: string;
}

/** The clock the commands read for `observedAt` and `disputedAt`; a test fixes it. */
export type Clock = () => Date;

export interface CommandRuntimeOptions {
  readonly repository: PropertyRepository;
  /**
   * The transactional outbox every property command appends its event through (FIX-HOME-004 D5),
   * built by the composition root over the loaded event contracts. Required: an optional outbox
   * would let a composition silently drop events.
   */
  readonly outbox: Outbox;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: Clock;
  /** Server-generated ids (Data Architecture section 5); a test may fix them. */
  readonly newId?: () => string;
  /** The geography and waitlist repository (FIX-HOME-006); the PostgreSQL one by default. */
  readonly geography?: GeographyRepository;
  /**
   * The waitlist-consent port (FIX-HOME-006 D8), implemented by the composition root. Without it
   * `JoinWaitlist` fails closed with `HOME_WAITLIST_CONSENT_UNAVAILABLE`.
   */
  readonly waitlistConsent?: WaitlistConsentPort;
  /** Test-only: the system-actor registry and keys (FIX-HOME-006 D10). */
  readonly systemActors?: SystemActorsOverride;
}

export interface CommandRuntime {
  readonly repository: PropertyRepository;
  readonly outbox: Outbox;
  readonly geography: GeographyRepository;
  readonly waitlistConsent: WaitlistConsentPort | undefined;
  readonly systemActors: SystemActorsOverride | undefined;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly telemetry: Telemetry;
  readonly clock: Clock;
  readonly newId: () => string;
}

export function createCommandRuntime(options: CommandRuntimeOptions): CommandRuntime {
  if (!isRecord(options)) throw new TypeError('createCommandRuntime: options must be an object');
  const { repository, outbox, logger, telemetry } = options;
  if (!isRecord(repository) || typeof repository.loadProperty !== 'function') {
    throw new TypeError('createCommandRuntime: repository must be a PropertyRepository');
  }
  if (!isRecord(outbox) || typeof outbox.append !== 'function') {
    throw new TypeError('createCommandRuntime: outbox must be an Outbox');
  }
  if (!isRecord(logger) || typeof logger.child !== 'function') {
    throw new TypeError('createCommandRuntime: logger must be a Logger');
  }
  if (!isRecord(telemetry) || typeof telemetry.counter !== 'function') {
    throw new TypeError('createCommandRuntime: telemetry must be a Telemetry');
  }
  const { waitlistConsent, systemActors } = options;
  if (waitlistConsent !== undefined && !isWaitlistConsentPort(waitlistConsent)) {
    throw new TypeError('createCommandRuntime: waitlistConsent must be a WaitlistConsentPort');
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
    repository,
    outbox,
    geography: options.geography ?? geographyRepository,
    waitlistConsent,
    systemActors,
    logger: logger.child({ domain: DOMAIN }),
    counter: telemetry.counter(HOME_COMMANDS_COUNTER),
    telemetry,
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

/** Records the one audit row of a change in the caller's transaction (D9), with the test registry if any. */
export async function audit(
  tx: Transaction,
  input: AuditEventInput,
  registry?: SystemActorRegistry,
): Promise<void> {
  await recordAuditEvent(tx, input, registry === undefined ? {} : { registry });
}

/**
 * FIX-HOME-006 D10 (ADR-0012, "System-actor registry": the operation names the system actors that
 * may invoke it), in the FIX-ID-002 D10 form: the actor must be `system` with the `actor_id` of one
 * of the operation's keys in the registry; anything else is a `TypeError` naming the rule, never
 * the value, before any statement.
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
      `${operation}: actor must be a registered system actor this operation names (ADR-0012; FIX-HOME-006 D10)`,
    );
  }
  return Object.freeze({ type: 'system', id: id.toLowerCase() });
}

/** The D9 summary of the property root: status and version only. */
export function rootSummary(aggregate: PropertyAggregate): { status: string; version: number } {
  return { status: aggregate.property.status, version: aggregate.property.version };
}

export interface ObservedCommand {
  readonly operation: string;
  /** The aggregate id when known before the command runs (a path id); for the log of a refusal. */
  readonly aggregateId?: string;
  /** `property` unless named (FIX-HOME-006: `market`, `service_region`, `community`, `waitlist_entry`). */
  readonly aggregateType?: string;
}

function observeOutcome(
  runtime: CommandRuntime,
  command: ObservedCommand,
  result: string,
  aggregateId: string | undefined,
  errorCode: string | undefined,
  marketId?: string | null,
  eventType?: string,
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
    aggregate_type: command.aggregateType ?? 'property',
    ...(aggregateId === undefined ? {} : { aggregate_id: aggregateId }),
    ...(typeof marketId === 'string' ? { market_id: marketId } : {}),
    result,
    ...(errorCode === undefined ? {} : { error_code: errorCode }),
    // FIX-HOME-004 D7: that an event was appended, its type and count, never its payload
    ...(eventType === undefined ? {} : { event_type: eventType, event_count: 1 }),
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
  observeOutcome(
    runtime,
    command,
    result.outcome,
    result.aggregateId,
    undefined,
    result.marketId,
    result.eventType,
  );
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
  /**
   * FIX-HOME-006 D2: re-resolve and record the property's market from the saved address (the
   * address command); every other command keeps the recorded market. Returns the address whose ZIP
   * is locked (shared) before the property is loaded (review finding 2, plan M2).
   */
  readonly resolveMarket?: (
    fields: P,
  ) => { readonly countryCode: string; readonly postalCode: string } | null;
  /** The response DTO, from the saved aggregate and the property's geography (FIX-HOME-006 D15). */
  readonly respond: (
    saved: PropertyAggregate,
    transition: TransitionRecord,
    geography: PropertyGeography,
  ) => D;
  /**
   * FIX-HOME-004 D1, D5: the one canonical event of the change (`home-events.ts`), appended after
   * the audit row in the request transaction. Every property command has one.
   */
  readonly event: (
    saved: PropertyAggregate,
    transition: TransitionRecord,
    geography: PropertyGeography,
  ) => OutboxEventInput;
}

/**
 * Appends the command's event in the caller's transaction (FIX-HOME-004 D5) and returns its type for
 * the domain log line. The outbox validates the envelope and the payload against the registered
 * contracts before any statement; a refusal or a database failure throws here, inside the request
 * transaction, which rolls the state change and the audit row back with it.
 */
export async function appendEvent(
  runtime: CommandRuntime,
  tx: Transaction,
  event: OutboxEventInput,
): Promise<string> {
  await runtime.outbox.append(tx, event);
  return event.event_type;
}

/**
 * Review finding 2 (plan M2): the shared advisory lock of the address ZIP (none without a US ZIP).
 * Every property command that records a market takes it before any row lock of its own, so it never
 * holds a property row while it waits for a coverage change of that ZIP to commit.
 */
export async function lockAddressZip(
  runtime: CommandRuntime,
  tx: Transaction,
  address: { readonly countryCode: string; readonly postalCode: string } | null,
): Promise<void> {
  const zip = addressZipCode(address);
  if (zip !== undefined) await runtime.geography.lockZipCodes(tx, [zip], 'shared');
}

/**
 * Re-review N3 (plan M2 (d)): the address a command saved must have the ZIP it locked before any row
 * lock; otherwise recording the market would take a second ZIP lock while holding the property row,
 * the one order the no-cycle argument excludes. True today because the address is stored as read
 * (`readAddress`); address standardisation (OD-HOME-006-02) must revisit it. A violation is an
 * internal error: the request transaction rolls back.
 */
export function assertLockedZip(
  operation: string,
  locked: { readonly countryCode: string; readonly postalCode: string } | null,
  saved: { readonly countryCode: string; readonly postalCode: string } | null,
): void {
  if (addressZipCode(locked) !== addressZipCode(saved)) {
    throw new Error(
      `${operation}: the saved address ZIP differs from the ZIP locked before the property row (invariant, plan M2)`,
    );
  }
}

/**
 * FIX-HOME-006 D2: the market an address resolves to, `null` for no address, a non-US address or a
 * ZIP no `ACTIVE` market covers; recorded on the property in the request transaction. Never
 * refuses (OD-HOME-006-01).
 */
export async function recordPropertyMarket(
  runtime: CommandRuntime,
  tx: Transaction,
  propertyId: string,
  address: { readonly countryCode: string; readonly postalCode: string } | null,
): Promise<string | null> {
  // the shared ZIP lock first (re-entrant when the command already holds it): the resolution below
  // is a later statement, so it sees a coverage change that committed while this one waited
  await lockAddressZip(runtime, tx, address);
  const zip = addressZipCode(address);
  const marketId =
    zip === undefined || address === null
      ? null
      : await runtime.geography.resolveMarketId(tx, address.countryCode, zip);
  await runtime.geography.setPropertyMarket(tx, propertyId, marketId);
  return marketId;
}

/** FIX-HOME-006 D15: the property's geography as stored now, in the request transaction. */
export async function propertyGeography(
  runtime: CommandRuntime,
  tx: Transaction,
  propertyId: string,
): Promise<PropertyGeography> {
  const read = await runtime.geography.readPropertyGeography(tx, [propertyId]);
  return read.get(propertyId) ?? NO_GEOGRAPHY;
}

/**
 * A command on an existing property, in the section 7 order: the actor, the path id and the closed
 * body (`HOME_REQUEST_INVALID`), the command's fields, then the load at the expected version
 * (`HOME_PROPERTY_NOT_FOUND`, `VERSION_CONFLICT`), the operation (FIX-HOME-003's codes), the save
 * at the version read, one audit row, one canonical event (FIX-HOME-004) and the DTO, all in the
 * request transaction.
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
      // review finding 2: the ZIP lock before the property row lock (plan M2: no cycle)
      const lockedAddress = spec.resolveMarket?.(fields) ?? null;
      if (spec.resolveMarket !== undefined) await lockAddressZip(runtime, tx, lockedAddress);
      const loaded = await loadForCommand(runtime, tx, propertyId, expectedVersion);
      const result = spec.run(loaded, fields, provenanceActor(actor));
      const saved = await runtime.repository.saveProperty(tx, result.state);
      if (spec.resolveMarket !== undefined) {
        assertLockedZip(spec.operation, lockedAddress, saved.address);
        await recordPropertyMarket(runtime, tx, propertyId, saved.address);
      }
      const geography = await propertyGeography(runtime, tx, propertyId);
      await audit(tx, {
        actor: provenanceActor(actor),
        action: spec.action,
        resource: { type: 'property', id: propertyId },
        before: rootSummary(loaded),
        after: { ...rootSummary(saved), ...(spec.summary?.(result.transition) ?? {}) },
      });
      const eventType = await appendEvent(
        runtime,
        tx,
        spec.event(saved, result.transition, geography),
      );
      return {
        outcome: spec.outcome,
        aggregateId: propertyId,
        data: spec.respond(saved, result.transition, geography),
        transition: result.transition,
        marketId: geography.marketId,
        eventType,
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
