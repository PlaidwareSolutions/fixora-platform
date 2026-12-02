import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { AI_CODES, AI_FIELDS, aiCopy, aiRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = [
  'listAiVersions',
  'registerModelVersion',
  'registerPromptVersion',
  'registerRuleVersion',
  'listAiRollouts',
  'proposeAiRollout',
  'approveAiRollout',
  'declineAiRollout',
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

describe('the AI version and rollout refusals (FIX-MGMT-007 D-11)', () => {
  it('maps every Diagnosis code the eight routes declare, and no other (B5)', () => {
    const declared = [
      ...new Set(ROUTES.flatMap(codesOf).filter((code) => code.startsWith('DIAGNOSIS_'))),
    ];
    expect(declared.length).toBe(16);
    expect(Object.keys(AI_CODES).sort()).toEqual(declared.sort());
  });

  it('every refusal has its own words, and none shows the server prose', () => {
    const titles = new Set<string>();
    for (const code of Object.keys(AI_CODES)) {
      const refusal = aiRefusalOf(api(code));
      const copy = aiCopy(refusal.id);
      expect(copy.title, code).not.toBe('');
      expect(`${copy.title} ${copy.body}`, code).not.toContain('SERVER PROSE');
      titles.add(copy.title);
    }
    expect(titles.size).toBe(Object.keys(AI_CODES).length);
    const unknown = aiRefusalOf(api('UNKNOWN_CODE'));
    expect(unknown).toMatchObject({ id: 'refused', effect: 'keep', reference: 'ref-1' });
    expect(aiCopy(unknown.id).title).not.toBe('');
  });

  it('the model switch and the provider change are said plainly and keep the screen (D-6)', () => {
    const model = aiRefusalOf(api('DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED'));
    expect(model).toMatchObject({ id: 'model_switch', effect: 'keep' });
    expect(aiCopy(model.id).body).toContain('The owner approves each model version switch');
    const provider = aiRefusalOf(api('DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT'));
    expect(provider).toMatchObject({ id: 'provider_change', effect: 'keep' });
    expect(aiCopy(provider.id).body).toContain('is not made here');
  });

  it('a set that moved, a proposal decided or one already waiting is read again', () => {
    for (const code of [
      'DIAGNOSIS_AI_ROLLOUT_STALE',
      'DIAGNOSIS_AI_ROLLOUT_DECIDED',
      'DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED',
      'DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID',
      'DIAGNOSIS_AI_VERSION_NOT_FOUND',
      'VERSION_CONFLICT',
    ]) {
      expect(aiRefusalOf(api(code)).effect, code).toBe('refetch');
    }
    expect(aiRefusalOf(api('DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED')).effect).toBe('keep');
  });

  it('reads only the closed field names of a request refusal', () => {
    const refusal = aiRefusalOf(
      api('DIAGNOSIS_REQUEST_INVALID', {
        fields: ['evidence_reference', 'secret_field', 'content_checksum'],
      }),
    );
    expect(refusal.fields).toEqual(['evidence_reference', 'content_checksum']);
    expect(aiRefusalOf(api('DIAGNOSIS_REQUEST_INVALID', { fields: 'reason' })).fields).toEqual([]);
    expect(AI_FIELDS).toContain('expected_active_rollout_id');
  });
});
