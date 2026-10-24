import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type QueryRow,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import { type AppError, isAppError } from '@fixora/platform-errors';
import {
  type EventValidator,
  createEventValidator,
  eventContractPaths,
  loadEventContracts,
} from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type Outbox, type OutboxEventInput, createOutbox } from './append.js';
import { readOutboxBacklog } from './backlog.js';
import {
  type OutboxTestAdmin,
  PROBE_TABLE,
  createOutboxTestAdmin,
} from './test-support/outbox-test-admin.js';

/**
 * Real PostgreSQL proof of FIX-EVT-002 (AC-01, AC-03) against the dedicated test database named by
 * `DATABASE_URL`, under the marker guard shared with the database and audit suites, with the real
 * contracts tree. A probe table in a marked domain schema stands in for an owning domain's state.
 * Fails closed: no variable, an invalid URL, an unreachable server or an approved schema without the
 * test marker fails the suite; nothing is skipped. Everything the suite creates is removed
 * afterwards.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-EVT-002 integration suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Planted in payloads to prove no payload value reaches a log line or an error. */
const MARKER = 'fixture-planted-marker-evt002';

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

async function appRejection(promise: Promise<unknown>): Promise<AppError> {
  const error = await rejection(promise);
  if (isAppError(error)) return error;
  throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
}

/** A CONSENT_GRANTED v1 input (the one REGISTERED event), with fresh identifiers. */
function consentGranted(overrides: Partial<OutboxEventInput> = {}): OutboxEventInput {
  const userId = randomUUID();
  return {
    event_type: 'fixora.customer_identity.consent_granted',
    event_version: 1,
    producer: 'customer-identity',
    aggregate_type: 'Consent',
    aggregate_id: randomUUID(),
    occurred_at: new Date('2026-01-15T10:30:00.000Z'),
    actor_type: 'homeowner',
    actor_id: userId,
    market_id: randomUUID(),
    causation_id: null,
    payload: {
      user_id: userId,
      consent_type: MARKER,
      scope: 'illustrative-scope',
      status: 'GRANTED',
      effective_at: '2026-01-15T10:30:00Z',
    },
    ...overrides,
  };
}

interface OutboxRow extends QueryRow {
  readonly id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly payload_json: Readonly<Record<string, unknown>>;
  readonly metadata_json: { readonly producer: string; readonly schema: string };
  readonly occurred_at: Date;
  readonly recorded_at: Date;
  readonly published_at: Date | null;
  readonly attempt_count: number;
  readonly last_error: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly market_id: string | null;
  readonly actor_type: string;
  readonly actor_id: string;
}

/** The row-to-envelope mapping of the FIX-EVT-002 record, section 1.13.3. */
const envelopeOf = (row: OutboxRow): EventEnvelope => ({
  event_id: row.id,
  event_type: row.event_type,
  event_version: row.event_version,
  aggregate_type: row.aggregate_type,
  aggregate_id: row.aggregate_id,
  occurred_at: row.occurred_at.toISOString(),
  recorded_at: row.recorded_at.toISOString(),
  actor_type: row.actor_type,
  actor_id: row.actor_id,
  market_id: row.market_id,
  correlation_id: row.correlation_id,
  causation_id: row.causation_id,
  payload: row.payload_json,
  metadata: row.metadata_json,
});

