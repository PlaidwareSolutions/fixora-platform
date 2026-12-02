import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { FLAG_CODES, flagRefusalCopy, flagRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = [
  'listFeatureFlags',
  'proposeFeatureFlagRollout',
  'approveFeatureFlagRollout',
  'declineFeatureFlagRollout',
] as const;

function codesOf(operationId: string): string[] {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  expect(at, operationId).toBeGreaterThan(0);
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

describe('the feature flag refusals (FIX-MGMT-006 D-3)', () => {
  it('maps every flag code the four routes declare, and no other', () => {
    const declared = [
      ...new Set(ROUTES.flatMap(codesOf).filter((code) => code.startsWith('FEATURE_FLAG_'))),
    ];
    expect(declared.length).toBe(9);
    expect(Object.keys(FLAG_CODES).sort()).toEqual(declared.sort());
  });

  it('every refusal has its own words, and none shows the server prose', () => {
    for (const code of [...Object.keys(FLAG_CODES), 'VERSION_CONFLICT', 'UNKNOWN_CODE']) {
      const copy = flagRefusalCopy(flagRefusalOf(api(code)));
      expect(copy.title, code).not.toBe('');
      expect(`${copy.title} ${copy.body}`, code).not.toContain('SERVER PROSE');
    }
  });

  it('a stale version is read again and says the current version; what was typed is kept (AC-2)', () => {
    const refusal = flagRefusalOf(api('VERSION_CONFLICT', { current_version: 4 }));
    expect(refusal).toMatchObject({ id: 'conflict', effect: 'refetch', reference: 'ref-1' });
    expect(flagRefusalCopy(refusal).body).toMatch(/^The flag is at version 4 now\. /);
    // a value that is not a whole number is not shown
    expect(
      flagRefusalOf(api('VERSION_CONFLICT', { current_version: '4' })).because,
    ).toBeUndefined();
  });

  it('the second person and the eligibility refusals keep the screen; the others read it again', () => {
    expect(flagRefusalOf(api('FEATURE_FLAG_SECOND_PERSON_REQUIRED')).effect).toBe('keep');
    expect(flagRefusalOf(api('FEATURE_FLAG_PROPOSER_INELIGIBLE')).effect).toBe('keep');
    expect(flagRefusalOf(api('FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED')).effect).toBe('refetch');
    expect(flagRefusalOf(api('FEATURE_FLAG_TRANSITION_NOT_ALLOWED')).effect).toBe('refetch');
    expect(flagRefusalOf(api('UNKNOWN_CODE'))).toMatchObject({ id: 'refused', effect: 'keep' });
  });

  it('reads only the closed field names of a request refusal', () => {
    const refusal = flagRefusalOf(
      api('FEATURE_FLAG_REQUEST_INVALID', { fields: ['rules', 'secret_field', 'percentage'] }),
    );
    expect(refusal.fields).toEqual(['rules', 'percentage']);
  });
});
