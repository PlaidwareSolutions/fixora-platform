import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { ANALYTICS_CODES, analyticsCopy, analyticsRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = [
  'listAnalyticsCatalog',
  'getAnalyticsMetric',
  'getAnalyticsGeoDensity',
  'defineAnalyticsMetric',
  'getAnalyticsDashboardProjection',
  'rebuildAnalyticsProjection',
] as const;

function codesOf(operationId: string): string[] {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  expect(at, operationId).toBeGreaterThan(0);
  // the operation's own block: up to the next operation, of this path or of the next
  const ends = [
    contract.indexOf('\n  /api/', at),
    contract.indexOf('operationId:', at + 20),
  ].filter((end) => end !== -1);
  const block = contract.slice(at, Math.min(...ends));
  const list = block.slice(block.indexOf('x-fixora-error-codes:'));
  return [...list.matchAll(/^ {8}- ([A-Z_]+)$/gm)].map((m) => m[1] ?? '');
}

const api = (code: string): ApiFailure => ({
  kind: 'api',
  status: 409,
  code,
  message: 'SERVER PROSE',
  retryable: false,
  details: {},
  correlationId: 'ref-1',
});

describe('the analytics refusals (FIX-MGMT-011 D-9)', () => {
  it('maps every Intelligence code the six routes declare, and no other (B5)', () => {
    const declared = [
      ...new Set(ROUTES.flatMap(codesOf).filter((code) => code.startsWith('INTELLIGENCE_'))),
    ];
    expect(Object.keys(ANALYTICS_CODES).sort()).toEqual(declared.sort());
    expect(declared.length).toBe(9);
  });

  it('every refusal has its own words, and none shows the server prose', () => {
    const titles = new Set<string>();
    for (const code of Object.keys(ANALYTICS_CODES)) {
      const refusal = analyticsRefusalOf(api(code));
      const copy = analyticsCopy(refusal.id);
      expect(copy.title, code).not.toBe('');
      expect(`${copy.title} ${copy.body}`, code).not.toContain('SERVER PROSE');
      titles.add(copy.title);
    }
    expect(titles.size).toBe(Object.keys(ANALYTICS_CODES).length);
    const unknown = analyticsRefusalOf(api('UNKNOWN_CODE'));
    expect(unknown).toMatchObject({ id: 'refused', effect: 'keep', reference: 'ref-1' });
    expect(analyticsCopy(unknown.id).title).not.toBe('');
  });

  it('counts that moved since they were read are read again; a bad request keeps the screen', () => {
    for (const code of [
      'INTELLIGENCE_INVALID_STATE_TRANSITION',
      'INTELLIGENCE_PROJECTION_NOT_REBUILDING',
      'INTELLIGENCE_METRIC_UP_TO_DATE',
      'INTELLIGENCE_WRITE_CONFLICT',
      'INTELLIGENCE_WRITE_REJECTED',
      'INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND',
      'INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND',
      'VERSION_CONFLICT',
    ]) {
      expect(analyticsRefusalOf(api(code)).effect, code).toBe('refetch');
    }
    expect(analyticsRefusalOf(api('INTELLIGENCE_REQUEST_INVALID')).effect).toBe('keep');
    expect(analyticsRefusalOf(api('INTELLIGENCE_METRIC_NOT_IN_CATALOG')).effect).toBe('keep');
  });
});
