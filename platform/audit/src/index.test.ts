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
  test('the root entry exposes exactly the write function, its statement, the bounds and the staff reads (FIX-PLAT-009, FIX-MGMT-013)', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'AUDIT_READ_COLUMNS',
      'INSERT_AUDIT_EVENT_SQL',
      'MAX_AUDIT_ACTION_LENGTH',
      'MAX_AUDIT_IDENTIFIER_LENGTH',
      'MAX_AUDIT_REASON_LENGTH',
      'MAX_AUDIT_SUMMARY_BYTES',
      'MAX_AUDIT_TYPE_LENGTH',
      'PLATFORM_READ_PAGE_LIMIT',
      'REVEAL_AUDIT_TEXT_SQL',
      'listAuditEventPage',
      'recordAuditEvent',
      'revealAuditEventText',
    ]);
  });

  test('is append-only: no update or delete function and no transaction management; the reads are the staff page and the per-row reveal (FIX-PLAT-009, FIX-MGMT-013)', () => {
    const names = Object.keys(entry)
      .filter(
        (name) =>
          ![
            'listAuditEventPage',
            'AUDIT_READ_COLUMNS',
            'PLATFORM_READ_PAGE_LIMIT',
            'revealAuditEventText',
            'REVEAL_AUDIT_TEXT_SQL',
          ].includes(name),
      )
      .join(' ')
      .toLowerCase();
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

  test('declares the root and test-only entry points and depends at runtime on Fixora workspace packages only', () => {
    const manifest = readJson('package.json');
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual([
      '.',
      './testing',
    ]);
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
  });

  test('the testing entry exposes only the test-only reader and its statement, and nothing of the root', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'SELECT_AUDIT_EVENTS_BY_ACTOR_SQL',
      'readAuditEvents',
    ]);
    expect('readAuditEvents' in entry).toBe(false);
  });

  test('extends the Node.js preset, so the architecture suite keeps it out of browser bundles', () => {
    expect(readJson('tsconfig.json').extends).toBe('@fixora/tsconfig/node.json');
  });
});
