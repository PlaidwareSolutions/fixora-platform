import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-FUL-001 public contract surface', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'APPOINTMENT_STATES',
      'DISPATCH_MODES',
      'ELIGIBILITY_RESULTS',
      'JOB_OFFER_STATES',
      'SERVICE_REQUEST_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no technician position, ETA, price or address name', () => {
    expect(strip('./public.ts')).not.toMatch(/Location|Eta\b|ETA|Price|Payment|Address/);
  });

  test('the events entry exports nothing: events arrive with FIX-FUL-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual([]);
  });
});
