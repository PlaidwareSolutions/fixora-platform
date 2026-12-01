import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { AUDIT_CODES, auditCopy, auditRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = ['listAuditEvents', 'revealAuditEvent'] as const;

function codesOf(operationId: string): string[] {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  expect(at, operationId).toBeGreaterThan(0);
  const block = contract.slice(at, contract.indexOf('\n  /api/', at));
  const list = block.slice(block.indexOf('x-fixora-error-codes:'));
  return [...list.matchAll(/^ {8}- ([A-Z_]+)$/gm)].map((m) => m[1] ?? '');
}

const api = (code: string, details: Record<string, unknown> = {}, status = 409): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'SERVER PROSE',
  retryable: false,
  details,
  correlationId: 'ref-1',
});

describe('the audit refusals (FIX-MGMT-013 D-7)', () => {
  it('maps every platform record code the two routes declare, and no other', () => {
    const declared = [
      ...new Set(ROUTES.flatMap(codesOf).filter((code) => code.startsWith('PLATFORM_RECORD_'))),
    ];
    expect(declared.sort()).toEqual([
      'PLATFORM_RECORD_NOT_FOUND',
      'PLATFORM_RECORD_QUERY_INVALID',
      'PLATFORM_RECORD_REASON_REQUIRED',
    ]);
    expect(Object.keys(AUDIT_CODES).sort()).toEqual(declared);
  });

  it('every refusal has its own words, and none shows the server prose', () => {
    for (const code of Object.keys(AUDIT_CODES)) {
      const refusal = auditRefusalOf(api(code));
      const copy = auditCopy(refusal.id);
      expect(copy.title, code).not.toBe('');
      expect(JSON.stringify(copy)).not.toContain('SERVER PROSE');
    }
  });

  it('a query or reason refusal names the fields it found, from the closed set only, and keeps what was typed', () => {
    expect(
      auditRefusalOf(
        api('PLATFORM_RECORD_QUERY_INVALID', { fields: ['actor_id', '<b>x</b>', 'query'] }),
      ),
    ).toEqual({
      id: 'query_invalid',
      effect: 'keep',
      reference: 'ref-1',
      fields: ['actor_id', 'query'],
    });
    expect(
      auditRefusalOf(api('PLATFORM_RECORD_REASON_REQUIRED', { fields: ['reason'] })),
    ).toMatchObject({ id: 'reason_required', effect: 'keep', fields: ['reason'] });
    expect(auditRefusalOf(api('PLATFORM_RECORD_QUERY_INVALID', { fields: 'x' })).fields).toEqual(
      [],
    );
    expect(auditRefusalOf(api('PLATFORM_RECORD_NOT_FOUND')).effect).toBe('keep');
  });

  it('the step-up and the second factor are the base mapping', () => {
    expect(auditRefusalOf(api('AUTH_RECENT_SIGN_IN_REQUIRED', {}, 401))).toMatchObject({
      effect: 'step_up',
    });
    expect(auditRefusalOf(api('AUTH_MULTI_FACTOR_REQUIRED', {}, 401))).toMatchObject({
      effect: 'second_factor',
    });
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(auditRefusalOf(api('PLATFORM_RECORD_SOMETHING_NEW'))).toEqual({
      id: 'refused',
      effect: 'keep',
      reference: 'ref-1',
    });
  });
});
