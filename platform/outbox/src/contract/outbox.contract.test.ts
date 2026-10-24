/**
 * FIX-EVT-002 against the real contract tree (`pnpm test:contract`, run in CI on every pull
 * request): every canonical example of every REGISTERED event in `contracts/events` is appended
 * through the outbox and must come back as exactly that example after the documented
 * normalisation (instants as `toISOString()`, UUIDs in lower case). PENDING identities and unknown
 * versions are refused before any statement.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EventEnvelope } from '@fixora/event-types';
import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import {
  type EventContracts,
  type EventValidator,
  createEventValidator,
  eventContractPaths,
  loadEventContracts,
} from '@fixora/platform-events';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { beforeAll, describe, expect, test } from 'vitest';

import { INSERT_OUTBOX_EVENT_SQL, type OutboxEventInput, createOutbox } from '../append.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const contractsRoot = join(repoRoot, 'contracts', 'events');

let contracts: EventContracts;
let validator: EventValidator;
beforeAll(async () => {
  contracts = await loadEventContracts(eventContractPaths(repoRoot));
  validator = createEventValidator(contracts);
});

function fakeTransaction() {
  const calls: { sql: string; params: readonly QueryParam[] | undefined }[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({ rows: [], rowCount: 1 } as unknown as QueryResult<Row>);
    },
  };
  return { tx, calls };
}

function examplesOf(schemaPath: string): { name: string; event: EventEnvelope }[] {
  const file = join(contractsRoot, schemaPath.replace(/\.schema\.json$/, '.examples.json'));
  return (
    JSON.parse(readFileSync(file, 'utf8')) as { examples: { name: string; event: EventEnvelope }[] }
  ).examples;
}

/** The outbox input a producer would pass to record `event`. */
function inputOf(event: EventEnvelope): OutboxEventInput {
  return {
    event_type: event.event_type,
    event_version: event.event_version,
    producer: event.metadata.producer,
    aggregate_type: event.aggregate_type,
    aggregate_id: event.aggregate_id,
    occurred_at: new Date(event.occurred_at),
    actor_type: event.actor_type,
    actor_id: event.actor_id,
    market_id: event.market_id,
    causation_id: event.causation_id,
    payload: event.payload,
  };
}

const append = (event: EventEnvelope, tx: Transaction, overrides: Partial<OutboxEventInput> = {}) =>
  runWithContext({ correlation_id: event.correlation_id }, () =>
    createOutbox({
      validator,
      now: () => new Date(event.recorded_at),
      generateId: () => event.event_id,
    }).append(tx, { ...inputOf(event), ...overrides }),
  );

describe('the outbox on the real contracts tree', () => {
  test('there is at least one REGISTERED event with canonical examples', () => {
    expect(contracts.registered.length).toBeGreaterThan(0);
  });

  test('every canonical example of every REGISTERED event is appended as exactly that event', async () => {
    let appended = 0;
    for (const entry of contracts.registered) {
      const examples = examplesOf(entry.schema_path);
      expect(examples.length).toBeGreaterThan(0);
      for (const { event } of examples) {
        const { tx, calls } = fakeTransaction();
        const recorded = await append(event, tx);
        expect(validator.validateEvent(recorded).ok).toBe(true);
        const { occurred_at, recorded_at, ...rest } = recorded;
        const { occurred_at: exOccurred, recorded_at: exRecorded, ...exRest } = event;
        expect(rest).toEqual(exRest);
        expect(Date.parse(occurred_at)).toBe(Date.parse(exOccurred));
        expect(Date.parse(recorded_at)).toBe(Date.parse(exRecorded));
        expect(occurred_at).toBe(new Date(exOccurred).toISOString());
        expect(calls).toHaveLength(1);
        expect(calls[0]?.sql).toBe(INSERT_OUTBOX_EVENT_SQL);
        appended += 1;
      }
    }
    expect(appended).toBeGreaterThanOrEqual(2);
  });

  test('AC-03: a PENDING identity and an unregistered version are refused before any statement', async () => {
    const [entry] = contracts.registered;
    const [example] = examplesOf(entry?.schema_path ?? '');
    if (example === undefined) throw new Error('no canonical example');
    expect(contracts.statusOf('fixora.customer_identity.consent_withdrawn', 1)).toBe('PENDING');
    const { tx, calls } = fakeTransaction();
    for (const overrides of [
      { event_type: 'fixora.customer_identity.consent_withdrawn' },
      { event_version: 2 },
      { producer: 'operations' },
    ]) {
      const error = await append(example.event, tx, overrides).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(isAppError(error) ? error.code : error).toBe('EVENT_CONTRACT_VIOLATION');
    }
    expect(calls).toHaveLength(0);
  });
});
