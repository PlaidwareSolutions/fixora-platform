import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { OPERATIONS } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { clientSettingsFrom } from '../settings';
import {
  API_VERSION_TOKEN,
  SERVICE_WORKER_ENABLED,
  SUPPORTED_API_CONTRACT_RANGE,
  buildIdentityFrom,
  identityDocument,
  identityOfSettings,
  reportedBuildId,
} from './identity';

/** The build identity (FIX-TECH-015 D9, the FIX-HO-018 T-ID-* tests; Client Experience Standard section 11). */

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
      app_name: 'technician-web',
      app_version: 'abc123',
      build_id: 'bb-1',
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

  it('derives a build id the API header grammar always accepts, even when Next’s id starts with _ or - (T-ID-3, review m4)', () => {
    for (const nextId of ['_abcDEF123', '-xyz_9', 'GWjFoHdEDQWN0M6i9KcaJ', 'a'.repeat(63)]) {
      const derived = reportedBuildId(nextId);
      expect(derived, nextId).toBe(`b${nextId}`);
      expect(API_VERSION_TOKEN.test(derived ?? ''), nextId).toBe(true);
    }
    for (const bad of [undefined, '', 'has space', 'a'.repeat(64), 'x/y']) {
      expect(reportedBuildId(bad), String(bad)).toBeUndefined();
    }
  });

  it('repeats the API’s header grammar exactly (fails when apps/api changes it, review m4)', () => {
    const api = readFileSync(join(__dirname, '../../../../api/src/http/client-headers.ts'), 'utf8');
    const declared = /const VERSION_TOKEN = (\/.+\/);/.exec(api)?.[1];
    expect(declared).toBe(String(API_VERSION_TOKEN));
    expect(api).toContain('client_build_id: VERSION_TOKEN');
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
      BUILD_ID: '_UShlxZfYAl91JIY7Y7Ox',
      DEPLOYED_AT: '2026-11-24T10:00:00.000Z',
    });
    // the API header, /version and the worker carry the same derived value (m4)
    expect(settings.client).toEqual({
      app: 'technician-web',
      version: 'abc123',
      buildId: 'b_UShlxZfYAl91JIY7Y7Ox',
    });
    expect(identityDocument(identityOfSettings(settings))).toMatchObject({
      build_id: 'b_UShlxZfYAl91JIY7Y7Ox',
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
