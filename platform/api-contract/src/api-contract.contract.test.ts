import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { loadApiContract } from './load.js';

/**
 * AC-01: the repository's real `contracts/api/openapi.yaml` is valid, its generated artefacts are
 * current, and it breaks nothing in the last accepted contract on `origin/main` (absent until this
 * pipeline's own introduction merges). Runs under `pnpm test` and `pnpm test:contract`, and
 * therefore in CI.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('the repository API contract', () => {
  test('loads, is current and breaks nothing against origin/main', () => {
    const contract = loadApiContract({ repositoryRoot });
    expect(contract.info.title).toBe('Fixora API');
    expect(['compared', 'absent']).toContain(contract.baseline);
    expect(contract.operations.map((operation) => operation.operationId)).toContain('getApiRoot');
    expect(contract.operations.find((operation) => operation.operationId === 'getApiRoot')).toEqual(
      {
        operationId: 'getApiRoot',
        method: 'GET',
        path: '/api/v1',
        security: [],
      },
    );
  });
});
