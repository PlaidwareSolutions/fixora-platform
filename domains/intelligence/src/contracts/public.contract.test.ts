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

  test('the events entry exports identities, event types and reasons only: no callable but factTypeOf (FIX-INT-004)', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events).sort()).toEqual([
      'CONSUMED_EVENT_TYPES',
      'INTELLIGENCE_CONSUMERS_NOT_BUILT',
      'INTELLIGENCE_EVENTS',
      'INTELLIGENCE_EVENTS_NOT_REGISTERED',
      'INTELLIGENCE_EVENT_AGGREGATES',
      'INTELLIGENCE_JOBS_NOT_BUILT',
      'INTELLIGENCE_PRODUCER',
      'MODEL_EVALUATION_RECORDED',
      'OPERATIONAL_EVENT_COUNTS',
      'PROJECTED_EVENT_TYPES',
      'PROJECTION_REBUILT',
      'factTypeOf',
    ]);
    const callables = Object.entries(events).filter(([, value]) => typeof value === 'function');
    expect(callables.map(([name]) => name)).toEqual(['factTypeOf']);
  });
});
