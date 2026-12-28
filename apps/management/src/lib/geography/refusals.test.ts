import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { GEOGRAPHY_CODES, geographyCopy, geographyRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = [
  'listMarkets',
  'updateMarket',
  'renameServiceRegion',
  'updateServiceRegionCoverage',
  'openServiceRegion',
  'closeServiceRegion',
  'renameCommunity',
] as const;

function codesOf(operationId: string): string[] {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  const block = contract.slice(at, contract.indexOf('\n  /api/', at));
  const list = block.slice(block.indexOf('x-fixora-error-codes:'));
  return [...list.matchAll(/^ {8}- ([A-Z_]+)$/gm)].map((m) => m[1] ?? '');
}

const api = (code: string, details: Record<string, unknown> = {}): ApiFailure => ({
  kind: 'api',
  status: 409,
  code,
  message: 'SERVER PROSE',
  retryable: false,
  details,
  correlationId: 'ref-1',
});

describe('the geography refusals (FIX-MGMT-002 D-6)', () => {
  it('maps every Home Intelligence code the seven routes declare, and no other', () => {
    const declared = [...new Set(ROUTES.flatMap(codesOf).filter((c) => c.startsWith('HOME_')))];
    expect(declared.length).toBeGreaterThan(0);
    expect(Object.keys(GEOGRAPHY_CODES).sort()).toEqual(declared.sort());
  });

  it('a ZIP of another region keeps what was typed; a region already in that state reads again', () => {
    expect(geographyRefusalOf(api('HOME_POSTAL_CODE_COVERED'))).toEqual({
      id: 'postal_code_covered',
      effect: 'keep',
      reference: 'ref-1',
    });
    expect(geographyRefusalOf(api('HOME_SERVICE_REGION_TRANSITION_INVALID')).effect).toBe(
      'refetch',
    );
    expect(geographyRefusalOf(api('HOME_GEOGRAPHY_NOT_FOUND')).effect).toBe('refetch');
  });

  it('a version conflict reads again and is never resent by itself', () => {
    expect(geographyRefusalOf(api('VERSION_CONFLICT', { current_version: 4 }))).toEqual({
      id: 'conflict',
      effect: 'refetch',
      reference: 'ref-1',
    });
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(geographyRefusalOf(api('SOMETHING_NEW'))).toMatchObject({
      id: 'refused',
      effect: 'keep',
      reference: 'ref-1',
    });
  });

  it('an answer that cannot be read, or a server error, is never called a refusal', () => {
    for (const failure of [
      { ...api('SOMETHING_NEW'), status: 500 } as ApiFailure,
      { kind: 'malformed', status: 200, correlationId: 'ref-1' } as const,
    ]) {
      expect(geographyRefusalOf(failure)).toEqual({
        id: 'unconfirmed',
        effect: 'retry',
        reference: 'ref-1',
      });
    }
    for (const id of ['unconfirmed', 'timeout', 'unavailable'] as const) {
      const { title, body } = geographyCopy(id);
      expect(`${title} ${body}`).not.toMatch(/refused|Nothing was|applied once/);
      expect(body).toContain('its result is not known');
      expect(body).toContain('read the record again first');
    }
  });

  it('every refusal has its own text and none repeats the server prose', () => {
    for (const id of ['postal_code_covered', 'conflict', 'refused', 'second_factor'] as const) {
      const copy = geographyCopy(id);
      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.body).not.toContain('SERVER PROSE');
    }
  });
});