describe('FIX-EVT-002 transactional outbox against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  let database: Database | undefined;
  let admin: OutboxTestAdmin | undefined;
  let validator: EventValidator | undefined;

  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): OutboxTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const outbox = (options: { generateId?: () => string } = {}): Outbox => {
    if (validator === undefined) throw new Error('validator not initialised');
    return createOutbox({ validator, ...options });
  };
  const inJourney = <T>(fn: () => Promise<T>, correlationId: string = randomUUID()) =>
    runWithContext({ correlation_id: correlationId }, fn);
  const setState = (tx: Transaction, id: string, state = 'granted') =>
    tx.query(`INSERT INTO ${PROBE_TABLE} (id, state) VALUES ($1, $2)`, [id, state]);
  const stateOf = async (id: string) =>
    (await adm().rows<{ state: string }>(`SELECT state FROM ${PROBE_TABLE} WHERE id = $1`, [id]))[0]
      ?.state;
  const outboxRows = (aggregateId: string) =>
    adm().rows<OutboxRow>('SELECT * FROM platform.outbox_events WHERE aggregate_id = $1', [
      aggregateId,
    ]);
  const outboxRow = async (id: string) =>
    (await adm().rows<OutboxRow>('SELECT * FROM platform.outbox_events WHERE id = $1', [id]))[0];

  /** One owning-domain command: change the probe state and record its event, in one transaction. */
  const command = (
    stateId: string,
    event: OutboxEventInput,
    options: { generateId?: () => string; after?: (tx: Transaction) => Promise<void> } = {},
  ) =>
    db().transaction(async (tx) => {
      await setState(tx, stateId);
      const recorded = await outbox(options).append(tx, event);
      await options.after?.(tx);
      return recorded;
    });

  beforeAll(async () => {
    const url = testDatabaseUrl();
    database = createDatabase({ config: { DATABASE_URL: new SecretValue(url) }, logger });
    admin = createOutboxTestAdmin(database);
    await admin.assertDedicated(); // unreachable server or foreign data: rejects here, explicitly
    await admin.tearDown(); // leftovers of an interrupted run, under the marker guard (OB-14)
    await admin.setUp();
    validator = createEventValidator(await loadEventContracts(eventContractPaths(repoRoot)));
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-01: the state change and its outbox event commit together; the row is exactly the envelope', async () => {
    const correlationId = randomUUID();
    const input = consentGranted();
    const event = await inJourney(() => command('state-commit', input), correlationId);
    expect(await stateOf('state-commit')).toBe('granted');
    const rows = await outboxRows(input.aggregate_id);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error('no outbox row');
    expect(envelopeOf(row)).toEqual(event);
    expect(event.correlation_id).toBe(correlationId);
    expect(validator?.validateEvent(envelopeOf(row)).ok).toBe(true);
    expect(row.published_at).toBeNull();
    expect(row.attempt_count).toBe(0);
    expect(row.last_error).toBeNull();
  });

  test('AC-01: when the state side fails after the append, the event rolls back with it', async () => {
    const thrownInput = consentGranted();
    const thrown = await rejection(
      inJourney(() =>
        command('state-thrown', thrownInput, {
          after: () => Promise.reject(new Error('fixture failure after the append')),
        }),
      ),
    );
    expect(String(thrown)).toContain('fixture failure after the append');
    expect(await stateOf('state-thrown')).toBeUndefined();
    expect(await outboxRows(thrownInput.aggregate_id)).toHaveLength(0);

    // a later state statement fails (a duplicate probe key) and the callback swallows the error
    const swallowedInput = consentGranted();
    const error = await appRejection(
      inJourney(() =>
        command('state-swallowed', swallowedInput, {
          after: async (tx) => {
            await setState(tx, 'state-swallowed').catch(() => undefined);
          },
        }),
      ),
    );
    expect(error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(await stateOf('state-swallowed')).toBeUndefined();
    expect(await outboxRows(swallowedInput.aggregate_id)).toHaveLength(0);
  });

  test('AC-01: when the outbox insert fails, the state change rolls back, even if the error is swallowed', async () => {
    const original = await inJourney(() => command('state-dup-original', consentGranted()));
    const committed = await outboxRow(original.event_id);
    if (committed === undefined) throw new Error('no committed outbox row');
    const duplicate = () => committed.id;

    const error = await appRejection(
      inJourney(() => command('state-dup', consentGranted(), { generateId: duplicate })),
    );
    expect(error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(await stateOf('state-dup')).toBeUndefined();

    const swallowed = await appRejection(
      inJourney(() =>
        db().transaction(async (tx) => {
          await setState(tx, 'state-dup-swallowed');
          await outbox({ generateId: duplicate })
            .append(tx, consentGranted())
            .catch(() => undefined);
        }),
      ),
    );
    expect(swallowed.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(await stateOf('state-dup-swallowed')).toBeUndefined();
    expect(await outboxRow(committed.id)).toEqual(committed);
  });

  test('AC-03: a contract violation fails closed before any outbox statement and rolls the state change back', async () => {
    const cases: [string, OutboxEventInput, string?][] = [
      [
        'state-pending',
        consentGranted({ event_type: 'fixora.customer_identity.consent_withdrawn' }),
      ],
      ['state-version', consentGranted({ event_version: 2 })],
      ['state-producer', consentGranted({ producer: 'operations' })],
      [
        'state-payload',
        consentGranted({ payload: { user_id: randomUUID(), consent_type: MARKER } }),
      ],
      ['state-correlation', consentGranted(), 'fixture-correlation-not-a-uuid'],
    ];
    for (const [stateId, input, correlationId] of cases) {
      const error = await appRejection(inJourney(() => command(stateId, input), correlationId));
      expect(error.code).toBe('EVENT_CONTRACT_VIOLATION');
      expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(MARKER);
      expect(await stateOf(stateId)).toBeUndefined();
      expect(await outboxRows(input.aggregate_id)).toHaveLength(0);
    }
  });

  test('AC-03: outside a unit of work the append is refused and the state change rolls back', async () => {
    const input = consentGranted();
    const thrown = await rejection(command('state-no-context', input));
    expect(thrown).toBeInstanceOf(TypeError);
    expect(await stateOf('state-no-context')).toBeUndefined();
    expect(await outboxRows(input.aggregate_id)).toHaveLength(0);
  });

  test('AC-03: the database rejects rewriting a recorded event; the dispatch columns stay writable', async () => {
    const input = consentGranted();
    const event = await inJourney(() => command('state-immutable', input));
    const before = await outboxRow(event.event_id);
    for (const sql of [
      `UPDATE platform.outbox_events SET payload_json = '{"tampered":true}' WHERE id = $1`,
      `UPDATE platform.outbox_events SET event_type = 'fixora.customer_identity.consent_withdrawn' WHERE id = $1`,
      `UPDATE platform.outbox_events SET correlation_id = '${randomUUID()}' WHERE id = $1`,
      `UPDATE platform.outbox_events SET id = '${randomUUID()}' WHERE id = $1`,
    ]) {
      const error = await appRejection(db().transaction((tx) => tx.query(sql, [event.event_id])));
      expect(error.code).toBe('DATABASE_STATEMENT_FAILED');
    }
    expect(await outboxRow(event.event_id)).toEqual(before);

    await db().transaction((tx) =>
      tx.query(
        "UPDATE platform.outbox_events SET published_at = now(), attempt_count = attempt_count + 1, last_error = 'FIXTURE_ERROR_CODE' WHERE id = $1",
        [event.event_id],
      ),
    );
    const after = await outboxRow(event.event_id);
    expect(after?.published_at).toBeInstanceOf(Date);
    expect(after?.attempt_count).toBe(1);
    expect(after?.last_error).toBe('FIXTURE_ERROR_CODE');
    if (after === undefined) throw new Error('no outbox row');
    expect(envelopeOf(after)).toEqual(event);
  });

  test('concurrent transactions: a rollback leaves no row while the other commits; two commits are two rows', async () => {
    const kept = consentGranted();
    const dropped = consentGranted();
    const results = await Promise.allSettled([
      inJourney(() => command('state-c-kept', kept)),
      inJourney(() =>
        command('state-c-dropped', dropped, {
          after: () => Promise.reject(new Error('fixture concurrent rollback')),
        }),
      ),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(await outboxRows(kept.aggregate_id)).toHaveLength(1);
    expect(await outboxRows(dropped.aggregate_id)).toHaveLength(0);
    expect(await stateOf('state-c-dropped')).toBeUndefined();

    const first = consentGranted();
    const second = consentGranted();
    const [a, b] = await Promise.all([
      inJourney(() => command('state-c-1', first)),
      inJourney(() => command('state-c-2', second)),
    ]);
    expect(a.event_id).not.toBe(b.event_id);
    expect(a.correlation_id).not.toBe(b.correlation_id);
    expect((await outboxRows(first.aggregate_id))[0]?.correlation_id).toBe(a.correlation_id);
    expect((await outboxRows(second.aggregate_id))[0]?.correlation_id).toBe(b.correlation_id);
  });

  test('the backlog counts unpublished rows and their oldest recorded time; published rows are excluded', async () => {
    const backlog = () => db().transaction((tx) => readOutboxBacklog(tx));
    const [expected] = await adm().rows<{ n: string; oldest: Date | null }>(
      'SELECT count(*) AS n, min(recorded_at) AS oldest FROM platform.outbox_events WHERE published_at IS NULL',
    );
    expect(await backlog()).toEqual({
      unpublished: Number(expected?.n),
      oldestUnpublishedRecordedAt: expected?.oldest,
    });

    await db().transaction((tx) =>
      tx.query('UPDATE platform.outbox_events SET published_at = now() WHERE published_at IS NULL'),
    );
    expect(await backlog()).toEqual({ unpublished: 0, oldestUnpublishedRecordedAt: null });

    const event = await inJourney(() => command('state-backlog', consentGranted()));
    expect(await backlog()).toEqual({
      unpublished: 1,
      oldestUnpublishedRecordedAt: new Date(event.recorded_at),
    });
  });

  test('no log line carries a payload value', () => {
    expect(sink.records.length).toBeGreaterThan(0);
    expect(JSON.stringify(sink.records)).not.toContain(MARKER);
  });
});
