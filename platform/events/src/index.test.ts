import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

import * as api from './index.js';
import * as testing from './testing.js';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(packageRoot, file), 'utf8')) as Record<string, unknown>;

describe('the public entry point', () => {
  test('exports exactly the registry, loading and validation capability', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'CATALOG_CLASSIFICATION',
        'CATALOG_PATH',
        'CONSTANT_PATTERN',
        'CONTRACTS_PATH',
        'EVENT_CONTRACT_FINDING_CODES',
        'EVENT_CONTRACT_VIOLATION',
        'EVENT_ERRORS',
        'EVENT_ISSUE_CODES',
        'EVENT_TYPE_PATTERN',
        'EventContractsError',
        'RETENTION_PLACEHOLDER',
        'assertValidEvent',
        'createEventValidator',
        'deriveEventType',
        'eventContractPaths',
        'formatEventContractFinding',
        'loadEventContracts',
      ].sort(),
    );
    // The evaluator, compilation, sealing, the tree builder and the CLI never leave the package.
    const names = Object.keys(api).join(' ');
    for (const forbidden of [
      'Ajv',
      'compile',
      'Schema',
      'seal',
      'build',
      'Tree',
      'Cli',
      'Fixture',
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });

  test('the testing entry exposes fixture trees only', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'buildEventContracts',
      'createFixtureContractTree',
      'createFixtureEventContracts',
    ]);
  });

  test('runtime dependencies are exactly the plan section 1.11 set (D4: ajv only through the catalog)', () => {
    const manifest = readJson('package.json');
    expect(manifest.dependencies).toEqual({
      '@fixora/event-types': 'workspace:*',
      '@fixora/platform-errors': 'workspace:*',
      '@fixora/shared-types': 'workspace:*',
      ajv: 'catalog:',
    });
    expect(manifest.exports).toEqual({
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      './testing': { types: './dist/testing.d.ts', default: './dist/testing.js' },
    });
  });

  test('server-only: the package extends the Node.js preset', () => {
    expect(readJson('tsconfig.json')).toEqual({ extends: '@fixora/tsconfig/node.json' });
  });

  test('the pnpm catalog pins ajv to exactly 8.20.0 (founder decision D4)', () => {
    const workspace = readFileSync(join(packageRoot, '../../pnpm-workspace.yaml'), 'utf8');
    expect(workspace).toMatch(/^ {2}ajv: 8\.20\.0$/m);
    const installed = JSON.parse(
      readFileSync(join(packageRoot, 'node_modules/ajv/package.json'), 'utf8'),
    ) as { version: string };
    expect(installed.version).toBe('8.20.0');
  });
});
