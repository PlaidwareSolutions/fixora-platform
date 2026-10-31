import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadApiContract } from '@fixora/platform-api-contract';
import { describe, expect, test } from 'vitest';

import { apiRoutes } from './routes/index.js';

/**
 * The gate that keeps the running API and the published contract equal (FIX-API-002, decision D7):
 * every route the bootstrap composes is an operation of `contracts/api/openapi.yaml` with the same
 * method, path and operation id, authenticated exactly when the operation names the bearer scheme,
 * and nothing is declared on one side only. The document's own validity and its comparison with
 * the last accepted contract are the platform package's contract suite.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const identity = {
  service_name: 'fixora-api',
  service_version: 'contract',
  environment: 'development',
} as const;

describe('the API and its OpenAPI contract', () => {
  test('declare the same operations, with the same authentication', () => {
    const contract = loadApiContract({ repositoryRoot, baseline: false });
    const declared = apiRoutes(identity)
      .map((route) => ({
        operationId: route.operationId,
        method: route.method,
        path: route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
        authenticated: route.auth === 'authenticated',
      }))
      .sort((a, b) =>
        a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path),
      );
    const published = contract.operations.map((operation) => ({
      operationId: operation.operationId,
      method: operation.method,
      path: operation.path,
      authenticated: operation.security.includes('bearerAuth'),
    }));
    expect(declared).toEqual(published);
    expect(declared.length).toBeGreaterThan(0);
    expect(new Set(declared.map((route) => route.operationId)).size).toBe(declared.length);
  });
});
