import { randomUUID } from 'node:crypto';

import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import {
  createLogger,
  createMemorySink,
  createTelemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { readOpenJobFailures } from '@fixora/platform-outbox';
import {
  createScriptedPaymentProvider,
  fail,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type IdentityApi, startIdentityApi } from '../test-support/identity-api.js';
import {
  PROVIDER_READ_ALERT_JOB_ID,
  PROVIDER_READ_ALERT_JOB_TYPE,
  watchProviderReads,
} from './provider-read-alert.js';

/** G-COM-002-5 (Z-36): a refused key becomes visible, over the real list of failed jobs. */
describe('a failed read of the payment provider by the API', () => {
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const REFERENCE = 'acct_needle1/pi_needle2';
  const query = { subject: 'CAPTURE', providerReference: REFERENCE } as const;
  const context = { correlationId: randomUUID(), cancellation: new AbortController().signal };

  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  beforeAll(async () => {
    api = await startIdentityApi({});
  });
  afterAll(async () => {
    await api?.close();
  });

  const setup = (database = a().database) => {
    const fake = createScriptedPaymentProvider();
    const exporter = createMemoryExporter();
    const sink = createMemorySink();
    const providers = watchProviderReads(fake.providers, {
      database,
      logger: createLogger({ identity, sink }),
      telemetry: createTelemetry({ identity, exporter }),
    });
    const read = () => providers.gateway.getPaymentStatus(query, context);
    return { fake, exporter, sink, providers, read };
  };
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const open = async () =>
    (
      await inContext(() =>
        a().database.transaction((tx) => readOpenJobFailures(tx, { limit: 1_000 })),
      )
    ).filter((row) => row.job_type === PROVIDER_READ_ALERT_JOB_TYPE);
  const good = succeed({ found: false });

  beforeEach(async () => {
    const { fake, read } = setup();
    fake.scripts.getPaymentStatus.script(good);
    await inContext(read);
    expect(await open()).toEqual([]);
  });

  test.each([PROVIDER_REJECTED, PROVIDER_INVALID_RESPONSE])(
    '$code opens one record at once, the failure still reaches the caller, and the next answered read closes it',
    async (definition) => {
      const { fake, exporter, sink, read, providers } = setup();
      const refused = scriptedFailure(definition, 'getPaymentStatus');
      fake.scripts.getPaymentStatus.script(refused, refused);
      for (let turn = 0; turn < 2; turn += 1) {
        await expect(inContext(read)).rejects.toMatchObject({ code: definition.code });
      }
      const records = await open();
      expect(records).toEqual([
        expect.objectContaining({
          job_id: PROVIDER_READ_ALERT_JOB_ID,
          entity_type: null,
          entity_id: null,
          last_error_code: definition.code,
          attempt_count: 1,
        }),
      ]);
      const counted = exporter.records.map((r) => ('labels' in r ? r.labels : null));
      const labels = { operation: 'getPaymentStatus', error_code: definition.code };
      expect(counted).toEqual([labels, labels]);
      expect(JSON.stringify([records, exporter.records, sink])).not.toContain('needle');

      // any read the provider answers shows that the key works again
      fake.scripts.getPayeeStatus.script(succeed({ status: 'ACTIVE' }));
      await inContext(() =>
        providers.payouts.getPayeeStatus({ payeeReference: 'acct_needle1' }, context),
      );
      expect(await open()).toEqual([]);
      expect(exporter.records).toHaveLength(2);
    },
  );

  test('the codes of an outage, and any other failure, are counted and open no record', async () => {
    const { fake, exporter, read } = setup();
    fake.scripts.getPaymentStatus.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
      scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'getPaymentStatus'),
      fail(new Error(`a defect about ${REFERENCE}`)),
    );
    for (let turn = 0; turn < 3; turn += 1) await expect(inContext(read)).rejects.toBeDefined();
    expect(exporter.records.map((r) => ('labels' in r ? r.labels.error_code : null))).toEqual([
      'PROVIDER_UNAVAILABLE',
      'PROVIDER_OUTCOME_UNKNOWN',
      'PROVIDER_OUTCOME_UNKNOWN',
    ]);
    expect(await open()).toEqual([]);
    expect(JSON.stringify(exporter.records)).not.toContain('needle');
  });

  test('a money call is passed on unwatched: it neither counts, opens nor closes', async () => {
    const { fake, exporter, read, providers } = setup();
    fake.scripts.getPaymentStatus.script(scriptedFailure(PROVIDER_REJECTED, 'getPaymentStatus'));
    await expect(inContext(read)).rejects.toBeDefined();
    fake.scripts.capture.script(
      scriptedFailure(PROVIDER_REJECTED, 'capture'),
      succeed({ status: 'SUCCEEDED' }),
    );
    const capture = () => providers.gateway.capture({} as never, context);
    await expect(inContext(capture)).rejects.toMatchObject({ code: 'PROVIDER_REJECTED' });
    await inContext(capture);
    expect(exporter.records).toHaveLength(1);
    expect(await open()).toHaveLength(1);
  });

  test('a database that refuses changes neither the answer nor the failure', async () => {
    const broken = { transaction: () => Promise.reject(new Error(REFERENCE)) } as never;
    const { fake, sink, read } = setup(broken);
    fake.scripts.getPaymentStatus.script(
      good,
      scriptedFailure(PROVIDER_REJECTED, 'getPaymentStatus'),
    );
    expect(await inContext(read)).toEqual({ found: false });
    await expect(inContext(read)).rejects.toMatchObject({ code: 'PROVIDER_REJECTED' });
    expect(JSON.stringify(sink)).toContain('was not updated');
    expect(JSON.stringify(sink)).not.toContain('needle');
  });
});
