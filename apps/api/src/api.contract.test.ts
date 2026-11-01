import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONTRACT_GRAMMAR, PATH_PREFIXES, loadApiContract } from '@fixora/platform-api-contract';
import { IDEMPOTENCY_KEY_HEADER } from '@fixora/platform-idempotency';
import { describe, expect, test } from 'vitest';

import { API_PREFIX, ROUTE_GRAMMAR, UNVERSIONED_PREFIXES } from './http/router.js';
import { apiRoutes } from './routes/index.js';

/**
 * The gate that keeps the running API and the published contract equal (FIX-API-002, decision D7):
 * every route the bootstrap composes is an operation of `contracts/api/openapi.yaml` with the same
 * method, path and operation id, authenticated exactly when the operation names the bearer scheme, idempotent exactly when it requires the `Idempotency-Key` header,
 * and nothing is declared on one side only. The document's own validity and its comparison with
 * the last accepted contract are the platform package's contract suite.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const compare = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
const identity = {
  service_name: 'fixora-api',
  service_version: 'contract',
  environment: 'development',
} as const;

const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };

describe('the API and its OpenAPI contract', () => {
  test('declare the same operations, with the same authentication', () => {
    const contract = loadApiContract({ repositoryRoot, baseline: false });
    const declared = apiRoutes(identity, HEALTH)
      .map((route) => ({
        operationId: route.operationId,
        method: route.method,
        path: route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
        authenticated: route.auth === 'authenticated',
        idempotent: route.idempotency === 'required',
        versioned: route.concurrency === 'expected-version',
        stream: route.stream !== undefined,
      }))
      .sort((a, b) => (a.path === b.path ? compare(a.method, b.method) : compare(a.path, b.path)));
    const published = contract.operations.map((operation) => ({
      operationId: operation.operationId,
      method: operation.method,
      path: operation.path,
      authenticated: operation.security.includes('bearerAuth'),
      idempotent: operation.idempotent,
      versioned: operation.versioned,
      stream: operation.stream,
    }));
    expect(declared).toEqual(published);
    // a provider webhook is exactly a signature route, and only one lives under /webhooks (FIX-API-005)
    for (const route of apiRoutes(identity, HEALTH))
      expect(route.auth === 'signature', route.operationId).toBe(
        route.path.startsWith('/webhooks/'),
      );
    expect(declared.length).toBeGreaterThan(0);
    expect(new Set(declared.map((route) => route.operationId)).size).toBe(declared.length);
  });

  test('the router and the contract pipeline share one grammar for paths and operation ids', () => {
    expect(ROUTE_GRAMMAR.literalSegment.source).toBe(CONTRACT_GRAMMAR.literalSegment.source);
    expect(ROUTE_GRAMMAR.parameterName.source).toBe(CONTRACT_GRAMMAR.parameterName.source);
    expect(ROUTE_GRAMMAR.operationId.source).toBe(CONTRACT_GRAMMAR.operationId.source);
    expect([API_PREFIX, ...UNVERSIONED_PREFIXES]).toEqual([...PATH_PREFIXES]);
    expect(IDEMPOTENCY_KEY_HEADER).toBe('idempotency-key'); // the header name the contract rule recognises
  });
});
