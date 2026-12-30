import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Database } from '@fixora/platform-database';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { registerPaymentProviders } from '@fixora/platform-payments';
import { createScriptedPaymentProvider } from '@fixora/platform-payments/testing';
import { expect, test } from 'vitest';

import { watchProviderReads } from './provider-read-alert.js';

/**
 * G-COM-002-5: no test starts the API with a real provider, so this holds that the bootstrap hands
 * Commerce the watched ports, never the plain ones.
 */
test('the bootstrap composes Commerce with the watched provider reads', () => {
  const source = readFileSync(fileURLToPath(new URL('../bootstrap.ts', import.meta.url)), 'utf8');
  expect(source.match(/payments\.providers/g)).toHaveLength(1);
  expect(source).toMatch(/providers: watchProviderReads\(payments\.providers, \{/);
});

/**
 * A refused key does not prove that a money call did nothing (ADR-0021 SC-8). So the mark only tells staff
 * about a read, and no payment rule may see it.
 */
test('only the watch of the reads asks whether a key or account was refused', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const users = ['apps', 'domains', 'packages', 'platform'].flatMap((area) =>
    readdirSync(join(root, area))
      .map((name) => join(root, area, name, 'src'))
      .filter((source) => existsSync(source))
      .flatMap((source) =>
        readdirSync(source, { recursive: true, encoding: 'utf8' })
          .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
          .map((file) => join(source, file)),
      )
      .filter((file) => /\bisAccessRefused\b/.test(readFileSync(file, 'utf8'))),
  );
  expect(users.map((file) => relative(root, file)).sort()).toEqual([
    'apps/api/src/composition/provider-read-alert.ts',
    'platform/adapters/src/failure.ts',
    'platform/adapters/src/index.ts',
  ]);
});

/** A field a port gains later must not be lost, or the API would not start with the watched ports. */
test('the watched ports keep every field of the ports', () => {
  const { gateway, payouts } = createScriptedPaymentProvider().providers;
  const identity = {
    service_name: 'fixora-api',
    service_version: 'test',
    environment: 'development',
  } as const;
  const watched = watchProviderReads(
    registerPaymentProviders({
      gateway: { ...gateway, laterField: 'kept' } as typeof gateway,
      payouts: { ...payouts, laterField: 'kept' } as typeof payouts,
    }),
    {
      database: {} as Database,
      logger: createLogger({ identity, sink: createMemorySink() }),
      telemetry: createTelemetry({ identity, exporter: createMemoryExporter() }),
    },
  );
  expect(watched.gateway).toMatchObject({ provider: gateway.provider, laterField: 'kept' });
  expect(watched.payouts).toMatchObject({ provider: payouts.provider, laterField: 'kept' });
  expect(Object.keys(watched.gateway).sort()).toEqual(
    [...Object.keys(gateway), 'laterField'].sort(),
  );
});
