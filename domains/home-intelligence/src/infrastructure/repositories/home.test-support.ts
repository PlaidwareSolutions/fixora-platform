import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type QueryParam,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { type LogSink, createLogger, createMemorySink } from '@fixora/platform-observability';
import { createDeferred } from '@fixora/test-utils';

import type {
  FactDisputeInput,
  FactInput,
  PropertyAggregate,
  PropertyState,
  ProvenanceInput,
} from '../../domain/aggregates/property.js';
import type { AddressValue } from '../../domain/value-objects/address.js';
import type { ProvenanceActor } from '../../domain/value-objects/actor.js';
import { initialStatuses } from '../../domain/value-objects/provenance.js';

/**
 * Shared support of the Home Intelligence schema and repository suites (FIX-HOME-001 decision D12,
 * the repository test pattern of FIX-ID-001 D14). Test-only: excluded from the build by
 * `tsconfig.build.json`, imported only by `*.integration.test.ts` files. A copy of the helpers this
 * domain needs from Customer & Identity's `identity.test-support.ts`, because a domain may not
 * import another's internals; hoisting them into a shared package is a later clean-up. It imports
 * neither the test runner nor a `/testing` entry, so each suite keeps its own lifecycle:
 * `createDatabaseTestAdmin` with `applyBundledMigrations` and the shared drop lists, then
 * `assertDedicated`, `tearDown` and `setUp` in `beforeAll`, and `tearDown` then `close` in
 * `afterAll`. Writing tests use fresh uuids and assert only over the rows they created; nothing is
 * cleaned per test, because provenance and facts keep their history.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-HOME-001 suites fail closed without it';

export function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

/** A handle on the test database; its log lines go to `sink` (a fresh memory sink by default). */
export function connectTestDatabase(sink: LogSink = createMemorySink()): Database {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  return createDatabase({
    lockWaitMs: 'none',
    config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
    logger,
  });
}

/** A fresh lowercase uuid for a row a test creates. */
export function newId(): string {
  return randomUUID();
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

export async function appRejection(promise: Promise<unknown>): Promise<AppError> {
  const error = await rejection(promise);
  if (isAppError(error)) return error;
  throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
}

/** The constraint PostgreSQL named, read from the cause chain (the FIX-DATA-003 driver error). */
export function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const constraint: unknown = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
    current = current.cause;
  }
  return undefined;
}

/** A property PostgreSQL attached to the error, read from the cause chain (the pg error is the deepest). */
function causeProperty(error: unknown, name: 'column' | 'code'): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const value: unknown = (current as unknown as Record<string, unknown>)[name];
    if (typeof value === 'string' && (name !== 'code' || /^[0-9A-Z]{5}$/.test(value))) return value;
    current = current.cause;
  }
  return undefined;
}

/**
 * The column a `NOT NULL` refusal names (SQLSTATE `23502`). PostgreSQL 16 reports no constraint
 * name for it and 18 does, so the suites assert the column, never a constraint (FIX-HOME-001 D12).
 */
export function columnOf(error: unknown): string | undefined {
  return causeProperty(error, 'column');
}

/** The SQLSTATE of the pg error on the cause chain. */
export function sqlstateOf(error: unknown): string | undefined {
  return causeProperty(error, 'code');
}

/** The real transaction, with every statement's SQL appended to `statements` before it is sent. */
export function recordingTransaction(tx: Transaction, statements: string[]): Transaction {
  return {
    query: (sql: string, params?: readonly QueryParam[]) => {
      statements.push(sql);
      return tx.query(sql, params);
    },
  };
}

export type Settled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

async function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

/** How long the first transaction keeps its locks after the second has sent its contested statement. */
const CONTENTION_PAUSE_MS = 150;

/**
 * Two transactions on one row, behind a barrier. `first` runs to its end and then holds its locks
 * uncommitted; `second` starts, and once it has sent the statement `contested` matches (and so
 * waits on those locks), `first` commits after a pause. Whether the contested statement reaches the
 * server before or after that commit, PostgreSQL's answer is the same, so the outcome is
 * deterministic. Both settlements are returned, in order.
 */
