import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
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

describe('the package contract', () => {
  test('the root entry exposes exactly the write function, its statement and the bounds', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'INSERT_AUDIT_EVENT_SQL',
      'MAX_AUDIT_ACTION_LENGTH',
      'MAX_AUDIT_IDENTIFIER_LENGTH',
      'MAX_AUDIT_REASON_LENGTH',
      'MAX_AUDIT_SUMMARY_BYTES',
      'MAX_AUDIT_TYPE_LENGTH',
      'recordAuditEvent',
    ]);
  });

  test('is write-only: no read, update or delete function and no transaction management', () => {
    const names = Object.keys(entry).join(' ').toLowerCase();
    for (const word of [
      'read',
      'get',
      'list',
      'find',
      'update',
      'delete',
      'remove',
      'transaction',
    ]) {
      expect(names).not.toContain(word);
    }
  });

  test('declares one entry point and depends at runtime on Fixora workspace packages only', () => {
    const manifest = readJson('package.json');
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual(['.']);
    const dependencies = isRecord(manifest.dependencies) ? manifest.dependencies : {};
    expect(Object.keys(dependencies).sort()).toEqual([
      '@fixora/platform-database',
      '@fixora/platform-observability',
      '@fixora/shared-types',
    ]);
    const all = {
      ...dependencies,
      ...(isRecord(manifest.devDependencies) ? manifest.devDependencies : {}),
    };
    expect(all).not.toHaveProperty('pg');
  });

  test('extends the Node.js preset, so the architecture suite keeps it out of browser bundles', () => {
    expect(readJson('tsconfig.json').extends).toBe('@fixora/tsconfig/node.json');
  });
});
