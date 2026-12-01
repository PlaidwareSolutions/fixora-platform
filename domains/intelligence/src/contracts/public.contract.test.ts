import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-INT-001 public contract surface (AC-4)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'EVALUATION_STAGES',
      'EXPERIMENT_STATES',
      'GATED_EXPERIMENT_STATES',
      'METRIC_VALUE_KINDS',
      'PROJECTION_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('no DTO is published ahead of FIX-INT-002', () => {
    expect(strip('./public.ts')).not.toMatch(/Dto\b|dto\.js/);
  });

  test('the events entry exports nothing: events and consumers arrive with FIX-INT-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual([]);
  });
});
