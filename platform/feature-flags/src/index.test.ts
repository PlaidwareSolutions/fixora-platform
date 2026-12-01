import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(readFileSync(resolve(packageRoot, file), 'utf8'));
  if (!isRecord(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed;
};

describe('the package contract', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'MAX_FLAG_KEY_LENGTH',
      'RESOLUTION_REASONS',
      'TARGET_ATTRIBUTES',
      'createFlagCatalog',
      'defineFlag',
      'isFlagDefinition',
      'resolveFlag',
      'rolloutBucket',
    ]);
  });

  test('the testing entry exposes only the in-memory source, and the root entry never does', () => {
    expect(Object.keys(testing)).toEqual(['createInMemoryFlagSource']);
    expect(Object.values(entry)).not.toContain(testing.createInMemoryFlagSource);
  });

  test('targets exactly environment, market, trade and cohort', () => {
    expect(entry.TARGET_ATTRIBUTES).toEqual(['environment', 'market', 'trade', 'cohort']);
  });

  test('depends on no authorisation, policy or configuration package; only the ./store entry reaches the database (FIX-PLAT-010): release control is independent of authority', () => {
    const manifest = readJson('package.json');
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual([
      '.',
      './store',
      './testing',
    ]);
    const dependencies = isRecord(manifest.dependencies) ? manifest.dependencies : {};
    expect(Object.keys(dependencies)).toEqual([
      '@fixora/platform-audit',
      '@fixora/platform-database',
      '@fixora/platform-errors',
      '@fixora/shared-types',
    ]);
    const all = {
      ...dependencies,
      ...(isRecord(manifest.devDependencies) ? manifest.devDependencies : {}),
    };
    for (const name of ['@fixora/platform-auth', '@fixora/platform-policy']) {
      expect(all).not.toHaveProperty(name);
    }
    expect(dependencies).not.toHaveProperty('@fixora/platform-config');
    // the root and testing entries stay data-free: no file outside src/store* imports a platform package
    const sources = readdirSync(resolve(packageRoot, 'src')).filter(
      (file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('store'),
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      expect(readFileSync(resolve(packageRoot, 'src', file), 'utf8'), file).not.toMatch(
        /from '@fixora\/platform-/,
      );
    }
  });

  test('extends the Node.js preset, so the architecture suite keeps it out of browser bundles', () => {
    expect(readJson('tsconfig.json').extends).toBe('@fixora/tsconfig/node.json');
  });
});
