import { createHmac, randomUUID } from 'node:crypto';

import { DENY_ALL_AUTHORIZER } from '@fixora/platform-auth';
import { SecretValue } from '@fixora/platform-config';
import type { Database } from '@fixora/platform-database';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { REFUSED_REPORT_ALERT } from '@fixora/platform-payments';
import {
  STRIPE_WEBHOOK_API_VERSION,
  createStripeWebhookVerifier,
} from '@fixora/platform-payments-stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { UNSELECTED_PROVIDER } from '../http/authentication.js';
import { createRouter } from '../http/router.js';
import { type ApiServer, createApiServer } from '../http/server.js';
import { paymentWebhookRoutes } from '../routes/payments-webhook.js';
import { type IdentityApi, startIdentityApi } from '../test-support/identity-api.js';
import { watchRefusedReports } from './refused-reports.js';

/** G-PROD-006-5, over the real pipeline, the Stripe verifier and the real list of failed jobs. */
describe('payment reports that Fixora refuses', () => {
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const secret = `whsec_${randomUUID()}`;
  const exporter = createMemoryExporter();
  const sink = createMemorySink();
  const servers: ApiServer[] = [];
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  /** One more `fixora-api` on the same database; `written` is where the record goes. */
  async function start(written: Database): Promise<string> {
    const logger = createLogger({ identity, sink, level: 'debug' });
    const server = createApiServer({
      router: createRouter(
        paymentWebhookRoutes(
          watchRefusedReports(
            {
              provider: 'stripe',
              verifier: createStripeWebhookVerifier({ secret: new SecretValue(secret) }),
              database: a().database,
              recorder: {
                record: () => Promise.resolve('RECORDED'),
                recordUnreadable: () => Promise.resolve('TOLD'),
              },
              payeeChanged: () => Promise.resolve(),
            },
            {
              database: written,
              logger,
              telemetry: createTelemetry({ identity, exporter }),
            },
          ),
        ),
      ),
      logger,
      database: a().database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    servers.push(server);
    const { port } = await server.listen(0, '127.0.0.1');
    return `http://127.0.0.1:${String(port)}/webhooks/payments/stripe`;
  }

  let first = '';
  let second = '';
  beforeAll(async () => {
    api = await startIdentityApi({});
    first = await start(api.database);
    second = await start(api.database);
  });
  afterAll(async () => {
    for (const server of servers) await server.close(1000);
    await api?.close();
  });
  const records = () =>
    a().database.transaction(async (tx) => {
      const found = await tx.query('SELECT * FROM platform.job_failures WHERE job_type = $1', [
        REFUSED_REPORT_ALERT.jobType,
      ]);
      return found.rows;
    });
  beforeEach(async () => {
    await a().database.transaction((tx) =>
      tx.query('DELETE FROM platform.job_failures WHERE job_type = $1', [
        REFUSED_REPORT_ALERT.jobType,
      ]),
    );
  });

  /** A company's account that changed: the smallest report Fixora accepts. */
  const report = (changes: Record<string, unknown> = {}) =>
    JSON.stringify({
      id: `evt_${randomUUID().replaceAll('-', '')}`,
      object: 'event',
      api_version: STRIPE_WEBHOOK_API_VERSION,
      account: 'acct_Fx0000needle',
      created: 1_764_590_400,
      livemode: false,
      type: 'account.updated',
      data: { object: { id: 'acct_Fx0000needle', object: 'account' } },
      request: null,
      ...changes,
    });
  const send = async (
    text: string,
    { url = first, signedWith = secret, at = Math.floor(Date.now() / 1000) } = {},
  ) => {
    const signature = createHmac('sha256', signedWith)
      .update(`${String(at)}.${text}`)
      .digest('hex');
    const answer = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${String(at)},v1=${signature}`,
      },
      body: text,
    });
    const body = (await answer.json()) as { error?: { code: string } };
    return [answer.status, body.error?.code ?? null];
  };
  const counted = () =>
    exporter.records.flatMap((one) =>
      'labels' in one && one.name === 'payment_provider.reports_refused' ? [one.labels] : [],
    );
  const oldVersion = () => report({ api_version: '2020-08-27' });

  test('without a valid signature: refused as before, only counted, and nothing is written', async () => {
    let writes = 0;
    const watched = {
      ...a().database,
      transaction: (...args: Parameters<Database['transaction']>) => {
        writes += 1;
        return a().database.transaction(...args);
      },
    } as Database;
    const url = await start(watched);
    const before = counted().length;
    const refused = [401, 'WEBHOOK_SIGNATURE_INVALID'];
    for (let turn = 0; turn < 20; turn += 1) {
      expect(await send(oldVersion(), { url, signedWith: 'whsec_stranger' })).toEqual(refused);
    }
    // expired, and with no signature at all
    expect(await send(report(), { url, at: 1_000 })).toEqual(refused);
    expect((await fetch(url, { method: 'POST', body: oldVersion() })).status).toBe(401);
    expect(writes).toBe(0);
    expect(await records()).toEqual([]);
    expect(counted().slice(before)).toEqual(Array(22).fill({ reason: 'signature' }));
    // the count of writes works: a correctly signed one is written
    await send(oldVersion(), { url });
    await vi.waitFor(() => {
      expect(writes).toBe(1);
    });
  });

  test.each([
    ['another version', { api_version: '2020-08-27' }],
    ['live mode', { livemode: true }],
  ])(
    'correctly signed, of %s: refused as before, and staff are told at once',
    async (_n, changes) => {
      expect(await send(report(changes))).toEqual([400, 'WEBHOOK_PAYLOAD_INVALID']);
      await vi.waitFor(async () => {
        expect(await records()).toEqual([
          expect.objectContaining({
            job_id: REFUSED_REPORT_ALERT.jobId,
            last_error_code: 'PAYMENT_REPORTS_REFUSED',
            entity_type: null,
            entity_id: null,
            status: 'open',
          }),
        ]);
      });
      expect(counted().at(-1)).toEqual({ reason: 'content' });
      expect(JSON.stringify([await records(), sink.records, exporter.records])).not.toContain(
        'needle',
      );
    },
  );

  test('the same report again and many at once, over two instances: one record, and an accepted one does not close it', async () => {
    const same = oldVersion();
    const before = counted().length;
    await Promise.all(
      Array.from({ length: 12 }, (_, n) =>
        send(n % 3 === 0 ? same : oldVersion(), { url: n % 2 === 0 ? first : second }),
      ),
    );
    expect(counted().slice(before)).toHaveLength(12);
    await vi.waitFor(async () => {
      expect(await records()).toHaveLength(1);
    });
    expect(await send(report())).toEqual([202, null]);
    expect(await records()).toEqual([expect.objectContaining({ status: 'open' })]);
  });

  test('a record that cannot be written, or that hangs, changes no answer', async () => {
    for (const transaction of [
      () => Promise.reject(new Error('needle')),
      () => new Promise<never>(() => undefined),
    ]) {
      const url = await start({ ...a().database, transaction } as Database);
      expect(await send(oldVersion(), { url })).toEqual([400, 'WEBHOOK_PAYLOAD_INVALID']);
      expect(await send(report(), { url })).toEqual([202, null]);
    }
    expect(JSON.stringify(sink.records)).toContain('the record of refused payment reports');
    expect(JSON.stringify(sink.records)).not.toContain('needle');
  });
});
