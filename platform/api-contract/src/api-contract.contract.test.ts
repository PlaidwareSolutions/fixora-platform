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

/**
 * The reference the last accepted contract is read from: `origin/main` by default, another
 * reference through `FIXORA_CONTRACT_BASELINE` (a checkout whose main is `upstream/main`), or `none`
 * to skip the comparison (a source archive without git). CI never sets it.
 */
function baselineOption(): { baseline?: string | false } {
  const configured = process.env.FIXORA_CONTRACT_BASELINE;
  if (configured === undefined || configured === '') return {};
  return { baseline: configured === 'none' ? false : configured };
}

describe('the repository API contract', () => {
  test('loads, is current and breaks nothing against the last accepted contract', () => {
    const contract = loadApiContract({ repositoryRoot, ...baselineOption() });
    expect(contract.info.title).toBe('Fixora API');
    expect(['compared', 'absent', 'skipped']).toContain(contract.baseline);
    if (process.env.FIXORA_CONTRACT_BASELINE === undefined) {
      expect(contract.baseline).not.toBe('skipped');
    }
    expect(contract.operations.map((operation) => operation.operationId)).toContain('getApiRoot');
    expect(contract.operations.find((operation) => operation.operationId === 'getApiRoot')).toEqual(
      {
        operationId: 'getApiRoot',
        method: 'GET',
        path: '/api/v1',
        security: [],
        idempotent: false,
        versioned: false,
        stream: false,
        errorCodes: [],
      },
    );
  });
});
