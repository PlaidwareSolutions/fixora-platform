import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { systemActorId } from '@fixora/platform-events';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  AI_MONTHLY_COST_CEILING_MICRO_USD,
  AI_WORKER_KEY,
  type DiagnosisApplication,
  createDiagnosisApplication,
  createStaticMediaConsent,
  createStaticSafetyPolicy,
} from '../../contracts/application.js';
import { aiProviderCallRepository } from '../../infrastructure/repositories/ai-provider-call-repository.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  constraintOf,
  newId,
  openTestDatabase,
  registerVersions,
  rejection,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';

/**
 * FIX-DIAG-012 on a real PostgreSQL: the AI worker's record of a billed provider answer and the
 * monthly read. The table is append only, so each test works in a calendar month of its own.
 */
const identity = {
  service_name: 'fixora-ai-worker',
  service_version: 'test',
  environment: 'development',
} as const;
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;

describe('FIX-DIAG-012: the AI provider cost record and its monthly read', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  let now = new Date('2031-01-15T12:00:00.000Z');
  let app!: DiagnosisApplication;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const record = (
    fields: {
      readonly callId?: string;
      readonly inputUnits?: number;
      readonly outputUnits?: number;
      readonly costMicroUsd?: number | null;
      readonly versions?: {
        readonly modelVersionId: string;
        readonly promptVersionId: string;
        readonly ruleVersionId: string;
      };
      readonly actor?: unknown;
    } = {},
  ) =>
    inTx((tx) =>
      app.commands.recordAiProviderCall(tx, {
        actor: 'actor' in fields ? fields.actor : worker,
        callId: fields.callId ?? newId(),
        inputUnits: fields.inputUnits ?? 100,
        outputUnits: fields.outputUnits ?? 10,
        ...(fields.costMicroUsd === undefined ? {} : { costMicroUsd: fields.costMicroUsd }),
        ...(fields.versions === undefined ? {} : { versions: fields.versions }),
      }),
    );
  const rowCount = async (): Promise<number> =>
    inTx(async (tx) => {
      const result = await tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM diagnosis.ai_provider_calls',
      );
      return Number(result.rows[0]?.n);
    });

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    app = createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger: createLogger({ identity, sink: createMemorySink(), level: 'debug' }),
      telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
      governance: {
        settings: { maxEvidenceReturns: 1, maxWaitSeconds: null, approvedSafetyGuidance: [] },
        mediaLimits: null,
      },
      consent: createStaticMediaConsent(),
      safety: createStaticSafetyPolicy(),
      objectStore: createMemoryObjectStore(),
      audit: (tx, input) => recordAuditEvent(tx, input),
      clock: () => now,
    });
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a month with no call answers zeros beside the ceiling', async () => {
    expect(await app.queries.getAiCost({ month: '2030-02' })).toEqual({
      month: '2030-02',
      period_start: '2030-02-01T00:00:00.000Z',
      period_end: '2030-03-01T00:00:00.000Z',
      currency: 'USD',
      calls: 0,
      unpriced_calls: 0,
      input_units: 0,
      output_units: 0,
      cost_micro_usd: 0,
      monthly_ceiling_micro_usd: 50_000_000,
    });
    expect(AI_MONTHLY_COST_CEILING_MICRO_USD).toBe(50_000_000);
  });

  test('priced and unpriced calls are summed; an unpriced call is counted, never free', async () => {
    now = new Date('2031-01-15T12:00:00.000Z');
    const versions = await inTx((tx) => registerVersions(tx));
    await record({
      inputUnits: 1200,
      outputUnits: 300,
      costMicroUsd: 4500,
      versions: {
        modelVersionId: versions.modelVersionId,
        promptVersionId: versions.promptVersionId,
        ruleVersionId: versions.ruleVersionId,
      },
    });
    await record({ inputUnits: 800, outputUnits: 0, costMicroUsd: 0 });
    await record({ inputUnits: 50, outputUnits: 5 });
    await record({ inputUnits: 7, outputUnits: 1, costMicroUsd: null });
    // absent month: the clock's month
    expect(await app.queries.getAiCost()).toMatchObject({
      month: '2031-01',
      calls: 4,
      unpriced_calls: 2,
      input_units: 2057,
      output_units: 306,
      cost_micro_usd: 4500,
    });
    expect(await app.queries.getAiCost({ month: null })).toMatchObject({ month: '2031-01' });
  });

  test('a month is its UTC bounds: the first instant is in, the next month is out', async () => {
    now = new Date('2031-03-01T00:00:00.000Z');
    await record({ costMicroUsd: 1 });
    now = new Date('2031-03-31T23:59:59.999Z');
    await record({ costMicroUsd: 2 });
    now = new Date('2031-04-01T00:00:00.000Z');
    await record({ costMicroUsd: 40 });
    expect(await app.queries.getAiCost({ month: '2031-03' })).toMatchObject({
      calls: 2,
      cost_micro_usd: 3,
    });
    expect(await app.queries.getAiCost({ month: '2031-04' })).toMatchObject({
      calls: 1,
      cost_micro_usd: 40,
    });
    // December rolls into the next year
    expect(await app.queries.getAiCost({ month: '2031-12' })).toMatchObject({
      period_start: '2031-12-01T00:00:00.000Z',
      period_end: '2032-01-01T00:00:00.000Z',
    });
  });

  test('the same call id again records nothing new', async () => {
    now = new Date('2031-05-10T00:00:00.000Z');
    const callId = newId();
    expect(await record({ callId, costMicroUsd: 9 })).toEqual({ recorded: true });
    expect(await record({ callId, costMicroUsd: 9 })).toEqual({ recorded: false });
    expect(await app.queries.getAiCost({ month: '2031-05' })).toMatchObject({
      calls: 1,
      cost_micro_usd: 9,
    });
  });

  test('only the AI worker records a call', async () => {
    const before = await rowCount();
    for (const actor of [
      { type: 'user', userId: newId() },
      { type: 'system', id: newId() },
      undefined,
    ]) {
      expect(await rejection(record({ actor }))).toBeInstanceOf(TypeError);
    }
    expect(await rowCount()).toBe(before);
  });

  test('a malformed call is a defect and writes nothing', async () => {
    const before = await rowCount();
    const versions = { modelVersionId: newId(), promptVersionId: 'x', ruleVersionId: newId() };
    for (const fields of [
      { callId: 'not-a-uuid' },
      { inputUnits: -1 },
      { inputUnits: 1.5 },
      { outputUnits: Number.NaN },
      { outputUnits: 2 ** 53 },
      { costMicroUsd: -1 },
      { costMicroUsd: 0.5 },
      { versions },
    ]) {
      expect(await rejection(record(fields))).toBeInstanceOf(TypeError);
    }
    expect(await rowCount()).toBe(before);
  });

  test('a malformed month is REQUEST_INVALID naming the field', async () => {
    for (const month of ['2031-13', '2031-00', '2031-1', '31-01', '2031-01-01', '', '1999-12']) {
      const error = await appRejection(app.queries.getAiCost({ month }));
      expect([error.code, error.details], month).toEqual([
        'DIAGNOSIS_REQUEST_INVALID',
        expect.objectContaining({ fields: ['month'] }),
      ]);
    }
  });

  test('the table is append only and keeps the versions together', async () => {
    now = new Date('2031-06-10T00:00:00.000Z');
    const callId = newId();
    await record({ callId, costMicroUsd: 5 });
    for (const statement of [
      `UPDATE diagnosis.ai_provider_calls SET cost_micro_usd = 0 WHERE id = '${callId}'`,
      `DELETE FROM diagnosis.ai_provider_calls WHERE id = '${callId}'`,
      'TRUNCATE diagnosis.ai_provider_calls',
    ]) {
      expect(await rejection(inTx((tx) => tx.query(statement)))).toBeInstanceOf(Error);
    }
    const versions = await inTx((tx) => registerVersions(tx));
    const partial = await rejection(
      inTx((tx) =>
        aiProviderCallRepository.record(tx, {
          id: newId(),
          modelVersionId: versions.modelVersionId,
          promptVersionId: null,
          ruleVersionId: null,
          inputUnits: 1,
          outputUnits: 1,
          costMicroUsd: 1,
          recordedAt: now,
        }),
      ),
    );
    expect(constraintOf(partial)).toBe('ai_provider_calls_versions_check');
    expect(await app.queries.getAiCost({ month: '2031-06' })).toMatchObject({
      calls: 1,
      cost_micro_usd: 5,
    });
  });

  test('the repository refuses a call outside a transaction', async () => {
    const notATransaction = {} as Transaction;
    await expect(
      aiProviderCallRepository.totals(notATransaction, {
        from: now,
        to: new Date(now.getTime() + 1),
      }),
    ).rejects.toThrow(/tx must be a Transaction/);
    await expect(
      aiProviderCallRepository.record(notATransaction, {
        id: newId(),
        modelVersionId: null,
        promptVersionId: null,
        ruleVersionId: null,
        inputUnits: 1,
        outputUnits: 1,
        costMicroUsd: null,
        recordedAt: now,
      }),
    ).rejects.toThrow(/tx must be a Transaction/);
  });
});
