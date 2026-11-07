import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

describe('FIX-SUP-001 public contract surface', () => {
  test('the runtime exports are the closed vocabularies and the one facade factory (FIX-ID-007)', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'CREDENTIAL_KINDS',
      'CREDENTIAL_STATUSES',
      'EVIDENCE_DELETION_STATUSES',
      'EVIDENCE_PROCESSING_STATUSES',
      'EVIDENCE_RETENTION_POLICIES',
      'TECHNICIAN_STATUSES',
      'createMarketplaceSupplyFacade',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    const source = readFileSync(fileURLToPath(new URL('./public.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the events entry stays empty until FIX-SUP-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual([]);
  });
});
