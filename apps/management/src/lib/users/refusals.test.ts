import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { USER_CODES, userCopy, userRefusalCopy, userRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = [
  'listRoles',
  'listUsers',
  'getUser',
  'findUsersByEmail',
  'revealUserContactDetails',
  'listRoleAssignments',
  'listRoleChangeRequests',
  'assignRole',
  'revokeRole',
  'proposeRoleChange',
  'approveRoleChange',
  'declineRoleChange',
  'suspendUser',
  'reinstateUser',
  'closeUserAccount',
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

describe('the access refusals (FIX-MGMT-012 D-7)', () => {
  it('maps every identity code the fifteen routes declare, and no other', () => {
    const declared = [
      ...new Set(ROUTES.flatMap(codesOf).filter((code) => code.startsWith('IDENTITY_'))),
    ];
    expect(declared.length).toBeGreaterThan(0);
    expect(Object.keys(USER_CODES).sort()).toEqual(declared.sort());
  });

  it('every refusal has its own words, and none shows the server prose', () => {
    for (const code of Object.keys(USER_CODES)) {
      const refusal = userRefusalOf(api(code));
      const copy = userRefusalCopy(refusal);
      expect(copy.title, code).not.toBe('');
      expect(JSON.stringify(copy)).not.toContain('SERVER PROSE');
      expect(userCopy(refusal.id)).toBeDefined();
    }
  });

  it('a request refusal names the fields it found, from the closed set only', () => {
    expect(
      userRefusalOf(api('IDENTITY_REQUEST_INVALID', { fields: ['reason', 'x', 'scope'] })),
    ).toEqual({
      id: 'request_invalid',
      effect: 'keep',
      reference: 'ref-1',
      fields: ['reason', 'scope'],
    });
    expect(userRefusalOf(api('IDENTITY_REQUEST_INVALID', { fields: 'reason' })).fields).toEqual([]);
  });

  it('a transition or restriction refusal says the state only when it is a known one, and reads again', () => {
    const moved = userRefusalOf(
      api('IDENTITY_TRANSITION_NOT_ALLOWED', { current_state: 'CLOSED' }),
    );
    expect(moved).toMatchObject({ effect: 'refetch', because: 'The account is closed now.' });
    expect(userRefusalCopy(moved).body).toMatch(/^The account is closed now\. /);
    expect(
      userRefusalOf(api('IDENTITY_TRANSITION_NOT_ALLOWED', { current_state: '<b>x</b>' })).because,
    ).toBeUndefined();
    expect(
      userRefusalOf(api('IDENTITY_ACCOUNT_RESTRICTED', { account_status: 'SUSPENDED' })).because,
    ).toBe('The account is suspended.');
  });

  it('the two-person refusals keep what was typed; a moved request or catalog reads again', () => {
    expect(userRefusalOf(api('IDENTITY_SECOND_PERSON_REQUIRED')).effect).toBe('keep');
    expect(userRefusalOf(api('IDENTITY_LAST_ROLE_CHANGE_DECIDER')).effect).toBe('keep');
    expect(userRefusalOf(api('IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED')).effect).toBe('refetch');
    expect(userRefusalOf(api('IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND')).effect).toBe('refetch');
    expect(userRefusalOf(api('IDENTITY_ROLE_NOT_FOUND')).effect).toBe('refetch');
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(userRefusalOf(api('IDENTITY_SOMETHING_NEW'))).toEqual({
      id: 'refused',
      effect: 'keep',
      reference: 'ref-1',
    });
  });
});
