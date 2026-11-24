import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-COM-001 public contract surface (AC-5, AC-6)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'DISPUTE_STATUSES',
      'PAYMENT_STATES',
      'PAYOUT_STATES',
      'RECONCILIATION_ITEM_STATUSES',
      'REFUND_STATUSES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no amount, provider reference or model type, and no DTO ahead of FIX-COM-002', () => {
    expect(strip('./public.ts')).not.toMatch(/Amount|Minor|Reference|Money|model\.js|Dto\b/);
  });

  test('the events entry exports nothing: events arrive with FIX-COM-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual([]);
  });
});
