import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { OPERATIONS } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { clientSettingsFrom } from '../settings';
import {
  SERVICE_WORKER_ENABLED,
  SUPPORTED_API_CONTRACT_RANGE,
  buildIdentityFrom,
  identityDocument,
  identityOfSettings,
} from './identity';

/** The build identity (FIX-HO-018 test matrix T-ID-*; Client Experience Standard section 11). */

describe('the build identity', () => {
  it('names the five fields of section 11 (T-ID-1, AC-1)', () => {
    const document = identityDocument(
      buildIdentityFrom({
        version: 'abc123',
        buildId: 'b-1',
        deployedAt: '2026-11-24T10:00:00.000Z',
      }),
    );
    expect(document).toEqual({
      app_name: 'homeowner-web',
      app_version: 'abc123',
      build_id: 'b-1',
      deployed_at: '2026-11-24T10:00:00.000Z',
      supported_api_contract_range: '>=1.0.0 <2.0.0',
    });
  });

  it('never carries free text: an unsafe or missing value is "unknown"', () => {
    const identity = buildIdentityFrom({
      version: 'a b<script>',
      buildId: undefined,
      deployedAt: 'yesterday',
    });
    expect(identity).toMatchObject({
      appVersion: 'unknown',
      buildId: 'unknown',
      deployedAt: 'unknown',
    });
  });

  it('matches the contract the client is generated from: every operation under /api/v1 (bar the unversioned health probes), openapi 1.x (T-ID-2)', () => {
    expect(SUPPORTED_API_CONTRACT_RANGE).toBe('>=1.0.0 <2.0.0');
    for (const operation of Object.values(OPERATIONS)) {
      const versioned = operation.path.startsWith('/api/v1');
      expect(versioned || operation.path.startsWith('/health/'), operation.path).toBe(true);
    }
    const contract = readFileSync(
      join(__dirname, '../../../../../contracts/api/openapi.yaml'),
      'utf8',
    );
    expect(/^info:\n(?:\s+.*\n)*?\s+version: 1\.\d+\.\d+$/m.test(contract)).toBe(true);
  });

  it('is carried by the browser settings: Next’s build id when there is one (D9)', () => {
    const base = {
      PUBLIC_APP_ENV: 'development' as const,
      PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
      PUBLIC_AUTH_PROVIDER: 'fixture' as const,
      SERVICE_VERSION: 'abc123',
    };
    const settings = clientSettingsFrom({
      ...base,
      BUILD_ID: 'zUShlxZfYAl91JIY7Y7Ox',
      DEPLOYED_AT: '2026-11-24T10:00:00.000Z',
    });
    expect(settings.client).toEqual({
      app: 'homeowner-web',
      version: 'abc123',
      buildId: 'zUShlxZfYAl91JIY7Y7Ox',
    });
    expect(identityDocument(identityOfSettings(settings))).toMatchObject({
      build_id: 'zUShlxZfYAl91JIY7Y7Ox',
      deployed_at: '2026-11-24T10:00:00.000Z',
    });
    expect(clientSettingsFrom(base).client.buildId).toBe('abc123');
    expect(clientSettingsFrom(base).release.deployedAt).toBe('unknown');
  });

  it('registers a worker only where the server runs a built app (never under next dev)', () => {
    const base = {
      PUBLIC_APP_ENV: 'development' as const,
      PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
      PUBLIC_AUTH_PROVIDER: 'fixture' as const,
      SERVICE_VERSION: 'abc123',
    };
    expect(clientSettingsFrom(base).serviceWorkerRuntime).toBe(false);
    expect(clientSettingsFrom({ ...base, BUILT_RUNTIME: true }).serviceWorkerRuntime).toBe(true);
  });

  it('ships with the service worker switched on (the ops fallback flips it, D10)', () => {
    expect(SERVICE_WORKER_ENABLED).toBe(true);
  });
});