export async function contend<A, B>(
  database: Database,
  first: (tx: Transaction) => Promise<A>,
  second: (tx: Transaction) => Promise<B>,
  contested: (sql: string) => boolean,
): Promise<readonly [Settled<A>, Settled<B>]> {
  const firstDone = createDeferred<undefined>();
  const release = createDeferred<undefined>();
  const sent = createDeferred<undefined>();
  const a = settle(
    database.transaction(async (tx) => {
      const value = await first(tx);
      firstDone.resolve(undefined);
      await release.promise;
      return value;
    }),
  );
  await Promise.race([firstDone.promise, a]);
  const b = settle(
    database.transaction((tx) =>
      second({
        query: (sql: string, params?: readonly QueryParam[]) => {
          if (contested(sql)) sent.resolve(undefined);
          return tx.query(sql, params);
        },
      }),
    ),
  );
  await Promise.race([sent.promise, b]);
  await delay(CONTENTION_PAUSE_MS);
  release.resolve(undefined);
  return [await a, await b] as const;
}

// fixtures of the repository suites -------------------------------------------------------------

/** A fixture address; its line is a needle the log assertions look for. */
export const FIXTURE_ADDRESS: AddressValue = Object.freeze({
  line1: '742 Fixture Lane',
  line2: 'Unit 9',
  city: 'Houston',
  regionCode: 'TX',
  postalCode: '77036-1234',
  countryCode: 'US',
});

/** A fixture serial number, a needle the log assertions look for. */
export const FIXTURE_SERIAL = 'SN-FIXTURE-55021';

/** A fixture model number. */
export const FIXTURE_MODEL = 'MDL-FIXTURE-40';

/** A fixture fact value, a needle the log assertions look for. */
export const FIXTURE_VALUE = 'fixture-value-cedar-shake';

/** A fresh `user` actor: an internal User id, never a registry id. */
export function userActor(): ProvenanceActor {
  return Object.freeze({ type: 'user', id: newId() });
}

/**
 * A provenance input: a user statement observed a day before, no reference, no confidence. The
 * status defaults to the first status the source may assert (FIX-HOME-003 D4): `REPORTED` for a
 * user statement, `INFERRED` for a machine source, the confirmed status for a confirming one.
 */
export function provenanceInput(fields: Partial<ProvenanceInput> = {}): ProvenanceInput {
  const sourceType = fields.sourceType ?? 'USER_PROVIDED';
  return {
    sourceType,
    sourceReference: null,
    observedAt: new Date(Date.now() - 86_400_000),
    confidence: null,
    status: initialStatuses(sourceType)[0] ?? 'REPORTED',
    createdBy: userActor(),
    supersedesFactId: null,
    ...fields,
  };
}

/**
 * A new fact on `subject` with a fresh id; its provenance as `provenanceInput` builds it, and its
 * status the provenance status unless given (a new fact starts at its asserted status, D4).
 */
export function factInput(
  fields: Partial<Omit<FactInput, 'provenance'>> &
    Pick<FactInput, 'subject' | 'attribute' | 'value'> & {
      readonly provenance?: Partial<ProvenanceInput>;
    },
): FactInput {
  const { provenance: fieldsProvenance, ...rest } = fields;
  const provenance = provenanceInput(fieldsProvenance);
  return {
    id: newId(),
    status: provenance.status,
    ...rest,
    provenance,
  };
}

/** A new dispute of a stored fact by a fresh user, an hour ago, with no reason (FIX-HOME-003 D6). */
export function disputeInput(
  factId: string,
  fields: Partial<Omit<FactDisputeInput, 'factId'>> = {},
): FactDisputeInput {
  return {
    factId,
    disputedBy: userActor(),
    disputedAt: new Date(Date.now() - 3_600_000),
    reasonCode: null,
    ...fields,
  };
}

