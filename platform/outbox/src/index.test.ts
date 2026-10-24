import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(readFileSync(resolve(packageRoot, file), 'utf8'));
  if (!isRecord(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed;
};

/** Runtime source files: everything under `src` except tests and test support. */
function runtimeSources(): string[] {
  const src = join(packageRoot, 'src');
  return readdirSync(src, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.endsWith('.ts') && !item.name.endsWith('.test.ts'))
    .map((item) => readFileSync(join(src, item.name), 'utf8'));
}

describe('the package contract', () => {
  test('the root entry exposes exactly the outbox factory, the backlog read and their statements', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'INSERT_OUTBOX_EVENT_SQL',
      'OUTBOX_BACKLOG_SQL',
      'createOutbox',
      'readOutboxBacklog',
    ]);
  });

  test('offers no dispatch, update, delete or transaction management', () => {
    const names = Object.keys(entry).join(' ').toLowerCase();
    for (const word of [
      'dispatch',
      'publish',
      'claim',
      'update',
      'delete',
      'transaction',
      'retry',
    ]) {
      expect(names).not.toContain(word);
    }
  });

  test('declares one entry point and depends at runtime on the five Fixora packages only', () => {
    const manifest = readJson('package.json');
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual(['.']);
    const dependencies = isRecord(manifest.dependencies) ? manifest.dependencies : {};
    expect(Object.keys(dependencies).sort()).toEqual([
      '@fixora/event-types',
      '@fixora/platform-database',
      '@fixora/platform-events',
      '@fixora/platform-observability',
      '@fixora/shared-types',
    ]);
    const all = {
      ...dependencies,
      ...(isRecord(manifest.devDependencies) ? manifest.devDependencies : {}),
    };
    expect(all).not.toHaveProperty('pg');
    expect(all).not.toHaveProperty('ajv');
  });

  test('runtime source holds no database handle and no test-only contracts', () => {
    const sources = runtimeSources();
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source).not.toContain('@fixora/platform-events/testing');
      expect(source).not.toContain('createDatabase');
      expect(source).not.toMatch(/\.transaction\(/);
      expect(source).not.toMatch(/from 'pg'|from 'ajv/);
    }
  });

  test('extends the Node.js preset, so the architecture suite keeps it out of browser bundles', () => {
    expect(readJson('tsconfig.json').extends).toBe('@fixora/tsconfig/node.json');
  });
});
