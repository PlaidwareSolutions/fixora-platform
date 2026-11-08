import { describe, expect, test } from 'vitest';

import { assertAssignableScope } from './role-catalog-invariants.js';

/** FIX-ID-003 AC-09: ADR-0012 R8 scopes (D3 (5)). */
describe('FIX-ID-003 assignable scope guard', () => {
  const ID = '00000000-0000-4000-8000-000000000001';

  test('platform without id and market or organization with a uuid pass (FIX-ID-007: R8 is held by the runner and the database)', () => {
    expect(assertAssignableScope({ type: 'platform' })).toBeUndefined();
    expect(assertAssignableScope({ type: 'market', id: ID })).toBeUndefined();
    expect(assertAssignableScope({ type: 'organization', id: ID })).toBeUndefined();
  });

  test.each([
    ['organization without an id', { type: 'organization' }],
    ['organization with a non-uuid id', { type: 'organization', id: 'acme' }],
    ['market without an id', { type: 'market' }],
    ['market with a non-uuid id', { type: 'market', id: 'houston' }],
    ['platform with an id', { type: 'platform', id: ID }],
    ['an unknown type', { type: 'household', id: ID }],
    ['no scope', undefined],
  ])('%s is IDENTITY_ROLE_SCOPE_NOT_ALLOWED', (_label, scope) => {
    expect(assertAssignableScope(scope)?.error.code).toBe('IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
  });
});
