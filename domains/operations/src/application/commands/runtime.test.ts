import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS } from '@fixora/platform-events';
import {
  type Counter,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { describe, expect, test } from 'vitest';

import { OPERATIONS_REQUEST_INVALID } from '../../domain/errors/operations-application-errors.js';
import { caseKindEntry } from '../../domain/value-objects/catalogue.js';
import { intakeSignal } from './case-intake.js';
import { CASE_SIGNALS, type SignalDefinition } from './case-signals.js';
import { OPERATIONS_COMMANDS_COUNTER, type OperationsRuntime, observed } from './runtime.js';

/**
 * What an operator sees of an Operations command: one count and one log line. The counter here is the
 * real one, because it refuses a label outside its grammar; a counter that does nothing hid that the
 * case intake named itself with a colon and so lost both (found on Staging, FIX-VS-009).
 */
const IDENTITY = {
  service_name: 'operations-runtime-test',
  service_version: '0.0.0',
  environment: 'development',
} as const;
const ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000400101';
const TX = {} as Transaction;

function watched(counter?: Counter) {
  const exporter = createMemoryExporter();
  const sink = createMemorySink();
  const runtime = {
    logger: createLogger({ identity: IDENTITY, sink, level: 'debug' }),
    counter:
      counter ??
      createTelemetry({ identity: IDENTITY, exporter }).counter(OPERATIONS_COMMANDS_COUNTER),
    cases: {
      lockCaseSubject: () => Promise.resolve(),
      hasSignal: () => Promise.resolve(true),
    },
  } as unknown as OperationsRuntime;
  return { runtime, exporter, sink };
}

/** The signal with a subject of its kind, whatever the payload: only its name matters here. */
function named(definition: SignalDefinition): SignalDefinition {
  const subjectType = caseKindEntry(definition.caseKind)?.subjectTypes[0];
  if (subjectType === undefined) throw new Error(definition.caseKind);
  return { ...definition, subjectOf: () => ({ subjectType, subjectId: ID }) };
}

describe('the count and the log line of an Operations command', () => {
  test.each(CASE_SIGNALS.map((s) => [s.consumer, s] as const))(
    'the case intake of %s is counted and logged under its own name',
    async (consumer, definition) => {
      const { runtime, exporter, sink } = watched();
      const event = {
        event_id: ID,
        event_type: definition.eventType,
        occurred_at: '2027-01-02T03:48:08.000Z',
        payload: {},
      } as unknown as EventEnvelope;
      await expect(
        intakeSignal(
          { operations: runtime, systemActors: SYSTEM_ACTORS },
          TX,
          named(definition),
          event,
        ),
      ).resolves.toEqual({ effect: 'skipped', reason: 'ALREADY_RECORDED' });

      const operation = `CaseIntake.${consumer}`;
      expect(exporter.records).toEqual([
        expect.objectContaining({
          name: 'operations.commands',
          value: 1,
          labels: { operation, result: 'ok' },
        }),
      ]);
      expect(sink.records).toEqual([
        expect.objectContaining({
          message: 'operations command',
          operation,
          result: 'ok',
          aggregate_type: 'OpsCase',
        }),
      ]);
    },
  );

  test('a count that is refused does not take the log line, nor the result, with it', async () => {
    const { runtime, sink } = watched({
      add: () => {
        throw new TypeError('refused');
      },
    });
    await expect(
      observed(runtime, 'AddNote', { type: 'OpsCase', id: ID }, () => Promise.resolve('done')),
    ).resolves.toBe('done');
    expect(sink.records).toEqual([
      expect.objectContaining({ message: 'operations command', operation: 'AddNote' }),
    ]);
  });

  test('a command that is refused is counted with its code, and its own error is what comes out', async () => {
    const { runtime, exporter } = watched();
    const refusal = new AppError(OPERATIONS_REQUEST_INVALID);
    await expect(
      observed(runtime, 'AddNote', { type: 'OpsCase', id: ID }, () => Promise.reject(refusal)),
    ).rejects.toBe(refusal);
    expect(exporter.records).toEqual([
      expect.objectContaining({
        labels: {
          operation: 'AddNote',
          result: 'refused',
          error_code: OPERATIONS_REQUEST_INVALID.code,
        },
      }),
    ]);
  });
});
