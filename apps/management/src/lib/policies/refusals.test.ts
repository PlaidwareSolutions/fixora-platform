import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { POLICY_CODES, SCOPE_REASONS, policyCopy, policyRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
const errors = readFileSync(
  join(ROOT, 'domains', 'trust-risk', 'src', 'domain', 'errors', 'risk-errors.ts'),
  'utf8',
);

const ROUTES = [
  'listPolicies',
  'listPolicyVersions',
  'getPolicyVersion',
  'createPolicyVersion',
  'getPolicyDecision',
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

describe('the policy refusals (FIX-MGMT-004 D-6)', () => {
  it('maps every Trust & Risk code the five routes declare, and no other', () => {
    const declared = [
      ...new Set(
        ROUTES.flatMap(codesOf).filter((c) => c.startsWith('RISK_') || c.startsWith('POLICY_')),
      ),
    ];
    expect(declared.length).toBeGreaterThan(0);
    expect(Object.keys(POLICY_CODES).sort()).toEqual(declared.sort());
  });

  it('every scope reason the client names is one the domain or the route declares (an unnamed reason shows the generic text)', () => {
    for (const reason of SCOPE_REASONS) expect(errors, reason).toContain(reason);
  });

  it('a request refusal names the create fields it found, from the closed set only', () => {
    expect(
      policyRefusalOf(api('RISK_REQUEST_INVALID', { fields: ['effective_to', 'values', 'x'] })),
    ).toEqual({
      id: 'request_invalid',
      effect: 'keep',
      reference: 'ref-1',
      fields: ['values', 'effective_to'],
    });
    expect(policyRefusalOf(api('RISK_REQUEST_INVALID', { fields: 'values' })).fields).toEqual([]);
  });

  it('a scope refusal carries its reason only when it is a known one', () => {
    expect(policyRefusalOf(api('POLICY_SCOPE_INVALID', { reason: 'unknown-node' }))).toMatchObject({
      id: 'scope_invalid',
      scopeReason: 'unknown-node',
    });
    expect(
      policyRefusalOf(api('POLICY_SCOPE_INVALID', { reason: 'SOMETHING' })).scopeReason,
    ).toBeUndefined();
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(policyRefusalOf(api('SOMETHING_NEW'))).toMatchObject({
      id: 'refused',
      effect: 'keep',
      reference: 'ref-1',
    });
  });

  it('every refusal has its own text and none repeats the server prose', () => {
    for (const id of Object.values(POLICY_CODES).map((m) => m.id)) {
      const copy = policyCopy(id);
      expect(copy.title.length, id).toBeGreaterThan(0);
      expect(copy.body).not.toContain('SERVER PROSE');
    }
  });
});