/**
 * The next state of `aggregate` with the stored fact `factId` moved to `DISPUTED` and its new
 * dispute added (FIX-HOME-003 D6).
 */
export function disputedState(
  aggregate: PropertyAggregate,
  factId: string,
  fields: Partial<Omit<FactDisputeInput, 'factId'>> = {},
): PropertyState {
  return {
    ...aggregate,
    facts: aggregate.facts.map((fact) =>
      fact.id === factId ? { ...fact, status: 'DISPUTED' as const } : fact,
    ),
    disputes: [...aggregate.disputes, disputeInput(factId, fields)],
  };
}

export interface PopulatedIds {
  readonly systemId: string;
  readonly equipmentId: string;
  readonly modelFactId: string;
  readonly serialFactId: string;
}

/**
 * The next state of `loaded` with the AC-02 content added: the fixture address, a water-heating
 * system and a tank water heater, each with its origin category fact, a model and a serial
 * identifier, and property facts of the USER_PROVIDED, AI_INFERRED, BUILDER_TEMPLATE and
 * TECHNICIAN_CONFIRMED sources (one with a confidence of more than four decimals, D11).
 */
export function populatedState(loaded: PropertyAggregate): {
  readonly next: PropertyState;
  readonly ids: PopulatedIds;
} {
  const systemId = newId();
  const equipmentId = newId();
  const equipment = { type: 'equipment', equipmentId } as const;
  const model = factInput({
    subject: equipment,
    attribute: 'identifier.model',
    value: null,
    provenance: { sourceType: 'DOCUMENT_EXTRACTED', sourceReference: `document:${newId()}` },
  });
  const serial = factInput({
    subject: equipment,
    attribute: 'identifier.serial',
    value: null,
    provenance: { sourceType: 'USER_PROVIDED' },
  });
  const next: PropertyState = {
    ...loaded,
    address: FIXTURE_ADDRESS,
    systems: [...loaded.systems, { id: systemId, categoryKey: 'water_heating' }],
    equipment: [
      ...loaded.equipment,
      { id: equipmentId, systemId, categoryKey: 'tank_water_heater' },
    ],
    identifiers: [
      ...loaded.identifiers,
      { factId: model.id, equipmentId, identifierType: 'model', value: FIXTURE_MODEL },
      { factId: serial.id, equipmentId, identifierType: 'serial', value: FIXTURE_SERIAL },
    ],
    facts: [
      ...loaded.facts,
      factInput({
        subject: { type: 'system', systemId },
        attribute: 'category',
        value: 'water_heating',
      }),
      factInput({ subject: equipment, attribute: 'category', value: 'tank_water_heater' }),
      model,
      serial,
      factInput({
        subject: { type: 'property' },
        attribute: 'roof_material',
        value: FIXTURE_VALUE,
      }),
      factInput({
        subject: { type: 'property' },
        attribute: 'year_built',
        value: 1998,
        provenance: { sourceType: 'AI_INFERRED', confidence: 0.8734512 },
      }),
      factInput({
        subject: equipment,
        attribute: 'capacity_gallons',
        value: 50,
        status: 'EXPECTED_TEMPLATE',
        provenance: {
          sourceType: 'BUILDER_TEMPLATE',
          status: 'EXPECTED_TEMPLATE',
          sourceReference: `template:${newId()}`,
        },
      }),
      factInput({
        subject: equipment,
        attribute: 'fuel_type',
        value: 'gas',
        status: 'TECHNICIAN_CONFIRMED',
        provenance: {
          sourceType: 'TECHNICIAN_CONFIRMED',
          status: 'TECHNICIAN_CONFIRMED',
          confidence: 1,
        },
      }),
      factInput({ subject: { type: 'property' }, attribute: 'has_basement', value: false }),
    ],
  };
  return { next, ids: { systemId, equipmentId, modelFactId: model.id, serialFactId: serial.id } };
}
