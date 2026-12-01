import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { TRADE_CODES, tradeCopy, tradeRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = [
  'listTradesWithSkills',
  'createTrade',
  'createSkill',
  'retireTrade',
  'retireSkill',
] as const;

function codesOf(operationId: string): string[] {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  const block = contract.slice(at, contract.indexOf('\n  /api/', at));
  const list = block.slice(block.indexOf('x-fixora-error-codes:'));
  return [...list.matchAll(/^ {8}- ([A-Z_]+)$/gm)].map((m) => m[1] ?? '');
}

const api = (code: string, status = 409): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'SERVER PROSE',
  retryable: false,
  details: {},
  correlationId: 'ref-1',
});

describe('the trade refusals (FIX-MGMT-003 D-6)', () => {
  it('maps every Marketplace Supply code the five routes declare, and no other', () => {
    const declared = [...new Set(ROUTES.flatMap(codesOf).filter((c) => c.startsWith('SUPPLY_')))];
    expect(declared.length).toBeGreaterThan(0);
    expect(Object.keys(TRADE_CODES).sort()).toEqual(declared.sort());
  });

  it('every command route declares the recent sign-in refusal (a power action)', () => {
    for (const id of ROUTES.slice(1))
      expect(codesOf(id), id).toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
  });

  it('a code that exists reads again; an invalid code keeps what was typed', () => {
    expect(tradeRefusalOf(api('SUPPLY_WRITE_CONFLICT'))).toEqual({
      id: 'code_exists',
      effect: 'refetch',
      reference: 'ref-1',
    });
    expect(tradeRefusalOf(api('SUPPLY_REFERENCE_RETIRED')).effect).toBe('refetch');
    expect(tradeRefusalOf(api('SUPPLY_REFERENCE_UNKNOWN', 404)).effect).toBe('refetch');
    expect(tradeRefusalOf(api('SUPPLY_REQUEST_INVALID', 400)).effect).toBe('keep');
    expect(tradeRefusalOf(api('SUPPLY_WRITE_REJECTED', 422)).effect).toBe('keep');
  });

  it('the recent sign-in refusal is the step-up', () => {
    expect(tradeRefusalOf(api('AUTH_RECENT_SIGN_IN_REQUIRED', 401))).toMatchObject({
      id: 'recent_sign_in',
      effect: 'step_up',
    });
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(tradeRefusalOf(api('SOMETHING_NEW'))).toMatchObject({
      id: 'refused',
      effect: 'keep',
      reference: 'ref-1',
    });
  });

  it('every refusal has its own text and none repeats the server prose', () => {
    for (const id of [
      'code_exists',
      'reference_unknown',
      'reference_retired',
      'request_invalid',
      'write_rejected',
      'recent_sign_in',
      'refused',
    ] as const) {
      const copy = tradeCopy(id);
      expect(copy.title.length, id).toBeGreaterThan(0);
      expect(copy.body).not.toContain('SERVER PROSE');
    }
  });
});
