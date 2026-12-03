import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-GROW-001 public contract surface (AC-4, AC-5)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'CAMPAIGN_STATES',
      'CAMPAIGN_TYPES',
      'GATED_SEGMENT_ATTRIBUTES',
      'LIFECYCLE_STATES',
      'RECIPIENT_STATES',
      'SEGMENT_ATTRIBUTES',
      'TRIGGER_TYPES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('no DTO is published ahead of FIX-GROW-002', () => {
    expect(strip('./public.ts')).not.toMatch(/Dto\b|dto\.js/);
  });

  test('the events entry exports the seven registered identities and the deferred lists (FIX-GROW-004)', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events).sort()).toEqual(
      [
        'CAMPAIGN_CREATED',
        'CAMPAIGN_RECIPIENT_ELIGIBLE',
        'CAMPAIGN_RECIPIENT_SUPPRESSED',
        'CAMPAIGN_RUN_FAILED',
        'CAMPAIGN_RUN_STARTED',
        'CAMPAIGN_SCHEDULED',
        'CAMPAIGN_SEND_REQUESTED',
        'CONSUMED_EVENT_TYPES',
        'GROWTH_CONSUMERS_NOT_BUILT',
        'GROWTH_EVENTS',
        'GROWTH_EVENTS_NOT_REGISTERED',
        'GROWTH_EVENT_AGGREGATES',
        'GROWTH_JOBS_NOT_BUILT',
        'GROWTH_PRODUCER',
      ].sort(),
    );
  });
});
