import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-SVC-001 public contract surface (AC-3, AC-4)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'EVIDENCE_KINDS',
      'EVIDENCE_PROCESSING_STATUSES',
      'FINDING_SOURCE_TYPES',
      'SCOPE_CHANGE_STATUSES',
      'WORK_ORDER_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no price, payment, object key or bucket name', () => {
    expect(strip('./public.ts')).not.toMatch(/Price|Payment|Amount|ObjectKey|Bucket/);
  });

  test('FIX-SVC-002 publishes the DTOs as types only: no runtime mapper leaves the package', () => {
    expect(strip('./public.ts')).toMatch(
      /export type \{[^}]*WorkOrderDto[^}]*\} from '\.\.\/domain\/aggregates\/dto\.js'/,
    );
    expect(strip('./public.ts')).not.toMatch(/\bto[A-Z][A-Za-z]*Dto\b/);
  });

  test('the events entry exports nothing: events arrive with FIX-SVC-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual([]);
  });
});
