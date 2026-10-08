import { readFileSync } from 'node:fs';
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

  test('depends on no authorisation, policy, database or configuration package: release control is independent of authority', () => {
    const manifest = readJson('package.json');
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual([
      '.',
      './testing',
    ]);
    const dependencies = isRecord(manifest.dependencies) ? manifest.dependencies : {};
    expect(Object.keys(dependencies)).toEqual(['@fixora/shared-types']);
    const all = {
      ...dependencies,
      ...(isRecord(manifest.devDependencies) ? manifest.devDependencies : {}),
    };
    for (const name of [
      '@fixora/platform-auth',
      '@fixora/platform-policy',
      '@fixora/platform-database',
      '@fixora/platform-config',
    ]) {
      expect(all).not.toHaveProperty(name);
    }
  });

  test('extends the Node.js preset, so the architecture suite keeps it out of browser bundles', () => {
    expect(readJson('tsconfig.json').extends).toBe('@fixora/tsconfig/node.json');
  });
});
