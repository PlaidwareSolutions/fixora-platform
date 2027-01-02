import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  BROWSER_SIGN_IN_ALERTS,
  BROWSER_SIGN_IN_APPS,
  BROWSER_SIGN_IN_FAILURES,
  BROWSER_SIGN_IN_STEPS,
  DENY_ALL_AUTHORIZER,
} from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { UNSELECTED_PROVIDER } from '../http/authentication.js';
import { createRouter } from '../http/router.js';
import { type ApiServer, createApiServer } from '../http/server.js';
import { browserSignInRoutes } from '../routes/browser-sign-in.js';
import { type IdentityApi, startIdentityApi } from '../test-support/identity-api.js';
import { createBrowserSignInReports } from './browser-sign-in-reports.js';

/** G-PROD-006-4, over the real pipeline and the real list of failed jobs. */
describe('POST /api/v1/auth/sign-in-failures', () => {
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const exporter = createMemoryExporter();
  const sink = createMemorySink();
  const servers: ApiServer[] = [];
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  /** One more `fixora-api`; `written` is where the record goes. */
  async function start(written: Database): Promise<string> {
    const logger = createLogger({ identity, sink, level: 'debug' });
    const take = createBrowserSignInReports({
      database: written,
      logger,
      telemetry: createTelemetry({ identity, exporter }),
    });
    const server = createApiServer({
      router: createRouter(browserSignInRoutes({ take })),
      logger,
      database: a().database,
      provider: UNSELECTED_PROVIDER,
      authorizer: DENY_ALL_AUTHORIZER,
      settings: { bodyLimitBytes: 4096, requestTimeoutMs: 5000 },
    });
    servers.push(server);
    const { port } = await server.listen(0, '127.0.0.1');
    return `http://127.0.0.1:${String(port)}/api/v1/auth/sign-in-failures`;
  }

  beforeAll(async () => {
    api = await startIdentityApi({});
  });
  afterAll(async () => {
    for (const server of servers) await server.close(1000);
    await api?.close();
  });
  const records = () =>
    a().database.transaction(async (tx) => {
      const found = await tx.query(
        "SELECT * FROM platform.job_failures WHERE job_type LIKE 'browser-sign-in-%'",
        [],
      );
      return found.rows;
    });
  beforeEach(async () => {
    sink.clear();
    await a().database.transaction((tx) =>
      tx.query("DELETE FROM platform.job_failures WHERE job_type LIKE 'browser-sign-in-%'", []),
    );
  });

  const fault = { app: 'homeowner', step: 'code_send', kind: 'unavailable' };
  const send = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
    const answer = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: answer.status, text: await answer.text() };
  };

  test('three faults open one record, which holds nothing the sender chose but the app', async () => {
    const url = await start(a().database);
    const correlation = randomUUID();
    for (let turn = 0; turn < 3; turn += 1) {
      const answer = await send(url, fault, {
        'x-correlation-id': correlation,
        'user-agent': 'needle-agent',
        cookie: 'needle=1',
      });
      expect(answer.status).toBe(202);
      expect(JSON.parse(answer.text)).toMatchObject({ data: { received: true } });
    }
    const { jobType, jobId, code } = BROWSER_SIGN_IN_ALERTS.homeowner;
    await vi.waitFor(async () => {
      expect(await records()).toEqual([
        expect.objectContaining({
          job_type: jobType,
          job_id: jobId,
          last_error_code: code,
          entity_type: null,
          entity_id: null,
          status: 'open',
        }),
      ]);
    });
    const kept = JSON.stringify(await records());
    expect(kept).not.toContain(correlation);
    expect(kept).not.toContain('needle');
    expect(JSON.stringify([sink.records, exporter.records])).not.toContain('needle');
  });

  test.each([
    ['as a value', { ...fault, kind: 'needle@example.test' }],
    ['as one more field', { ...fault, email: 'needle@example.test' }],
    ['as the name of a field', { ...fault, 'needle@example.test': 'x' }],
    ['as a code', { ...fault, code: 'needle-482913' }],
  ])('an address or a code %s is refused and repeated nowhere', async (_how, body) => {
    const url = await start(a().database);
    for (let turn = 0; turn < 3; turn += 1) {
      const answer = await send(url, body);
      expect(answer.status).toBe(400);
      expect(answer.text).toContain('AUTH_SIGN_IN_REPORT_INVALID');
      expect(answer.text).not.toContain('needle');
    }
    expect(sink.records.length).toBeGreaterThan(0);
    expect(JSON.stringify([sink.records, exporter.records])).not.toContain('needle');
    expect(await records()).toEqual([]);
  });

  test.each([
    ['down', () => Promise.reject(new Error('needle'))],
    ['not answering', () => new Promise<never>(() => undefined)],
  ])('with the database %s the app has its answer', async (_how, transaction) => {
    const url = await start({ ...a().database, transaction } as Database);
    for (let turn = 0; turn < 4; turn += 1) expect((await send(url, fault)).status).toBe(202);
    expect(JSON.stringify(sink.records)).not.toContain('needle');
  });

  test('the published contract lists the same words', () => {
    const contract = JSON.parse(
      readFileSync(
        new URL('../../../../contracts/generated/api/openapi.json', import.meta.url),
        'utf8',
      ),
    ) as {
      components: { schemas: Record<string, { properties?: Record<string, { enum?: string[] }> }> };
    };
    const report = Object.values(contract.components.schemas).find(
      (schema) =>
        schema.properties?.step !== undefined &&
        schema.properties.kind !== undefined &&
        schema.properties.app !== undefined,
    );
    expect(report?.properties?.app?.enum).toEqual([...BROWSER_SIGN_IN_APPS]);
    expect(report?.properties?.step?.enum).toEqual([...BROWSER_SIGN_IN_STEPS]);
    expect(report?.properties?.kind?.enum).toEqual([...BROWSER_SIGN_IN_FAILURES]);
  });
});
