import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import { type DatabaseTestAdmin, createDatabaseTestAdmin } from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { startApi } from './bootstrap.js';
import type { ListeningAddress } from './http/server.js';

/**
 * The API smoke test (FIX-API-001, decision D9): the real bootstrap against the PostgreSQL named by
 * `DATABASE_URL` (the dedicated test database, under the shared marker guard, with the fourteen
 * schemas provisioned so the baseline assertion passes) on an ephemeral port; the root route, an
 * unknown route and a credentialed request are probed end to end; the abort signal stops it and
 * everything closes. Fails closed without the variable.
 */
function required(name: 'DATABASE_URL'): string {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new Error(`${name} must be set; the fixora-api smoke test fails closed without it`);
  }
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return raw;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('fixora-api bootstrap against the real database', () => {
  const sink = createMemorySink();
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(required('DATABASE_URL')) },
      logger,
    });
    admin = createDatabaseTestAdmin(database);
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('starts on an ephemeral port, answers the root, an unknown route and a credentialed request, stops on the signal and closes everything', async () => {
    const controller = new AbortController();
    let bound: ListeningAddress | undefined;
    let listening: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      listening = resolve;
    });
    const run = startApi({
      source: {
        APP_ENV: 'development',
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-api',
        SERVICE_VERSION: 'smoke-1',
        DATABASE_URL: required('DATABASE_URL'),
        PORT: '0',
        API_BODY_LIMIT_BYTES: '65536',
        API_REQUEST_TIMEOUT_MS: '5000',
      },
      signal: controller.signal,
      sink,
      onListening: (address) => {
        bound = address;
        listening();
      },
    });
    await Promise.race([ready, run]);
    expect(bound).toBeDefined();
    expect(bound?.port).toBeGreaterThan(0);
    const base = `http://127.0.0.1:${String(bound?.port ?? 0)}`;

    const root = await fetch(`${base}/api/v1`, {
      headers: { 'x-correlation-id': 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC' },
    });
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(root.headers.get('x-correlation-id')).toBe('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    expect(root.headers.get('x-request-id')).toMatch(UUID);
    expect(await root.json()).toEqual({
      data: {
        service_name: 'fixora-api',
        service_version: 'smoke-1',
        environment: 'development',
        api_version: 'v1',
      },
      meta: {
        request_id: root.headers.get('x-request-id'),
        correlation_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      },
    });

    const missing = await fetch(`${base}/api/v1/nothing/here`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      error: { code: 'API_ROUTE_NOT_FOUND', retryable: false },
      meta: { request_id: missing.headers.get('x-request-id') },
    });

    const credentialed = await fetch(`${base}/api/v1`, {
      headers: { authorization: 'Bearer smoke-token-that-no-provider-can-verify' },
    });
    expect(credentialed.status).toBe(503);
    expect(await credentialed.json()).toMatchObject({
      error: { code: 'AUTH_PROVIDER_UNAVAILABLE', retryable: true },
    });

    controller.abort();
    await run;
    await expect(fetch(`${base}/api/v1`)).rejects.toThrow();

    const messages = sink.records.map((record) => record.message);
    expect(messages).toContain('fixora-api started: listening');
    expect(messages.filter((message) => message === 'api request')).toHaveLength(3);
    expect(messages.at(-1)).toBe('fixora-api stopped');
    const text = JSON.stringify(sink.records);
    expect(text).not.toContain(required('DATABASE_URL'));
    expect(text).not.toContain('smoke-token-that-no-provider-can-verify');
  });
});
