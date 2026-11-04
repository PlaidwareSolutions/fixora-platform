import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

describe('FIX-DIAG-001 public contract surface (AC-8, D-20)', () => {
  test('the runtime exports are the closed vocabularies only', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'ANALYSIS_OUTCOMES',
      'CASE_STATUSES',
      'MEDIA_DELETION_STATUSES',
      'MEDIA_OBJECT_CLASSES',
      'MEDIA_PROCESSING_STATUSES',
      'MEDIA_RETENTION_POLICIES',
      'REVIEW_STATUSES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    const source = readFileSync(fileURLToPath(new URL('./public.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the events entry stays empty', async () => {
    expect(Object.keys(await import('./events.js'))).toEqual([]);
  });
});
